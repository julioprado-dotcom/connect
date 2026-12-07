// Captura manual Tier 1 — estreno FIX-1 + FIX-2 + E9
import { capturarTodosBcb } from '@/lib/indicadores/capturer-tier1.capturers'
import { capturarTier1 } from '@/lib/indicadores/capturer-tier1'

async function main() {
  console.log('=== 1) Parser BCB en vivo (TS real) ===')
  const datos = await capturarTodosBcb()
  for (const [k, v] of [...datos.entries()].sort()) console.log(`   ${k} = ${v.valor}`)
  console.log(`   total: ${datos.size} indicadores del BCB`)

  console.log('=== 2) capturarTier1 (escribe en BD con guardián dedup) ===')
  const t0 = Date.now()
  const r = await capturarTier1()
  const dt = ((Date.now() - t0) / 1000).toFixed(1)
  console.log(`=== RESUMEN: ${r.exitosos.length}/${r.total} exitosos, ${r.fallidos.length} fallidos (${dt}s) ===`)
  for (const e of r.exitosos) console.log(`   OK ${e.slug} = ${e.valorTexto}`)
  for (const f of r.fallidos) console.log(`   XX ${f.slug}: ${(f as any).error ?? f.metadata ?? 'sin detalle'}`)
  process.exit(0)
}
main().catch(err => { console.error('FATAL', err); process.exit(1) })
