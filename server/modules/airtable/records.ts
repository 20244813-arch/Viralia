import type { Platform, SourceKind } from '../../../shared/airtable.js';
import type { AirtableRecord } from './client.js';
import { isMapped, type AirtableMapping, type SourceMapping } from './mapping.js';

// Conversión entre filas de Airtable y datos de Viralia, según config/airtable-fields.json.

export type { AirtableRecord, Platform, SourceKind };

export interface NormalizedVideo {
  airtableRecordId: string;
  kind: SourceKind;
  /** Clave para deduplicar entre fuentes: "tiktok:<id>" o el link normalizado */
  dedupeKey: string;
  externalId: string | null;
  url: string;
  platform: Platform;
  account: string;
  views: number | null;
  likes: number | null;
  saves: number | null;
  comments: number | null;
  shares: number | null;
  /** Instagram sin views: se usan likes (y comentarios, si hay) como métrica */
  usesAltMetric: boolean;
  publishedAt: Date | null;
  caption: string | null;
  label: string | null;
  knownHookText: string | null;
}

/** Texto de un campo: maneja texto simple, selects ({name}), lookups (arrays) y números. */
function asText(value: unknown): string | null {
  if (value == null) return null;
  if (Array.isArray(value)) {
    const parts = value.map(asText).filter((v): v is string => Boolean(v));
    return parts.length ? parts.join('\n\n') : null;
  }
  if (typeof value === 'object') {
    const name = (value as { name?: unknown }).name;
    return typeof name === 'string' ? asText(name) : null;
  }
  const text = String(value).trim();
  return text.length ? text : null;
}

function asNumber(value: unknown): number | null {
  if (Array.isArray(value)) return asNumber(value[0]);
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.replace(/[,\s]/g, ''));
    return Number.isFinite(n) ? Math.round(n) : null;
  }
  return null;
}

function asDate(value: unknown): Date | null {
  const text = asText(value);
  if (!text) return null;
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Link sin parámetros ni barra final, con dominio en minúsculas. */
export function normalizeUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    return `${u.protocol}//${u.hostname.toLowerCase().replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return raw.trim();
  }
}

/** Extrae el id del video desde el link de TikTok o Instagram, si se puede. */
export function idFromUrl(url: string): string | null {
  const tiktok = url.match(/tiktok\.com\/@[^/]+\/(?:video|photo)\/(\d+)/i);
  if (tiktok) return tiktok[1];
  const ig = url.match(/instagram\.com\/(?:[^/]+\/)?(?:p|reel|reels)\/([A-Za-z0-9_-]+)/i);
  return ig ? ig[1] : null;
}

function detectPlatform(url: string): Platform | null {
  if (/tiktok\.com/i.test(url)) return 'TIKTOK';
  if (/instagram\.com/i.test(url)) return 'INSTAGRAM';
  return null;
}

const isHttpUrl = (text: string) => {
  try {
    const u = new URL(text.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
};

/**
 * Convierte una fila de Airtable en un video normalizado.
 * Descarta la fila (con el motivo) si faltan los datos mínimos: un link válido y la cuenta.
 * Los datos opcionales vacíos o inválidos quedan en null; los inválidos se anotan en "warnings".
 */
export function recordToVideo(
  record: AirtableRecord,
  source: SourceMapping,
  kind: SourceKind,
): { video: NormalizedVideo; warnings: string[] } | { skipped: string } {
  const f = source.lectura;
  const get = (name: string | null) => (isMapped(name) ? record.fields[name] : undefined);
  const warnings: string[] = [];

  const rawUrl = asText(get(f.link));
  if (!rawUrl) return { skipped: `sin link (campo "${f.link}")` };
  if (!isHttpUrl(rawUrl)) return { skipped: `link inválido (campo "${f.link}": "${rawUrl.slice(0, 60)}")` };
  const account = asText(get(f.cuenta))?.replace(/^@/, '') ?? null;
  if (!account) return { skipped: `sin cuenta (campo "${f.cuenta}")` };

  /** Número opcional: si hay un valor que no es número, se anota y queda null. */
  const num = (dato: string, field: string | null) => {
    const raw = get(field);
    const n = asNumber(raw);
    if (n == null && raw != null && raw !== '' && !(Array.isArray(raw) && raw.length === 0)) {
      warnings.push(`${dato} no numérico en "${field}" (${JSON.stringify(raw).slice(0, 40)}): queda vacío`);
    }
    return n;
  };

  const platformValue = asText(get(f.plataforma));
  const platform: Platform =
    (platformValue && source.valoresPlataforma[platformValue]) || detectPlatform(rawUrl) || source.plataformaPorDefecto;

  const externalId = asText(get(f.id)) ?? idFromUrl(rawUrl);
  if (!externalId) warnings.push(`sin ID (campo "${f.id}") y no se pudo sacar del link: se deduplica por el link`);
  const url = rawUrl.trim();
  const dedupeKey = externalId ? `${platform.toLowerCase()}:${externalId}` : `url:${normalizeUrl(url)}`;

  const rawDate = get(f.fecha);
  const publishedAt = asDate(rawDate);
  if (!publishedAt && asText(rawDate)) warnings.push(`fecha inválida en "${f.fecha}" ("${asText(rawDate)}"): queda vacía`);

  const views = num('views', f.views);
  return {
    warnings,
    video: {
      airtableRecordId: record.id,
      kind,
      dedupeKey,
      externalId,
      url,
      platform,
      account,
      views,
      likes: num('likes', f.likes),
      saves: num('guardados', f.guardados),
      comments: num('comentarios', f.comentarios),
      shares: num('shares', f.shares),
      usesAltMetric: platform === 'INSTAGRAM' && views == null,
      publishedAt,
      caption: asText(get(f.descripcion)),
      label: asText(get(f.etiqueta)),
      knownHookText: asText(get(f.hookConocido)),
    },
  };
}

// ---------- Escritura en la tabla de hooks ("Hooks virales") ----------

export interface FinalHookData {
  hookFinal: string;
  libro: string;
  capitulo: string | null;
  paginas: string | null;
  pasaje: string;
  frasePantalla: string;
  why: string;
  proof: { cuenta: string; views: number | null; url: string; fuente: SourceKind } | null;
  formatoSugerido: string | null;
  puntajeGemini: number | null;
  /** Cuerpo (microescena después del hook); campo opcional en Airtable */
  cuerpo?: string | null;
}

/** "@cuenta · 12,345 views" */
export function formatProofAccount(cuenta: string, views: number | null): string {
  const handle = `@${cuenta.replace(/^@/, '')}`;
  return views == null ? handle : `${handle} · ${views.toLocaleString('en-US')} views`;
}

/**
 * Arma los campos de la fila para la tabla de hooks. Omite los datos sin campo mapeado.
 * Los valores vacíos se omiten al crear; con clearEmpty (al actualizar) van como null para vaciar el campo.
 * En modo simulado no se escribe el puntaje de Gemini (sería un puntaje inventado).
 */
export function buildHookFields(
  mapping: AirtableMapping['hooks'],
  data: FinalHookData,
  opts: { mock: boolean; clearEmpty?: boolean },
): Record<string, string | number | null> {
  const w = mapping.escritura;
  const out: Record<string, string | number | null> = {};
  const put = (field: string | null, value: string | number | null | undefined) => {
    if (!isMapped(field)) return;
    if (value == null || value === '') {
      if (opts.clearEmpty) out[field] = null;
      return;
    }
    out[field] = value;
  };

  put(w.hookFinal, data.hookFinal);
  put(w.libro, data.libro);
  put(w.capitulo, data.capitulo);
  put(w.paginas, data.paginas);
  put(w.pasaje, data.pasaje);
  put(w.frasePantalla, data.frasePantalla);
  put(w.why, data.why);
  put(w.formatoSugerido, data.formatoSugerido);
  put(w.proofLink, data.proof?.url);
  put(w.proofCuentaViews, data.proof ? formatProofAccount(data.proof.cuenta, data.proof.views) : null);
  put(w.fuente, data.proof ? mapping.valoresFuente[data.proof.fuente] : null);
  put(w.puntajeGemini, opts.mock ? null : data.puntajeGemini);
  put(w.cuerpo, data.cuerpo);
  return out;
}

/**
 * Deja solo los campos que existen en la tabla (y no son calculados). Los demás se devuelven en "skipped"
 * para avisar: p. ej. "Body" si la tabla aún no tiene ese campo. Sin esquema (null) no filtra.
 */
export function fitToTable<T>(
  fields: Record<string, T>,
  table: { fields: { name: string; type: string }[] } | null,
): { fields: Record<string, T>; skipped: string[] } {
  if (!table) return { fields, skipped: [] };
  const writable = new Set(table.fields.filter((f) => !READ_ONLY_FIELD_TYPES.has(f.type)).map((f) => f.name));
  const kept: Record<string, T> = {};
  const skipped: string[] = [];
  for (const [name, value] of Object.entries(fields)) {
    if (writable.has(name)) kept[name] = value;
    else skipped.push(name);
  }
  return { fields: kept, skipped };
}

/** Tipos de campo que Airtable calcula solo (no se pueden escribir). */
export const READ_ONLY_FIELD_TYPES = new Set([
  'formula',
  'rollup',
  'multipleLookupValues',
  'count',
  'autoNumber',
  'createdTime',
  'lastModifiedTime',
  'createdBy',
  'lastModifiedBy',
  'button',
  'aiText',
]);
