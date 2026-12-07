/**
 * Capturer Tier 1 — Capturadores individuales
 *
 * Estrategia de datos:
 * - BCB (fuente primaria): Parsea la tabla de cotizaciones del BCB
 *   identificando cada moneda por CÓDIGO (ARS, CLP, EUR, etc.)
 *   con fallback por NOMBRE si el código no coincide.
 * - Yahoo Finance / Stooq: Fallback para metales y commodities.
 * - SIN validaciones por rango numérico que puedan romperse en crisis.
 *
 * Estructura real del HTML del BCB (otras/ultimo.php):
 *   <tr>
 *     <td><div align="left"> ESTADOS UNIDOS </div></td>       ← PAÍS (cells[0])
 *     <td><div align="center"> DOLAR VENTA </div></td>        ← UNIDAD MONETARIA (cells[1])
 *     <td><div align="center"> USD.VENTA </div></td>          ← MONEDA/CÓDIGO (cells[2])
 *     <td><div align="right"> 6.96 </div></td>                ← TC EN Bs (cells[3])
 *     <td><div align="right"> 0.86014 </div></td>             ← TC EN M.E. (cells[4])
 *   </tr>
 */

import { fetchIndicadores, getIndicador } from '@/lib/services/indicadores'
import type { SlugIndicador } from '@/lib/services/indicadores.types'
import type { CapturaResult } from './capturer-tier1.config'

// ─── Mapeo PRIMARIO: Código de moneda → Slug ───────────────────────
// Usar el campo MONEDA (cells[2]) del BCB — 100% preciso.

const BCB_CODIGO_MAP: Record<string, {
  slug: string
  unidad: string
  decimales: number
}> = {
  // ─── Tipo de Cambio Oficial USD ─────────────────────────
  // El BCB rediseñó la tabla: la fila USD hoy trae código 'USD' (antes 'USD.VENTA').
  // Se mantienen las claves viejas por compatibilidad con el formato anterior.
  'USD': {
    slug: 'tc-oficial-bcb',
    unidad: 'Bs/USD',
    decimales: 2,
  },
  'USD.VENTA': {
    slug: 'tc-oficial-bcb',
    unidad: 'Bs/USD',
    decimales: 2,
  },
  'USD.COMPRA': {
    slug: 'tc-oficial-compra',
    unidad: 'Bs/USD',
    decimales: 2,
  },
  // ─── Divisas en Bs (directo del BCB, sin multiplicar) ──
  // decimales: 2 para divisas > 1 Bs, 4-5 para divisas pequeñas
  'EUR':              { slug: 'fx-eur-usd',  unidad: 'Bs/EUR', decimales: 2 },
  'JPY':              { slug: 'fx-jpy-usd',  unidad: 'Bs/JPY', decimales: 4 },
  'ARS':              { slug: 'fx-ars-usd',  unidad: 'Bs/ARS', decimales: 5 },
  'BRL':              { slug: 'fx-brl-usd',  unidad: 'Bs/BRL', decimales: 2 },
  'CLP':              { slug: 'fx-clp-usd',  unidad: 'Bs/CLP', decimales: 5 },
  'PEN':              { slug: 'fx-pen-usd',  unidad: 'Bs/PEN', decimales: 2 },
  'PYG':              { slug: 'fx-pyg-usd',  unidad: 'Bs/PYG', decimales: 5 },
  'CNY':              { slug: 'fx-cny-usd',  unidad: 'Bs/CNY', decimales: 2 },
  'CZK':              { slug: 'fx-czk-usd',  unidad: 'Bs/CZK', decimales: 4 },
  // ─── Metales preciosos (directo del BCB en USD) ─────────
  'USD./O.T.F.':     { slug: 'com-oro-bcb', unidad: 'USD/oz', decimales: 2 },
}

// Mapa separado para la plata (mismo código "USD./O.T.F." pero diferente fila)
// Se resuelve con contexto de fila (ONZA TROY ORO vs ONZA TROY PLATA)

// ─── Mapeo SECUNDARIO: Nombre de moneda → Slug (fallback) ──────────
// Usado cuando el código no está en BCB_CODIGO_MAP.
// Se identifica por la columna UNIDAD MONETARIA (cells[1]) + país (cells[0]).

const BCB_NOMBRE_MAP: Record<string, {
  slug: string
  unidad: string
  decimales: number
  requierePais?: string  // Si se necesita verificar el país (cells[0])
}> = {
  'ONZA TROY PLATA':   { slug: 'com-plata-bcb', unidad: 'USD/oz', decimales: 3 },
}

// ─── Datos adicionales del BCB que no son divisas ──────────────────
// Estos se extraen de filas especiales del HTML.

interface DatoAdicional {
  slug: string
  unidad: string
  decimales: number
  buscarTexto: string          // Texto a buscar en la fila
  columnaValor: number          // Índice de la columna con el valor
  columnaCheck?: number         // Columna donde buscar el texto (default: 1)
  minCols?: number              // Mínimo de columnas requeridas (default: 3)
  parsearComo?: 'numero' | 'porcentaje'
}

const BCB_DATOS_ADICIONALES: DatoAdicional[] = [
  {
    slug: 'macro-sofr-bcb',
    unidad: '% anual',
    decimales: 2,
    buscarTexto: 'SOFR',
    columnaValor: 1,       // Fila de 2 cols: cells[0]=nombre, cells[1]=valor ("3.63%")
    columnaCheck: 0,       // Buscar texto en cells[0]
    parsearComo: 'porcentaje',
    minCols: 2,            // Esta fila solo tiene 2 columnas
  },
  {
    slug: 'macro-ufv-bcb',
    unidad: 'Bs/UFV',
    decimales: 5,
    buscarTexto: 'FOMENTO DE VIVIENDA',
    columnaValor: 4,       // Valor está en cells[4] (5ta columna: "3.25682")
    columnaCheck: 1,       // Buscar texto en cells[1]
    parsearComo: 'numero',
  },
  // ─── Valor Referencial USD (compra y venta) ──────────────────
  // Aparece en la página principal BCB como sección separada del TC oficial
  // Se captura vía capturarTcParalelo() en vez del parser de tabla
]

// ─── Utilidades de parseo BCB ─────────────────────────────────────

/**
 * Limpia un número con formato boliviano: "4.451,89" → 4451.89, "6.96" → 6.96
 */
function parsearNumeroBoliviano(texto: string): number | null {
  if (!texto) return null
  // Quitar espacios, &nbsp; y caracteres no numéricos excepto , .
  const limpio = texto.replace(/[\s\u00A0]/g, '').replace(/&nbsp;/gi, '').trim()
  if (!limpio) return null

  // Formato boliviano: 4.451,89 (punto = miles, coma = decimal)
  if (limpio.includes(',') && limpio.includes('.')) {
    const ultimaComa = limpio.lastIndexOf(',')
    const ultimoPunto = limpio.lastIndexOf('.')
    if (ultimaComa > ultimoPunto) {
      // Formato boliviano: 4.451,89
      const sinMiles = limpio.replace(/\./g, '')
      const conPunto = sinMiles.replace(',', '.')
      const val = parseFloat(conPunto)
      return Number.isFinite(val) ? val : null
    } else {
      // Formato anglosajón: 4,451.89
      const sinMiles = limpio.replace(/,/g, '')
      const val = parseFloat(sinMiles)
      return Number.isFinite(val) ? val : null
    }
  } else if (limpio.includes(',')) {
    // Solo coma: podría ser decimal 0,56 o miles 1,234
    const partes = limpio.split(',')
    if (partes.length === 2 && partes[1]!.length <= 2) {
      // Probablemente decimal
      const val = parseFloat(limpio.replace(',', '.'))
      return Number.isFinite(val) ? val : null
    }
    // Miles
    const val = parseFloat(limpio.replace(',', ''))
    return Number.isFinite(val) ? val : null
  } else {
    // Solo punto o solo dígitos
    const val = parseFloat(limpio)
    return Number.isFinite(val) ? val : null
  }
}

/**
 * Extrae la URL del iframe de cotizaciones del HTML principal del BCB.
 */
function extraerIframeUrl(html: string): string | null {
  const patterns = [
    /<iframe[^>]+src=["']([^"']*ultimo\.php[^"']*)["']/i,
    /<iframe[^>]+src=["']([^"']*otras[^"']*)["']/i,
    /<iframe[^>]+src=["']([^"']*cotizacion[^"']*)["']/i,
    /<iframe[^>]+src=["']([^"']*tipo_cambio[^"']*)["']/i,
    /<iframe[^>]+src=["']([^"']*cambio[^"']*)["']/i,
    /<iframe[^>]+src=["']([^"']+)/i,
  ]
  for (const p of patterns) {
    const m = p.exec(html)
    if (m?.[1]) {
      let url = m[1]
      if (url.startsWith('/')) url = `https://www.bcb.gob.bo${url}`
      else if (!url.startsWith('http')) url = `https://www.bcb.gob.bo/${url}`
      return url
    }
  }
  return null
}

/**
 * Parsea la tabla completa de cotizaciones del BCB.
 *
 * Estructura real (5 columnas):
 *   cells[0] = PAÍS
 *   cells[1] = UNIDAD MONETARIA (nombre descriptivo)
 *   cells[2] = MONEDA (código ISO o abreviatura)
 *   cells[3] = TIPO DE CAMBIO EN Bs
 *   cells[4] = TIPO CAMBIO EN M.E. (opcional)
 *
 * Para metales (4 columnas, sin M.E.):
 *   cells[0] = PAÍS/METAL
 *   cells[1] = UNIDAD MONETARIA
 *   cells[2] = MONEDA
 *   cells[3] = TIPO DE CAMBIO EN M.E.
 *
 * Identificación por CÓDIGO de moneda (cells[2]) — 100% preciso.
 * Sin validaciones por rango numérico.
 *
 * @returns Map<string, { valor: number, valorME?: number }>
 */
function parsearTablaBcb(html: string): Map<string, { valor: number; valorME?: number }> {
  const resultados = new Map<string, { valor: number; valorME?: number }>()

  // Patrón para filas de la tabla del BCB
  const rowPattern = /<tr[^>]*>([\s\S]*?)<\/tr>/gi
  let rowMatch: RegExpExecArray | null


  while ((rowMatch = rowPattern.exec(html)) !== null) {
    const rowHtml = rowMatch[1]

    // Extraer celdas de la fila
    const cells: string[] = []
    const cellPattern = /<td[^>]*>([\s\S]*?)<\/td>/gi
    let cellMatch: RegExpExecArray | null
    while ((cellMatch = cellPattern.exec(rowHtml)) !== null) {
      cells.push(cellMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
    }

    // ─── Datos adicionales (SOFR, UFV) — filas con estructura diferente ───
    // Procesar ANTES del filtro cells.length < 3 porque SOFR tiene solo 2 columnas
    if (cells.length >= 2) {
      for (const dato of BCB_DATOS_ADICIONALES) {
        const minCols = dato.minCols ?? 3
        if (cells.length < minCols) continue

        const checkCol = dato.columnaCheck ?? 1
        const cellToCheck = cells[checkCol]?.toUpperCase().trim() ?? ''
        if (cellToCheck.includes(dato.buscarTexto)) {
          // El BCB desplaza columnas entre rediseños (la UFV pasó de la
          // 5ta a la 4ta columna): probar la columna configurada y luego
          // barrer desde la última celda hacia atrás.
          const limpiar = (t: string): string =>
            dato.parsearComo === 'porcentaje' ? t.replace(/%/g, '') : t
          const candidatos: string[] = [limpiar(cells[dato.columnaValor]?.trim() ?? '')]
          for (let i = cells.length - 1; i > (dato.columnaCheck ?? 1); i--) {
            candidatos.push(limpiar(cells[i]?.trim() ?? ''))
          }
          let valor: number | null = parsearNumeroBoliviano(candidatos[0] ?? '')
          if (valor === null || valor <= 0) {
            for (const c of candidatos.slice(1)) {
              const v = parsearNumeroBoliviano(c)
              if (v !== null && v > 0) { valor = v; break }
            }
          }
          if (valor !== null && valor > 0) {
            resultados.set(dato.slug, { valor })
            break
          }
        }
      }
    }

    if (cells.length < 3) continue

    const pais = cells[0]?.toUpperCase().trim() ?? ''
    const unidadMonetaria = cells[1]?.toUpperCase().trim() ?? ''
    const codigoMoneda = cells[2]?.toUpperCase().trim() ?? ''
    const tcEnBs = cells[3]?.trim()
    const tcEnME = cells.length > 4 ? cells[4]?.trim() : undefined

    // ─── Estrategia 1: Match por código de moneda (cells[2]) ───
    // ─── Metales ORO/PLATA: el BCB rediseñó la sección a 3 columnas
    //     (ORO | ONZA TROY ORO | 3,778.63); el valor es la última celda
    //     parseable — cubre también la estructura legacy con código ──
    if (unidadMonetaria.includes('ONZA TROY')) {
      const esOro = unidadMonetaria.includes('ORO') || pais.includes('ORO')
      const esPlata = unidadMonetaria.includes('PLATA') || pais.includes('PLATA')
      if (esOro || esPlata) {
        const slugMetal = esOro ? 'com-oro-bcb' : 'com-plata-bcb'
        let valorMetal: number | null = null
        for (let i = cells.length - 1; i >= 2; i--) {
          const v = parsearNumeroBoliviano(cells[i] ?? '')
          if (v !== null && v > 0) { valorMetal = v; break }
        }
        if (valorMetal !== null && valorMetal > 0) {
          resultados.set(slugMetal, { valor: valorMetal })
        }
      }
      continue
    }

    if (codigoMoneda && BCB_CODIGO_MAP[codigoMoneda]) {
      const config = BCB_CODIGO_MAP[codigoMoneda]

      // (ORO/PLATA ya se resuelven arriba, antes de la estrategia por código)

      // Para divisas: usar cells[3] como TC en Bs
      if (tcEnBs) {
        const valor = parsearNumeroBoliviano(tcEnBs)
        if (valor !== null && valor > 0) {
          const valorME = tcEnME ? parsearNumeroBoliviano(tcEnME) ?? undefined : undefined
          resultados.set(config.slug, { valor, valorME })
        }
      }
      continue
    }

    // ─── Estrategia 2: Match por nombre (fallback) ────────────
    for (const [nombre, config] of Object.entries(BCB_NOMBRE_MAP)) {
      if (unidadMonetaria.includes(nombre)) {
        // Verificar país si es necesario
        if (config.requierePais && !pais.includes(config.requierePais)) continue

        const valor = parsearNumeroBoliviano(tcEnBs)
        if (valor !== null && valor > 0) {
          resultados.set(config.slug, { valor, valorME: undefined })
        }
        break
      }
    }

  }

  return resultados
}

// ─── Cache del HTML del BCB (para no fetchear N veces) ──────────

// ─── Entidades HTML del BCB ────────────────────────────────────────
// El BCB sirve su tabla con entidades: D&Oacute;LAR, PER&uacute;, UNI&Oacute;N…
// Buscar 'DOLAR' literal en el HTML crudo nunca funciona: decodificar ANTES de validar.

const ENTIDADES_HTML: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', uacute: 'ú', ntilde: 'ñ',
  Aacute: 'Á', Eacute: 'É', Iacute: 'Í', Oacute: 'Ó', Uacute: 'Ú', Ntilde: 'Ñ',
  uuml: 'ü', Uuml: 'Ü', ccedil: 'ç', Ccedil: 'Ç', auml: 'ä', ouml: 'ö',
}

/** Decodifica entidades HTML (numéricas y nombradas): D&Oacute;LAR → DÓLAR. */
function decodificarEntidadesHtml(html: string): string {
  return html
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCharCode(parseInt(d, 10)))
    .replace(/&#x([0-9A-Fa-f]+);/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&([a-zA-Z][a-zA-Z0-9]*);/g, (m: string, n: string) => ENTIDADES_HTML[n] ?? m)
}

/**
 * Puerta de validación del HTML de cotizaciones (ya decodificado).
 * Falla RUIDOSA: registra qué marcador falta — la puerta anterior
 * (includes('DOLAR') literal) rechazaba el HTML bueno en silencio.
 */
function esHtmlCotizacionesBcb(html: string): boolean {
  const marcadores: Array<[string, boolean]> = [
    ['TIPO DE CAMBIO', html.includes('TIPO DE CAMBIO')],
    ['DÓLAR o USD', /D[ÓO]LAR/i.test(html) || html.includes('USD')],
    ['EURO o EUR', html.includes('EURO') || html.includes('EUR')],
  ]
  const faltan = marcadores.filter(([, ok]) => !ok).map(([nombre]) => nombre)
  if (faltan.length > 0) {
    console.warn(`[BCB] HTML rechazado — faltan marcadores: ${faltan.join(', ')}`)
    return false
  }
  return true
}

let bcbCache: { html: string; timestamp: number } | null = null
const BCB_CACHE_TTL = 55 * 60 * 1000 // 55 minutos (se actualiza cada hora aprox.)

/**
 * Obtiene el HTML de la tabla de cotizaciones del BCB.
 * Intenta: iframe directo (otras/ultimo.php) → iframe extraído → HTML directo.
 * Cachea el resultado para evitar requests duplicados.
 */
async function obtenerHtmlBcb(): Promise<{ html: string; fuente: string } | null> {
  // Verificar caché
  if (bcbCache && Date.now() - bcbCache.timestamp < BCB_CACHE_TTL) {
    return { html: bcbCache.html, fuente: 'cache' }
  }

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Accept': 'text/html,application/xhtml+xml',
  }

  // Un intento = fetch + decodificar entidades + puerta de validación ruidosa
  const intentar = async (url: string, fuente: string): Promise<{ html: string; fuente: string } | null> => {
    try {
      const resp = await fetch(url, { headers, signal: AbortSignal.timeout(15000) })
      if (!resp.ok) return null
      // El BCB sirve entidades HTML (D&Oacute;LAR): decodificar ANTES de validar
      const html = decodificarEntidadesHtml(await resp.text())
      if (!esHtmlCotizacionesBcb(html)) return null
      bcbCache = { html, timestamp: Date.now() }
      console.log(`[BCB] Datos obtenidos (${fuente}): ${url}`)
      return { html, fuente }
    } catch (err) {
      console.warn(`[BCB] Error accediendo a ${url}:`, err instanceof Error ? err.message : 'unknown')
      return null
    }
  }

  // ── Intento 1: URL directa del iframe (más confiable) ──────
  const directo = await intentar('https://www.bcb.gob.bo/librerias/indicadores/otras/ultimo.php', 'url_directa')
  if (directo) return directo

  // ── Intento 2: Página principal → extraer URL del iframe ────
  try {
    const response = await fetch('https://www.bcb.gob.bo/?q=cotizaciones_tc', {
      headers,
      signal: AbortSignal.timeout(15000),
    })
    if (response.ok) {
      const pageHtml = decodificarEntidadesHtml(await response.text())
      const iframeUrl = extraerIframeUrl(pageHtml)
      if (iframeUrl) {
        const viaIframe = await intentar(iframeUrl, 'iframe_extraido')
        if (viaIframe) return viaIframe
      }
      // ── Intento 3: la tabla viene incrustada en la propia página ──
      if (esHtmlCotizacionesBcb(pageHtml)) {
        bcbCache = { html: pageHtml, timestamp: Date.now() }
        console.log('[BCB] Datos obtenidos de la página principal (html_directo)')
        return { html: pageHtml, fuente: 'html_directo' }
      }
    }
  } catch (err) {
    console.warn('[BCB] Error accediendo a la página principal:', err instanceof Error ? err.message : 'unknown')
  }

  console.warn('[BCB] No se pudo obtener un HTML de cotizaciones válido')
  return null
}

export function invalidarCacheBcb(): void {
  bcbCache = null
}

// ─── Capturadores individuales ───────────────────────────────────

/**
 * Obtiene TODOS los datos del BCB en una sola llamada.
 * Retorna un Map con slug → { valor, valorME }.
 *
 * Datos disponibles:
 * - tc-oficial-bcb: Dólar Venta (Bs/USD)
 * - tc-oficial-compra: Dólar Compra (Bs/USD)
 * - fx-eur-usd, fx-jpy-usd, fx-brl-usd, fx-pen-usd, fx-clp-usd,
 *   fx-ars-usd, fx-pyg-usd, fx-cny-usd, fx-gbp-usd, fx-chf-usd, fx-czk-usd
 * - com-oro-bcb: Oro (USD/oz)
 * - com-plata-bcb: Plata (USD/oz)
 * - macro-sofr-bcb: Tasa SOFR (%)
 * - macro-ufv-bcb: UFV (Bs/UFV)
 */
export async function capturarTodosBcb(): Promise<Map<string, { valor: number; valorME?: number }>> {
  const resultado = await obtenerHtmlBcb()
  if (!resultado) {
    console.warn('[BCB] No se pudo obtener datos del BCB')
    return new Map()
  }

  return parsearTablaBcb(resultado.html)
}

/**
 * Captura el Tipo de Cambio Oficial (USD Venta o Compra) del BCB.
 * Usa la función genérica capturarTodosBcb() y extrae el slug solicitado.
 *
 * @param tipo - 'venta' (default) o 'compra'
 */
export async function capturarTcOficial(tipo: 'venta' | 'compra' = 'venta'): Promise<CapturaResult> {
  const slug = tipo === 'compra' ? 'tc-oficial-compra' : 'tc-oficial-bcb'
  const fecha = new Date()

  // ── Estrategia 1: BCB (fuente oficial primaria) ─────────────
  try {
    const datos = await capturarTodosBcb()
    const tcData = datos.get(slug)

    if (tcData && tcData.valor > 0) {
      const etiqueta = tipo === 'compra' ? 'Compra' : 'Venta'
      console.log(`[TC Oficial ${etiqueta}] BCB OK: ${tcData.valor.toFixed(2)} Bs/USD`)
      return {
        slug,
        valor: Number(tcData.valor.toFixed(2)),
        valorTexto: `${tcData.valor.toFixed(2)} Bs/USD`,
        confiable: true,
        fecha,
        metadata: JSON.stringify({
          fuente: 'Banco Central de Bolivia',
          metodo: 'bcb_tabla_cotizaciones',
          valorME: tcData.valorME,
        }),
      }
    }
  } catch (err) {
    console.warn(`[TC Oficial ${tipo}] BCB error:`, err)
  }

  // ── Estrategia 2: Yahoo Finance BOB=X (respaldo) ────────────
  try {
    const yahooUrl = 'https://query1.finance.yahoo.com/v8/finance/chart/BOB=X?interval=1d&range=2d'
    const resp = await fetch(yahooUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      signal: AbortSignal.timeout(10000),
    })
    if (resp.ok) {
      const data = await resp.json()
      const price = data?.chart?.result?.[0]?.meta?.regularMarketPrice
      if (price && price > 0) {
        console.log(`[TC Oficial ${tipo}] Yahoo fallback OK: ${price.toFixed(2)} Bs/USD`)
        return {
          slug,
          valor: Number(price.toFixed(2)),
          valorTexto: `${price.toFixed(2)} Bs/USD`,
          confiable: true,
          fecha,
          metadata: JSON.stringify({ fuente: 'Yahoo Finance (BOB=X)', metodo: 'fallback_yahoo' }),
        }
      }
    }
  } catch { /* seguir */ }

  // ── Estrategia 3: Servicio de indicadores (fallback final) ──
  try {
    const indicador = await getIndicador(slug as SlugIndicador)
    if (indicador && indicador.valor > 0) {
      console.log(`[TC Oficial ${tipo}] Servicio fallback: ${indicador.valor} Bs/USD`)
      return {
        slug,
        valor: Number(indicador.valor.toFixed(2)),
        valorTexto: `${indicador.valor.toFixed(2)} Bs/USD`,
        confiable: indicador.confiable,
        fecha,
        metadata: JSON.stringify({ fuente: indicador.fuente, metodo: 'fallback_servicio' }),
      }
    }
  } catch { /* seguir */ }

  // ── Fail-closed: sin valor estático ──────────────────────────
  // FIX 2026-12-06 (E11): el 6.96 era el TC fijo pre-flotación — veneno.
  // valor=0 → capturarUno NO escribe en BD (preserva el valor anterior).
  console.warn(`[TC Oficial ${tipo}] Todas las fuentes fallaron — sin valor`)
  return {
    slug,
    valor: 0,
    valorTexto: 'N/D',
    confiable: false,
    fecha,
    metadata: JSON.stringify({ error: 'Todas las fuentes fallaron', metodo: 'fail_closed' }),
  }
}

/**
 * Captura una divisa específica del BCB.
 * Usa los datos directos de la tabla del BCB (ya en Bs, sin multiplicar).
 * Si el BCB falla, hace fallback a Yahoo × TC oficial.
 */
// Convencion del quote de Yahoo por slug (validada con los valorRaw de julio):
// per-USD (quote = unidades por 1 USD) -> Bs por unidad = TC / quote
// USD-per-X (quote = USD por 1 unidad, ej. EUR) -> Bs por unidad = quote x TC
const FX_PER_USD = new Set([
  'fx-ars-usd', 'fx-brl-usd', 'fx-clp-usd', 'fx-cny-usd', 'fx-czk-usd',
  'fx-jpy-usd', 'fx-pen-usd', 'fx-pyg-usd',
])

export async function capturarDivisaBcb(slug: string): Promise<CapturaResult> {
  const fecha = new Date()

  // Buscar configuración de la moneda en los mapas
  const config =
    Object.values(BCB_CODIGO_MAP).find(c => c.slug === slug) ??
    Object.values(BCB_NOMBRE_MAP).find(c => c.slug === slug)

  if (!config) {
    return {
      slug,
      valor: 0,
      valorTexto: 'N/D',
      confiable: false,
      fecha,
      metadata: JSON.stringify({ error: 'Moneda no configurada en BCB maps' }),
    }
  }

  // ── Estrategia 1: BCB directo (datos ya en Bs) ─────────────
  try {
    const datos = await capturarTodosBcb()
    const dato = datos.get(slug)

    if (dato && dato.valor > 0) {
      const valorFinal = Number(dato.valor.toFixed(config.decimales))
      const valorFormateado = dato.valor.toFixed(config.decimales) // preserva ceros trailing
      console.log(`[FX] ${slug} BCB OK: ${valorFormateado} ${config.unidad}`)
      return {
        slug,
        valor: valorFinal,
        valorTexto: `${valorFormateado} ${config.unidad}`,
        confiable: true,
        fecha,
        metadata: JSON.stringify({
          fuente: 'Banco Central de Bolivia',
          metodo: 'bcb_cotizacion_directa',
          valorME: dato.valorME,
        }),
      }
    }
  } catch (err) {
    console.warn(`[FX] ${slug} BCB error:`, err)
  }

  // ── Estrategia 2: Yahoo Finance × TC Oficial (fallback) ────
  try {
    const response = await fetchIndicadores([slug as SlugIndicador])
    const found = response.indicadores.find(i => i.slug === slug)
    if (found && found.valor > 0) {
      // Obtener TC oficial para convertir a Bs
      const datosBcb = await capturarTodosBcb()
      const tcOficial = datosBcb.get('tc-oficial-bcb')
      // FIX 2026-12-05: eliminado el fallback congelado 6.96 (contamino las 8 tarjetas fx
      // durante 41 dias). Sin TC oficial del dia NO se convierte — fail-closed, sin veneno.
      const tc = tcOficial?.valor ?? null
      if (tc == null) {
        console.warn(`[FX] ${slug}: sin TC oficial del dia — conversion Yahoo omitida (FIX 2026-12-05)`)
        return null
      }
      // FIX 2026-12-06: direccion segun convencion del quote — el × indiscriminado
      // de aqui salio la contaminacion x6.96 (6030 x 6.96 = 41974 en fx-pyg).
      const esPerUsd = FX_PER_USD.has(slug)
      const valorCalculado = esPerUsd ? tc / found.valor : found.valor * tc
      const valorBs = Number(valorCalculado.toFixed(config.decimales))
      const valorBsFormateado = valorCalculado.toFixed(config.decimales)
      console.log(`[FX] ${slug} Yahoo fallback: ${esPerUsd ? `${tc} / ${found.valor}` : `${found.valor} × ${tc}`} = ${valorBsFormateado} ${config.unidad}`)
      return {
        slug,
        valor: valorBs,
        valorTexto: `${valorBsFormateado} ${config.unidad}`,
        confiable: found.confiable,
        fecha,
        metadata: JSON.stringify({
          fuente: found.fuente,
          metodo: `yahoo ${esPerUsd ? '/' : '×'} TC ${tc.toFixed(2)}`,
          valorRaw: found.valor,
          tcUsado: tc,
        }),
      }
    }
  } catch { /* seguir */ }

  // ── Fallback: valor conocido ────────────────────────────────
  const { knownValues } = await import('@/lib/services/indicadores.constants')
  const fallback = (knownValues as Record<string, number>)[slug]
  if (fallback && fallback > 0) {
    return {
      slug,
      valor: fallback,
      valorTexto: `${fallback.toFixed(config.decimales)} ${config.unidad}`,
      confiable: false,
      fecha,
      metadata: JSON.stringify({ error: 'BCB y Yahoo fallaron', metodo: 'fallback_estatico' }),
    }
  }

  return {
    slug,
    valor: 0,
    valorTexto: 'N/D',
    confiable: false,
    fecha,
    metadata: JSON.stringify({ error: 'Sin datos disponibles' }),
  }
}

/**
 * Captura metales preciosos del BCB (Oro y Plata en USD/oz).
 * Usa datos directos de la tabla de cotizaciones del BCB.
 */
export async function capturarMetalesBcb(slug: string): Promise<CapturaResult> {
  const fecha = new Date()

  const config =
    Object.values(BCB_CODIGO_MAP).find(c => c.slug === slug) ??
    Object.values(BCB_NOMBRE_MAP).find(c => c.slug === slug)

  if (!config) {
    return {
      slug,
      valor: 0,
      valorTexto: 'N/D',
      confiable: false,
      fecha,
      metadata: JSON.stringify({ error: 'Metal no configurado en BCB maps' }),
    }
  }

  // ── Estrategia 1: BCB (fuente oficial) ─────────────────────
  try {
    const datos = await capturarTodosBcb()
    const dato = datos.get(slug)

    if (dato && dato.valor > 0) {
      const valorFinal = Number(dato.valor.toFixed(config.decimales))
      const valorFormateado = dato.valor.toLocaleString('es-BO', {
        minimumFractionDigits: config.decimales,
        maximumFractionDigits: config.decimales,
      })
      console.log(`[Metal] ${slug} BCB OK: ${valorFormateado} ${config.unidad}`)
      return {
        slug,
        valor: valorFinal,
        valorTexto: `${valorFormateado} ${config.unidad}`,
        confiable: true,
        fecha,
        metadata: JSON.stringify({
          fuente: 'Banco Central de Bolivia',
          metodo: 'bcb_cotizacion_metales',
        }),
      }
    }
  } catch (err) {
    console.warn(`[Metal] ${slug} BCB error:`, err)
  }

  // ── Estrategia 2: Yahoo Finance (fallback) ──────────────────
  try {
    const response = await fetchIndicadores([slug as SlugIndicador])
    const found = response.indicadores.find(i => i.slug === slug)
    if (found && found.valor > 0) {
      const valorFormateado = found.valor.toLocaleString('es-BO', {
        minimumFractionDigits: config.decimales,
        maximumFractionDigits: config.decimales,
      })
      console.log(`[Metal] ${slug} Yahoo fallback: ${valorFormateado} ${config.unidad}`)
      return {
        slug,
        valor: found.valor,
        valorTexto: `${valorFormateado} ${config.unidad}`,
        confiable: found.confiable,
        fecha,
        metadata: JSON.stringify({ fuente: found.fuente, metodo: 'fallback_yahoo' }),
      }
    }
  } catch { /* seguir */ }

  // ── Fallback ────────────────────────────────────────────────
  const { knownValues } = await import('@/lib/services/indicadores.constants')
  const fallback = (knownValues as Record<string, number>)[slug]
  if (fallback && fallback > 0) {
    const valorFormateado = fallback.toLocaleString('es-BO', {
      minimumFractionDigits: config.decimales,
      maximumFractionDigits: config.decimales,
    })
    return {
      slug,
      valor: fallback,
      valorTexto: `${valorFormateado} ${config.unidad}`,
      confiable: false,
      fecha,
      metadata: JSON.stringify({ error: 'BCB y Yahoo fallaron', metodo: 'fallback_estatico' }),
    }
  }

  return {
    slug,
    valor: 0,
    valorTexto: 'N/D',
    confiable: false,
    fecha,
    metadata: JSON.stringify({ error: 'Sin datos disponibles' }),
  }
}

/**
 * Captura precios LME y commodities via servicio de indicadores (Yahoo + Stooq).
 * Usado para metales que NO están en la tabla del BCB (cobre, zinc, estaño, plomo).
 */
export async function capturarLmeReal(
  lmeSlugs: SlugIndicador[]
): Promise<CapturaResult[]> {
  const fecha = new Date()
  const resultados: CapturaResult[] = []

  try {
    const response = await fetchIndicadores(lmeSlugs)

    // Buscar formatoNumero de cada indicador en la config
    for (const ind of response.indicadores) {
      const indDef = (await import('./capturer-tier1.config')).INDICADORES_TIER1.find(d => d.slug === ind.slug)
      const fmt = indDef?.formatoNumero ?? 2
      const valorFormateado = ind.valor.toLocaleString('es-BO', {
        minimumFractionDigits: fmt,
        maximumFractionDigits: fmt,
      })
      resultados.push({
        slug: ind.slug,
        valor: ind.valor,
        valorTexto: `${valorFormateado} ${ind.unidad}`,
        confiable: ind.confiable,
        fecha,
        metadata: JSON.stringify({
          fuente: ind.fuente,
          metodo: ind.confiable ? 'api_real' : 'fallback',
          valorRaw: ind.valor,
          variacionPct: ind.variacion,
          fuentesUsadas: response.fuentesUsadas,
          timestamp: response.timestamp,
        }),
      })
    }

    if (response.errores.length > 0) {
      console.warn('[LME capturer] Errores parciales:', response.errores.map(e => e.mensaje))
    }

    return resultados
  } catch (error) {
    console.error('[LME capturer] Error obteniendo datos reales:', error)
    return lmeSlugs.map(slug => ({
      slug,
      valor: 0,
      valorTexto: 'N/D',
      confiable: false,
      fecha,
      metadata: JSON.stringify({ error: error instanceof Error ? error.message : 'unknown' }),
    }))
  }
}

/**
 * Captura el Valor Referencial del USD del BCB (compra y venta).
 *
 * Este valor se publica en la página PRINCIPAL del BCB como widget KPI-2:
 *   <article class="bcb-kpi2-card">
 *     <p class="bcb-kpi2-name">Valor referencial del dólar estadounidense</p>
 *     <div class="bcb-kpi2-body">
 *       <div class="bcb-row"><div class="bcb-lbl">Compra</div>...<div class="bcb-val">9,93</div></div>
 *       <div class="bcb-row"><div class="bcb-lbl">Venta</div>...<div class="bcb-val">10,14</div></div>
 *     </div>
 *   </article>
 *
 * NOTA: Este es DISTINTO del TC Oficial (Compra 6.86 / Venta 6.96).
 * El Valor Referencial refleja el mercado paralelo/libre.
 */
export async function capturarTcParalelo(tipo: 'venta' | 'compra' = 'venta'): Promise<CapturaResult> {
  const slug = tipo === 'compra' ? 'tc-paralelo-compra' : 'tc-paralelo-venta'
  const fecha = new Date()

  const headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Accept': 'text/html,application/xhtml+xml',
  }

  // ── Estrategia 1: Scraping de la página principal del BCB ──
  // El widget de Valor Referencial está en la homepage, NO en cotizaciones_tc
  try {
    const bcbUrl = 'https://www.bcb.gob.bo/'
    const resp = await fetch(bcbUrl, {
      headers,
      signal: AbortSignal.timeout(15000),
    })

    if (resp.ok) {
      // FIX 2026-12-06: el BCB sirve entidades HTML (d&oacute;lar) — decodificar ANTES de buscar
      const html = decodificarEntidadesHtml(await resp.text())

      // Buscar la sección "Valor referencial del dólar estadounidense"
      const refIdx = html.indexOf('Valor referencial')
      if (refIdx >= 0) {
        // Extraer el bloque de la tarjeta (hasta el cierre </article>)
        const bloqueStart = refIdx
        const bloqueEnd = html.indexOf('</article>', bloqueStart)
        if (bloqueEnd >= 0) {
          const bloque = html.slice(bloqueStart, bloqueEnd)

          // Extraer Compra y Venta del bloque usando regex por labels
          // Formato: <div class="bcb-lbl">Compra</div>...<div class="bcb-val">9,93</div>
          const lblCompraIdx = bloque.search(/bcb-lbl">\s*compra/i)
          const lblVentaIdx = bloque.search(/bcb-lbl">\s*venta/i)

          let compraVal: number | null = null
          let ventaVal: number | null = null

          if (lblCompraIdx >= 0) {
            const valCompraStart = bloque.indexOf('bcb-val">', lblCompraIdx)
            if (valCompraStart >= 0) {
              const valStart = valCompraStart + 'bcb-val">'.length
              const valEnd = bloque.indexOf('</div>', valStart)
              if (valEnd >= 0) {
                compraVal = parsearNumeroBoliviano(bloque.slice(valStart, valEnd))
              }
            }
          }

          if (lblVentaIdx >= 0) {
            const valVentaStart = bloque.indexOf('bcb-val">', lblVentaIdx)
            if (valVentaStart >= 0) {
              const valStart = valVentaStart + 'bcb-val">'.length
              const valEnd = bloque.indexOf('</div>', valStart)
              if (valEnd >= 0) {
                ventaVal = parsearNumeroBoliviano(bloque.slice(valStart, valEnd))
              }
            }
          }

          const valor = tipo === 'compra' ? compraVal : ventaVal
          if (valor !== null && valor > 0) {
            const etiqueta = tipo === 'compra' ? 'Compra' : 'Venta'
            console.log(`[TC Paralelo ${etiqueta}] BCB OK: ${valor.toFixed(2)} Bs/USD`)
            return {
              slug,
              valor: Number(valor.toFixed(2)),
              valorTexto: `${valor.toFixed(2)} Bs/USD`,
              confiable: true,
              fecha,
              metadata: JSON.stringify({
                fuente: 'Banco Central de Bolivia',
                metodo: 'bcb_valor_referencial_homepage',
                compra: compraVal,
                venta: ventaVal,
              }),
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn(`[TC Paralelo ${tipo}] BCB error:`, err instanceof Error ? err.message : 'unknown')
  }

  // ── Estrategia 2: Yahoo BOB=X (tasa de mercado USD/BOB) ────
  // FIX 2026-12-06 (E10-v2): el BCB retiró el widget "Valor Referencial"
  // (Compra/Venta) en el rediseño de la homepage; quedó solo el TCO único
  // (12.09 vigente por ventana de días). La referencia de mercado disponible
  // es Yahoo BOB=X — mismo patrón que capturarTcOficial ya usa como
  // respaldo (probado en producción). La estrategia 1 de arriba queda como
  // detector legacy: si el BCB restaura el widget, vuelve a ganar.
  try {
    const yahooUrl = 'https://query1.finance.yahoo.com/v8/finance/chart/BOB=X?interval=1d&range=2d'
    const resp = await fetch(yahooUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
      signal: AbortSignal.timeout(10000),
    })
    if (resp.ok) {
      const data = await resp.json()
      const price = data?.chart?.result?.[0]?.meta?.regularMarketPrice
      if (price && price > 0) {
        const etiqueta = tipo === 'compra' ? 'Compra' : 'Venta'
        console.log(`[TC Paralelo ${etiqueta}] Yahoo BOB=X OK: ${price.toFixed(2)} Bs/USD`)
        return {
          slug,
          valor: Number(price.toFixed(2)),
          valorTexto: `${price.toFixed(2)} Bs/USD`,
          confiable: true,
          fecha,
          metadata: JSON.stringify({
            fuente: 'Yahoo Finance (BOB=X)',
            metodo: 'mercado_yahoo',
            nota: 'Tasa de mercado USD/BOB: el BCB retiró el widget Valor Referencial en el rediseño',
          }),
        }
      }
    }
  } catch (err) {
    console.warn(`[TC Paralelo ${tipo}] Yahoo BOB=X error:`, err instanceof Error ? err.message : 'unknown')
  }

  // ── Fail-closed: sin valor estático ──────────────────────────
  // valor=0 → capturarUno NO escribe en BD (preserva el valor anterior).
  return {
    slug,
    valor: 0,
    valorTexto: 'N/D',
    confiable: false,
    fecha,
    metadata: JSON.stringify({ error: 'Sin tasa de mercado disponible', metodo: 'fail_closed' }),
  }
}
