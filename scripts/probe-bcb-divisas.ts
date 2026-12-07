import { capturarDivisaBcb } from '../src/lib/indicadores/capturer-tier1'

async function main() {
  for (const slug of ['fx-pyg-usd', 'fx-ars-usd', 'fx-brl-usd'] as const) {
    try {
      const r = await capturarDivisaBcb(slug)
      console.log(`\n=== ${slug} ===`)
      console.log(r ? JSON.stringify(r, null, 2) : 'NULL — estrategia 1 BCB no entrega nada')
    } catch (e) {
      console.log(`\n=== ${slug} === EXCEPCION: ${(e as Error).message}`)
    }
  }
}
main().then(() => process.exit(0)).catch(e => { console.error('FATAL:', e); process.exit(1) })
