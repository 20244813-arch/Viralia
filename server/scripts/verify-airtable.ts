// npm run verify:airtable: verifica variables, permisos y esquema contra la base REAL de Airtable.
// Solo lectura: no escribe en Airtable ni en la base de datos. Sale con código 1 si hay errores.
import { checkAirtable } from '../modules/airtable/status.js';

const ICON = { ok: 'OK     ', aviso: 'AVISO  ', error: 'FALLA  ' } as const;

const report = await checkAirtable();
let group = '';
for (const c of report.checks) {
  if (c.where !== group) {
    group = c.where;
    console.log(`\n${group}`);
  }
  console.log(`  ${ICON[c.status]} ${c.label}${c.status === 'ok' ? '' : `\n           ${c.message}`}${c.fix ? `\n           Qué corregir: ${c.fix}` : ''}`);
}
const errors = report.problems.filter((p) => p.severity === 'error').length;
const warnings = report.problems.length - errors;
const oks = report.checks.filter((c) => c.status === 'ok').length;
console.log(`\n${report.fatal ? `Error general: ${report.fatal}\n` : ''}Resultado: ${oks} OK, ${warnings} aviso(s), ${errors} falla(s).`);
process.exit(report.ok ? 0 : 1);
