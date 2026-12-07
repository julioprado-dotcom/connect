import { capturarUno } from '@/lib/indicadores/capturer-tier1'
async function main() {
  for (const slug of ['tc-paralelo-venta', 'tc-paralelo-compra']) {
    const r = await capturarUno(slug)
    console.log(slug, '->', JSON.stringify(r).slice(0, 130))
  }
  process.exit(0)
}
main().catch(e => { console.error('FATAL', e); process.exit(1) })
