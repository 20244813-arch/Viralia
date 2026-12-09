import type { AirtableCheckReport } from '../../../shared/airtable.js';
import { env } from '../../env.js';
import { AirtableClient } from './client.js';
import { loadMapping } from './mapping.js';
import { verifyMapping } from './verify.js';

// Último resultado de "Verificar Airtable". Se calcula al arrancar y al pulsar el botón.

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

async function check(): Promise<AirtableCheckReport> {
  const checkedAt = new Date().toISOString();
  const base = { checkedAt, problems: [], tables: [], capabilities: NO_CAPS };

  const client = getAirtableClient();
  if (!client) {
    const missing = [!env.AIRTABLE_TOKEN && 'AIRTABLE_TOKEN', !env.AIRTABLE_BASE_ID && 'AIRTABLE_BASE_ID'].filter(Boolean);
    return { ...base, configured: false, ok: false, fatal: `Airtable no está configurado: falta ${missing.join(' y ')}.` };
  }

  try {
    const mapping = loadMapping();
    const schema = await client.getSchema();
    const result = verifyMapping(schema, mapping, {
      ownView: env.AIRTABLE_VIEW,
      externalTable: env.AIRTABLE_EXTERNAL_TABLE,
      hooksTable: env.AIRTABLE_HOOKS_TABLE,
    });
    return { checkedAt, configured: true, ...result };
  } catch (err) {
    return { ...base, configured: true, ok: false, fatal: err instanceof Error ? err.message : String(err) };
  }
}

/** Ejecuta la verificación (si ya hay una en curso, devuelve esa misma). */
export function runAirtableCheck(): Promise<AirtableCheckReport> {
  running ??= check()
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
