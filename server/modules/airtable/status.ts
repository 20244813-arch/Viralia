import type { AirtableCheckReport } from '../../../shared/airtable.js';
import { env } from '../../env.js';
import { AirtableClient, AirtableError } from './client.js';
import { loadMapping } from './mapping.js';
import { CheckList, ownTableName, verifyMapping, type VerifySettings } from './verify.js';

// "Verificar Airtable": variables, permisos del token y mapeo de campos. Solo lectura.
// Se calcula al arrancar, al pulsar el botón y con npm run verify:airtable.

const NO_CAPS = {
  etiqueta: false,
  descripcion: false,
  escrituraAnalisisPropia: false,
  escrituraAnalisisExterna: false,
};

let last: AirtableCheckReport | null = null;
let running: Promise<AirtableCheckReport> | null = null;

export function getAirtableClient(): AirtableClient | null {
  if (!env.AIRTABLE_TOKEN || !env.AIRTABLE_BASE_ID) return null;
  return new AirtableClient(env.AIRTABLE_TOKEN, env.AIRTABLE_BASE_ID);
}

export function airtableSettings(): VerifySettings {
  return {
    ownTable: env.AIRTABLE_OWN_TABLE,
    ownView: env.AIRTABLE_VIEW,
    externalTable: env.AIRTABLE_EXTERNAL_TABLE,
    hooksTable: env.AIRTABLE_HOOKS_TABLE,
  };
}

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

function checkEnv(checks: CheckList) {
  const where = 'Configuración';
  const vars: [string, string | undefined, 'error' | 'aviso', string][] = [
    ['AIRTABLE_TOKEN', env.AIRTABLE_TOKEN, 'error', 'Token personal de Airtable (también se acepta AIRTABLE_API_KEY).'],
    ['AIRTABLE_BASE_ID', env.AIRTABLE_BASE_ID, 'error', 'ID de la base (empieza con "app").'],
    ['AIRTABLE_VIEW', env.AIRTABLE_VIEW, 'error', 'Vista de videos propios.'],
    ['AIRTABLE_OWN_TABLE', env.AIRTABLE_OWN_TABLE, 'aviso', 'Tabla que contiene AIRTABLE_VIEW; sin ella se usa propia.tabla del mapeo.'],
    ['AIRTABLE_EXTERNAL_TABLE', env.AIRTABLE_EXTERNAL_TABLE, 'error', 'Tabla de virales externos.'],
    ['AIRTABLE_HOOKS_TABLE', env.AIRTABLE_HOOKS_TABLE, 'error', 'Tabla de hooks finales.'],
    ['DATABASE_URL', env.DATABASE_URL, 'error', 'Cadena de conexión a Postgres (local o Neon).'],
  ];
  for (const [name, value, severity, help] of vars) {
    if (value) checks.ok(where, name, 'Definida');
    else checks.problem(severity, where, name, `Falta la variable ${name}. ${help}`, `Agrégala en .env (local) o en Railway.`);
  }
}

/** Ejecuta todas las comprobaciones. No guarda el resultado (eso lo hace runAirtableCheck). */
export async function checkAirtable(client = getAirtableClient()): Promise<AirtableCheckReport> {
  const checkedAt = new Date().toISOString();
  const checks = new CheckList();
  checkEnv(checks);
  const fail = (fatal: string, configured = true): AirtableCheckReport => ({
    checkedAt,
    configured,
    ok: false,
    fatal,
    checks: checks.items,
    problems: checks.problems,
    tables: [],
    capabilities: NO_CAPS,
  });

  if (!client) {
    const missing = [!env.AIRTABLE_TOKEN && 'AIRTABLE_TOKEN', !env.AIRTABLE_BASE_ID && 'AIRTABLE_BASE_ID'].filter(Boolean);
    return fail(`Airtable no está configurado: falta ${missing.join(' y ')}.`, false);
  }

  let mapping;
  try {
    mapping = loadMapping();
    checks.ok('Configuración', 'config/airtable-fields.json', 'Archivo válido');
  } catch (err) {
    checks.problem('error', 'Configuración', 'config/airtable-fields.json', errMsg(err), 'Corrige el archivo (JSON válido y nombres de campo).');
    return fail(errMsg(err));
  }

  // Permiso de esquema
  let schema;
  try {
    schema = await client.getSchema();
    checks.ok('Permisos', 'Leer el esquema (schema.bases:read)', `OK: ${schema.length} tablas en la base`);
  } catch (err) {
    checks.problem(
      'error',
      'Permisos',
      'Leer el esquema (schema.bases:read)',
      errMsg(err),
      err instanceof AirtableError && err.status === 401
        ? 'Genera un token nuevo en airtable.com/create/tokens.'
        : 'Edita el token y agrega el permiso schema.bases:read y acceso a esta base.',
    );
    return fail(errMsg(err));
  }

  const settings = airtableSettings();
  const result = verifyMapping(schema, mapping, settings, checks);

  // Permiso de lectura de registros: 1 registro de cada tabla (solo lectura)
  const reads: [string, string | undefined, string | undefined][] = [
    ['Fuente propia', ownTableName(mapping, settings), settings.ownView],
    ['Fuente externa', settings.externalTable, undefined],
    ['Hooks', settings.hooksTable, undefined],
  ];
  for (const [label, table, view] of reads) {
    if (!table || !schema.some((t) => t.name === table)) continue;
    const what = `Leer registros de "${table}"${view ? ` (vista "${view}")` : ''} (data.records:read)`;
    try {
      await client.listRecords(table, { view, maxRecords: 1 });
      checks.ok('Permisos', what, 'OK');
    } catch (err) {
      checks.problem('error', 'Permisos', what, `${label}: ${errMsg(err)}`, 'Edita el token y agrega el permiso data.records:read.');
    }
  }

  const problems = checks.problems;
  return {
    checkedAt,
    configured: true,
    ...result,
    checks: checks.items,
    problems,
    ok: !problems.some((p) => p.severity === 'error'),
  };
}

/** Ejecuta la verificación (si ya hay una en curso, devuelve esa misma) y la guarda como la última. */
export function runAirtableCheck(): Promise<AirtableCheckReport> {
  running ??= checkAirtable()
    .then((report) => {
      last = report;
      logReport(report);
      return report;
    })
    .finally(() => {
      running = null;
    });
  return running;
}

export function getLastAirtableCheck(): AirtableCheckReport | null {
  return last;
}

function logReport(r: AirtableCheckReport) {
  if (r.fatal) {
    console.warn(`[airtable] ${r.fatal}`);
    return;
  }
  const errors = r.problems.filter((p) => p.severity === 'error').length;
  const warnings = r.problems.length - errors;
  console.log(`[airtable] mapeo verificado: ${errors} error(es), ${warnings} aviso(s)`);
  for (const p of r.problems) console.log(`[airtable]   ${p.severity.toUpperCase()} ${p.where}: ${p.message}`);
}
