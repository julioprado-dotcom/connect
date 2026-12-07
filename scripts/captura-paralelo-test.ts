// Test E10-v2: capturarTcParalelo (lectura) + capturarUno (escritura BD)
async function main() {
  const mod: any = await import('@/lib/indicadores/capturer-tier1.capturers')
  for (const tipo of ['venta', 'compra'] as const) {
    const r = await mod.capturarTcParalelo(tipo)
    console.log(tipo, '->', JSON.stringify(r))
  }
  try {
    const t1: any = await import('@/lib/indicadores/capturer-tier1')
    console.log('uno venta :', JSON.stringify(await t1.capturarUno('tc-paralelo-venta')))
    console.log('uno compra:', JSON.stringify(await t1.capturarUno('tc-paralelo-compra')))
  } catch (e) { console.log('capturarUno no disponible:', (e as Error).message) }
  process.exit(0)
}
main().catch(e => { console.error('FATAL', e); process.exit(1) })
