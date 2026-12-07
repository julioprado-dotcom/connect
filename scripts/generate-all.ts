#!/usr/bin/env npx tsx
import 'dotenv/config';
import { generateProductoInterno } from '../src/lib/generation/generate-internal';
import type { TipoBoletin } from '../src/types/bulletin';

const PRODUCTOS: TipoBoletin[] = [
  'EL_TERMOMETRO','SALDO_DEL_DIA','EL_FOCO','EL_ESPECIALIZADO',
  'EL_INFORME_CERRADO','EL_RADAR','FICHA_LEGISLADOR',
  'BOLETIN_DEL_GRANO','ALERTA_TEMPRANA','VOZ_Y_VOTO',
  'EL_HILO','FOCO_DE_LA_SEMANA',
];

async function main() {
  console.log('=== DECODEX: Generacion Masiva ===');
  for (let i = 0; i < PRODUCTOS.length; i++) {
    const tipo = PRODUCTOS[i];
    console.log(`\n[${i+1}/${PRODUCTOS.length}] ${tipo}...`);
    const start = Date.now();
    try {
      const r = await generateProductoInterno({ tipoBoletin: tipo });
      const s = Math.round((Date.now()-start)/1000);
      console.log(r.exito ? `[OK] ${tipo} en ${s}s` : `[SKIP] ${tipo}: ${r.error||'sin datos'}`);
    } catch(e) {
      console.log(`[ERROR] ${tipo}:`, e instanceof Error ? e.message : e);
    }
  }
  console.log('\n=== FIN ===');
  process.exit(0);
}
main();
