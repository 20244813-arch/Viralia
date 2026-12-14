import type { ProofItem } from '../../../shared/books.js';
import type { AirtableSendStatus } from '../../../shared/improve.js';
import { prisma, withDbRetry } from '../../db.js';
import { env, isMock } from '../../env.js';
import { AirtableError, type AirtableClient, type AirtableTable } from '../airtable/client.js';
import { loadMapping, type AirtableMapping } from '../airtable/mapping.js';
import { buildHookFields, fitToTable, type FinalHookData } from '../airtable/records.js';
import { getAirtableClient } from '../airtable/status.js';

// Envío de la versión FINAL de un pasaje a "Hooks virales" (AIRTABLE_HOOKS_TABLE).
// Un registro por pasaje: el id se guarda en el hook y, si se cambia la versión final, se actualiza ese mismo registro.
// Si Airtable falla, la versión queda FINAL en Neon y el envío queda "pendiente" (reintentable) o "error".

export interface AirtableDeps {
  client: AirtableClient | null;
  /** Nombre de la tabla de hooks (AIRTABLE_HOOKS_TABLE) */
  table: string | undefined;
  mapping: () => AirtableMapping;
  /** En modo simulado no se escribe el puntaje de Gemini (sería inventado) */
  mock: boolean;
  /** Esquema de la tabla (para no escribir campos que no existen). null = no se pudo leer */
  schema?: (client: AirtableClient, table: string) => Promise<AirtableTable | null>;
}

const SCHEMA_TTL_MS = 5 * 60 * 1000;
let schemaCache: { at: number; table: string; value: AirtableTable | null } | null = null;

/** Esquema de la tabla de hooks, guardado 5 minutos. Si no hay permiso para leerlo, null (se envía todo). */
async function cachedSchema(client: AirtableClient, table: string): Promise<AirtableTable | null> {
  if (schemaCache && schemaCache.table === table && Date.now() - schemaCache.at < SCHEMA_TTL_MS) return schemaCache.value;
  let value: AirtableTable | null = null;
  try {
    value = (await client.getSchema()).find((t) => t.name === table) ?? null;
  } catch (err) {
    console.warn(`[airtable] no se pudo leer el esquema de "${table}": ${err instanceof Error ? err.message : err}`);
  }
  schemaCache = { at: Date.now(), table, value };
  return value;
}

export const defaultAirtableDeps = (): AirtableDeps => ({
  client: getAirtableClient(),
  table: env.AIRTABLE_HOOKS_TABLE,
  mapping: () => loadMapping(),
  mock: isMock,
  schema: cachedSchema,
});

/** El proof que va a Airtable: el primero verificado en la base (o el primero, si ninguno lo está). */
export function mainProof(proof: ProofItem[]): FinalHookData['proof'] {
  const p = proof.find((x) => x.valid) ?? proof[0];
  if (!p || !p.url) return null;
  return { cuenta: p.cuenta, views: p.views, url: p.url, fuente: /propia|own/i.test(p.fuente) ? 'PROPIA' : 'EXTERNA' };
}

/** Puntaje de la versión: su revisión propia o, en el hook y sus variaciones, la de la fase 7. */
export async function versionScore(versionId: string): Promise<number | null> {
  const v = await withDbRetry(() =>
    prisma.hookVersion.findUniqueOrThrow({
      where: { id: versionId },
      include: { reviews: { orderBy: { createdAt: 'desc' }, take: 1 } },
    }),
  );
  if (v.reviews[0]) return v.reviews[0].score;
  if (v.origin !== 'GENERADO') return null;
  const r = await withDbRetry(() =>
    prisma.review.findFirst({ where: { hookId: v.hookId, versionId: null }, orderBy: { createdAt: 'desc' } }),
  );
  return r?.score ?? null;
}

const UNKNOWN_FIELD = /unknown field name:?\s*"([^"]+)"/i;

/** Un envío a la vez por hook: evita crear dos registros si se pulsa dos veces. */
const inFlight = new Map<string, Promise<AirtableSendStatus | null>>();

export function sendFinalToAirtable(hookId: string, deps: AirtableDeps = defaultAirtableDeps()): Promise<AirtableSendStatus | null> {
  const running = inFlight.get(hookId);
  if (running) return running;
  const p = doSend(hookId, deps).finally(() => inFlight.delete(hookId));
  inFlight.set(hookId, p);
  return p;
}

async function doSend(hookId: string, deps: AirtableDeps): Promise<AirtableSendStatus | null> {
  const hook = await withDbRetry(() =>
    prisma.hook.findUniqueOrThrow({
      where: { id: hookId },
      include: {
        versions: { where: { isFinal: true }, take: 1 },
        passage: { include: { analysis: { include: { book: { select: { title: true } } } } } },
      },
    }),
  );
  const final = hook.versions[0];
  if (!final) return null;

  const save = (status: AirtableSendStatus, data: { error?: string | null; recordId?: string | null; skipped?: string[] } = {}) =>
    withDbRetry(() =>
      prisma.hook.update({
        where: { id: hookId },
        data: {
          airtableStatus: status,
          airtableError: data.error ?? null,
          ...(data.recordId !== undefined ? { airtableRecordId: data.recordId } : {}),
          ...(data.skipped ? { airtableSkipped: data.skipped } : {}),
          ...(status === 'enviado' ? { airtableSentAt: new Date() } : {}),
        },
      }),
    ).then(() => status);

  if (!deps.client) return save('error', { error: 'Airtable no está configurado: faltan AIRTABLE_TOKEN o AIRTABLE_BASE_ID.' });
  if (!deps.table) return save('error', { error: 'Falta la variable AIRTABLE_HOOKS_TABLE (tabla "Hooks virales").' });

  let mapping: AirtableMapping;
  try {
    mapping = deps.mapping();
  } catch (err) {
    return save('error', { error: err instanceof Error ? err.message : String(err) });
  }

  const p = hook.passage;
  const data: FinalHookData = {
    hookFinal: final.text,
    libro: p.analysis.book.title,
    capitulo: p.chapter || null,
    paginas: p.pages,
    pasaje: p.fullText,
    frasePantalla: p.screenQuote,
    why: hook.why,
    proof: mainProof(hook.proof as unknown as ProofItem[]),
    formatoSugerido: hook.suggestedFormat || null,
    puntajeGemini: await versionScore(final.id),
    cuerpo: final.body ?? p.body,
  };
  const existing = hook.airtableRecordId;
  const all = buildHookFields(mapping.hooks, data, { mock: deps.mock, clearEmpty: Boolean(existing) });
  const schema = deps.schema ? await deps.schema(deps.client, deps.table) : null;
  let { fields, skipped } = fitToTable(all, schema);
  if (!(mapping.hooks.escritura.hookFinal in fields)) {
    return save('error', {
      error: `La tabla "${deps.table}" no tiene el campo "${mapping.hooks.escritura.hookFinal}" (hook final). Revisa "Verificar Airtable".`,
      skipped,
    });
  }

  try {
    let recordId = existing;
    // Sin esquema, un campo inexistente se detecta por el error 422 de Airtable: se quita y se reintenta
    for (let tries = 0; ; tries++) {
      try {
        if (recordId) {
          try {
            await deps.client.updateRecord(deps.table, recordId, fields);
          } catch (err) {
            // El registro se borró a mano en Airtable: se crea uno nuevo con todos los campos
            if (!(err instanceof AirtableError && err.status === 404)) throw err;
            recordId = null;
            fields = fitToTable(buildHookFields(mapping.hooks, data, { mock: deps.mock }), schema).fields;
            recordId = await deps.client.createRecord(deps.table, fields);
          }
        } else {
          recordId = await deps.client.createRecord(deps.table, fields);
        }
        break;
      } catch (err) {
        const unknown = err instanceof AirtableError && err.status === 422 ? UNKNOWN_FIELD.exec(err.message)?.[1] : undefined;
        if (!unknown || !(unknown in fields) || unknown === mapping.hooks.escritura.hookFinal || tries >= 5) throw err;
        const { [unknown]: _dropped, ...rest } = fields;
        fields = rest;
        skipped = [...skipped, unknown];
      }
    }
    if (skipped.length) console.warn(`[airtable] hook ${hookId}: no se escribieron ${skipped.join(', ')} (no existen en "${deps.table}")`);
    return save('enviado', { recordId, skipped });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // 429, 5xx o sin red: vale la pena reintentar. Credenciales, permisos o datos rechazados: error
    const temporary = !(err instanceof AirtableError) || err.status === 429 || err.status >= 500;
    console.warn(`[airtable] envío del hook ${hookId} fallido: ${msg}`);
    return save(temporary ? 'pendiente' : 'error', { error: msg, skipped });
  }
}
