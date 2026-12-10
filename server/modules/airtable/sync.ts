import type { SourceKind, SyncReport, SyncSourceReport } from '../../../shared/airtable.js';
import type { AirtableClient } from './client.js';
import type { AirtableMapping, SourceMapping } from './mapping.js';
import { recordToVideo, type NormalizedVideo, type Platform } from './records.js';
import { ownTableName, verifyMapping, type VerifySettings } from './verify.js';

// Sincronización de las dos fuentes de Airtable (solo lectura) hacia la base de Viralia.
// 1) verifica el esquema, 2) lee TODO de ambas fuentes, 3) fusiona por video, 4) guarda solo lo que cambió.
// Si la lectura de Airtable falla, no se escribe nada en la base.

/** Datos de la tabla Video. */
export interface VideoData {
  dedupeKey: string;
  url: string;
  platform: Platform;
  account: string;
  views: number | null;
  likes: number | null;
  saves: number | null;
  comments: number | null;
  shares: number | null;
  usesAltMetric: boolean;
  publishedAt: Date | null;
  caption: string | null;
  knownHookText: string | null;
}

/** Datos de la tabla VideoSource (de dónde viene un video). */
export interface SourceLink {
  dedupeKey: string;
  kind: SourceKind;
  airtableTable: string;
  airtableRecordId: string;
  originAccount: string | null;
  label: string | null;
}

export const sourceKey = (table: string, recordId: string) => `${table}\u0000${recordId}`;

export interface StoreSnapshot {
  /** Videos existentes, por dedupeKey (solo los pedidos) */
  videos: Map<string, VideoData>;
  /** Vínculos existentes de las tablas pedidas, por sourceKey(tabla, recordId) */
  sources: Map<string, SourceLink>;
}

/** Dónde se guardan los videos: Prisma en la app, un Map en las pruebas. */
export interface VideoStore {
  snapshot(keys: string[], tables: string[]): Promise<StoreSnapshot>;
  /** Crea o actualiza por dedupeKey */
  upsertVideos(videos: VideoData[]): Promise<void>;
  /** Crea o actualiza por (airtableTable, airtableRecordId) */
  upsertSources(links: SourceLink[]): Promise<void>;
  /** Totales después de guardar: videos y videos con cada fuente */
  stats(): Promise<{ total: number; PROPIA: number; EXTERNA: number }>;
}

export interface SyncSettings extends VerifySettings {
  ownView: string | undefined;
}

interface SourceRead {
  report: SyncSourceReport;
  videos: NormalizedVideo[];
  source: SourceMapping;
}

async function readSource(
  client: AirtableClient,
  kind: SourceKind,
  table: string,
  view: string | null,
  source: SourceMapping,
): Promise<SourceRead> {
  const { records, pages } = await client.listRecords(table, view ? { view } : {});
  const report: SyncSourceReport = {
    kind,
    table,
    view,
    pages,
    read: records.length,
    valid: 0,
    skipped: [],
    warnings: [],
    storedVideos: 0,
  };
  const videos: NormalizedVideo[] = [];
  for (const record of records) {
    const out = recordToVideo(record, source, kind);
    if ('skipped' in out) {
      report.skipped.push({ recordId: record.id, reason: out.skipped });
      continue;
    }
    videos.push(out.video);
    for (const w of out.warnings) report.warnings.push({ recordId: record.id, reason: w });
  }
  report.valid = videos.length;
  return { report, videos, source };
}

const FIELDS = [
  'url',
  'platform',
  'account',
  'views',
  'likes',
  'saves',
  'comments',
  'shares',
  'publishedAt',
  'caption',
  'knownHookText',
] as const;

/**
 * Une las filas del mismo video. La fuente propia manda (sus métricas son las del equipo);
 * los datos que falten se completan con la otra fuente.
 */
export function mergeVideos(rows: NormalizedVideo[]): VideoData {
  const ordered = [...rows].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'PROPIA' ? -1 : 1));
  const pick = <K extends (typeof FIELDS)[number]>(k: K): NormalizedVideo[K] =>
    (ordered.find((r) => r[k] != null)?.[k] ?? null) as NormalizedVideo[K];
  const data: VideoData = {
    dedupeKey: ordered[0].dedupeKey,
    url: pick('url'),
    platform: pick('platform'),
    account: pick('account'),
    views: pick('views'),
    likes: pick('likes'),
    saves: pick('saves'),
    comments: pick('comments'),
    shares: pick('shares'),
    usesAltMetric: false,
    publishedAt: pick('publishedAt'),
    caption: pick('caption'),
    knownHookText: pick('knownHookText'),
  };
  data.usesAltMetric = data.platform === 'INSTAGRAM' && data.views == null;
  return data;
}

const same = (a: unknown, b: unknown) =>
  a instanceof Date || b instanceof Date
    ? (a as Date | null)?.getTime() === (b as Date | null)?.getTime()
    : (a ?? null) === (b ?? null);

export function videoChanged(before: VideoData, after: VideoData): boolean {
  return !FIELDS.every((k) => same(before[k], after[k])) || before.usesAltMetric !== after.usesAltMetric;
}

export async function syncAirtable(opts: {
  client: AirtableClient;
  mapping: AirtableMapping;
  settings: SyncSettings;
  store: VideoStore;
}): Promise<SyncReport> {
  const { client, mapping, settings, store } = opts;
  const startedAt = new Date().toISOString();

  // 1) Esquema: si falta un campo obligatorio, se detiene con un mensaje claro
  const schema = await client.getSchema();
  const check = verifyMapping(schema, mapping, settings);
  if (!check.ok) {
    const errors = check.problems.filter((p) => p.severity === 'error');
    throw new Error(
      `No se sincronizó: el mapeo de Airtable tiene ${errors.length} error(es). ` +
        errors.map((p) => `${p.where}: ${p.message}`).join(' | '),
    );
  }
  const schemaWarnings = check.problems.map((p) => `${p.where}: ${p.message}`);

  // 2) Lectura completa de ambas fuentes (antes de escribir nada)
  const ownTable = ownTableName(mapping, settings);
  const reads: SourceRead[] = [await readSource(client, 'PROPIA', ownTable, settings.ownView ?? null, mapping.propia)];
  if (settings.externalTable) {
    reads.push(await readSource(client, 'EXTERNA', settings.externalTable, null, mapping.externa));
  }

  // 3) Fusión por video
  const groups = new Map<string, NormalizedVideo[]>();
  let duplicatesWithinSource = 0;
  for (const { videos } of reads) {
    const seen = new Set<string>();
    for (const v of videos) {
      if (seen.has(v.dedupeKey)) duplicatesWithinSource++;
      seen.add(v.dedupeKey);
      const list = groups.get(v.dedupeKey) ?? [];
      list.push(v);
      groups.set(v.dedupeKey, list);
    }
  }
  let mergedAcrossSources = 0;
  const merged: VideoData[] = [];
  for (const rows of groups.values()) {
    if (new Set(rows.map((r) => r.kind)).size > 1) mergedAcrossSources++;
    merged.push(mergeVideos(rows));
  }

  const links: SourceLink[] = reads.flatMap(({ videos, report }) =>
    videos.map((v) => ({
      dedupeKey: v.dedupeKey,
      kind: v.kind,
      airtableTable: report.table,
      airtableRecordId: v.airtableRecordId,
      originAccount: v.kind === 'EXTERNA' ? v.account : null,
      label: v.label,
    })),
  );

  // 4) Guardar solo lo nuevo o lo que cambió
  const snap = await store.snapshot(
    merged.map((v) => v.dedupeKey),
    reads.map((r) => r.report.table),
  );
  let created = 0;
  let updated = 0;
  const toWrite: VideoData[] = [];
  for (const v of merged) {
    const before = snap.videos.get(v.dedupeKey);
    if (!before) created++;
    else if (videoChanged(before, v)) updated++;
    else continue;
    toWrite.push(v);
  }
  const linksToWrite = links.filter((l) => {
    const before = snap.sources.get(sourceKey(l.airtableTable, l.airtableRecordId));
    return (
      !before ||
      before.dedupeKey !== l.dedupeKey ||
      before.kind !== l.kind ||
      before.originAccount !== l.originAccount ||
      before.label !== l.label
    );
  });
  await store.upsertVideos(toWrite);
  await store.upsertSources(linksToWrite);

  const stats = await store.stats();
  for (const r of reads) r.report.storedVideos = stats[r.report.kind];

  return {
    startedAt,
    finishedAt: new Date().toISOString(),
    sources: reads.map((r) => r.report),
    mergedAcrossSources,
    duplicatesWithinSource,
    created,
    updated,
    unchanged: merged.length - created - updated,
    totalVideos: stats.total,
    schemaWarnings,
  };
}

/** Almacén en memoria: para las pruebas (misma semántica de upsert que Prisma). */
export class MemoryVideoStore implements VideoStore {
  videos = new Map<string, VideoData>();
  sources = new Map<string, SourceLink>();

  async snapshot(keys: string[], tables: string[]): Promise<StoreSnapshot> {
    const videos = new Map<string, VideoData>();
    for (const k of keys) {
      const v = this.videos.get(k);
      if (v) videos.set(k, { ...v });
    }
    const sources = new Map<string, SourceLink>();
    for (const [k, s] of this.sources) if (tables.includes(s.airtableTable)) sources.set(k, { ...s });
    return { videos, sources };
  }
  async upsertVideos(videos: VideoData[]) {
    for (const v of videos) this.videos.set(v.dedupeKey, { ...v });
  }
  async upsertSources(links: SourceLink[]) {
    for (const l of links) this.sources.set(sourceKey(l.airtableTable, l.airtableRecordId), { ...l });
  }
  async stats() {
    const withKind = (kind: SourceKind) =>
      new Set([...this.sources.values()].filter((s) => s.kind === kind).map((s) => s.dedupeKey)).size;
    return { total: this.videos.size, PROPIA: withKind('PROPIA'), EXTERNA: withKind('EXTERNA') };
  }
}
