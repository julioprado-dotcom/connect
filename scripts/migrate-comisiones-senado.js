const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const COMISIONES_SENADO = [
  { nombre: "Comisión de Constitución", presidente: "Daniel Antonio Ortiz Velásquez" },
  { nombre: "Comisión de Justicia Plural", presidente: "Erick Nelson Soruco Alpire" },
  { nombre: "Comisión de Seguridad del Estado", presidente: "Judith Rosario Garcia Coca" },
  { nombre: "Comisión de Organización Territorial", presidente: "Cesar Mentasti Padilla" },
  { nombre: "Comisión de Planificación Política", presidente: "Eliana Rina Acosta Quispe" },
  { nombre: "Comisión de Economía Plural", presidente: "Ana María Crispin Choque" },
  { nombre: "Comisión de Naciones y Pueblos Indígena", presidente: "José Manuel Ormachea Mendieta" },
  { nombre: "Comisión de Política Social", presidente: "José Sánchez Aguilar" },
  { nombre: "Comisión de Política Internacional", presidente: "Nicanor Gonzalo Cochi Condori" },
  { nombre: "Comisión de Tierra y Territorio", presidente: "Branko Goran Marinkovic Jovicevic" },
];

const VICEPRESIDENTES = [
  { nombre: "Reina Isabel Pallares Morales", comision: "Comisión de Constitución" },
  { nombre: "Cesia Roca Escalante", comision: "Comisión de Justicia Plural" },
  { nombre: "Royer Iván Mamani García", comision: "Comisión de Seguridad del Estado" },
  { nombre: "Marcela Guerrero Villca", comision: "Comisión de Organización Territorial" },
  { nombre: "Sichard Hans Soraide Castedo", comision: "Comisión de Planificación Política" },
  { nombre: "Victor Severo Quispe Santander", comision: "Comisión de Economía Plural" },
  { nombre: "María Elena Pachacute Ticona", comision: "Comisión de Naciones y Pueblos Indígena" },
  { nombre: "Cinthya Inga Gutierrez Gúzman", comision: "Comisión de Política Social" },
  { nombre: "Roxana Mamani Colquehuanca", comision: "Comisión de Política Internacional" },
  { nombre: "Kathia Natalia Miserendino Romero", comision: "Comisión de Tierra y Territorio" },
];

function normalize(str) {
  return str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

async function findPersona(nombre) {
  const apellidos = normalize(nombre).split(' ').slice(-2);
  const personas = await prisma.persona.findMany({
    where: { activa: true },
    select: { id: true, nombre: true, cargoDirectiva: true, partidoSigla: true },
  });
  return personas.find(p => {
    const pNorm = normalize(p.nombre);
    return apellidos.every(ap => pNorm.includes(ap));
  });
}

async function migrate() {
  console.log('=== Migración: Comisiones del Senado → cargoDirectiva ===\n');
  let updated = 0;
  for (const c of COMISIONES_SENADO) {
    const matched = await findPersona(c.presidente);
    if (matched) {
      const cargo = `Presidente: ${c.nombre} (Senado)`;
      if (matched.cargoDirectiva !== cargo) {
        await prisma.persona.update({ where: { id: matched.id }, data: { cargoDirectiva: cargo } });
        console.log(`OK ${matched.nombre} (${matched.partidoSigla}) -> ${cargo}`);
        updated++;
      } else { console.log(`SKIP ${matched.nombre} ya tiene cargo`); }
    } else { console.log(`NO ENCONTRADO: ${c.presidente} (${c.nombre})`); }
  }
  console.log('\n=== Vicepresidentes ===');
  for (const vp of VICEPRESIDENTES) {
    const matched = await findPersona(vp.nombre);
    if (matched) {
      const cargo = `Vicepresidente: ${vp.comision} (Senado)`;
      if (matched.cargoDirectiva !== cargo) {
        await prisma.persona.update({ where: { id: matched.id }, data: { cargoDirectiva: cargo } });
        console.log(`OK ${matched.nombre} -> ${cargo}`);
        updated++;
      } else { console.log(`SKIP ${matched.nombre} ya tiene cargo`); }
    } else { console.log(`NO ENCONTRADO: ${vp.nombre}`); }
  }
  console.log(`\nTotal actualizados: ${updated}`);
  await prisma.$disconnect();
}

migrate().catch(e => { console.error(e); prisma.$disconnect(); process.exit(1); });
