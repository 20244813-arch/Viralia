import { prisma, withDbRetry } from '../../db.js';
import { sourceKey, type SourceLink, type StoreSnapshot, type VideoData, type VideoStore } from './sync.js';

// Almacén de videos en Postgres (local o Neon). Cada paso reintenta si la base está despertando.

const CHUNK = 200;
const chunks = <T>(list: T[], size = CHUNK) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

const VIDEO_SELECT = {
  id: true,
  dedupeKey: true,
  url: true,
  platform: true,
  account: true,
  views: true,
  likes: true,
  saves: true,
  comments: true,
  shares: true,
  usesAltMetric: true,
  publishedAt: true,
  caption: true,
  knownHookText: true,
} as const;

export const prismaVideoStore: VideoStore = {
  async snapshot(keys, tables): Promise<StoreSnapshot> {
    const videos = new Map<string, VideoData>();
    for (const part of chunks(keys)) {
      const rows = await withDbRetry(() =>
        prisma.video.findMany({ where: { dedupeKey: { in: part } }, select: VIDEO_SELECT }),
      );
      for (const { id: _id, ...v } of rows) videos.set(v.dedupeKey, v);
    }
    const sources = new Map<string, SourceLink>();
    const rows = await withDbRetry(() =>
      prisma.videoSource.findMany({
        where: { airtableTable: { in: tables } },
        select: {
          kind: true,
          airtableTable: true,
          airtableRecordId: true,
          originAccount: true,
          label: true,
          video: { select: { dedupeKey: true } },
        },
      }),
    );
    for (const { video, ...s } of rows) {
      sources.set(sourceKey(s.airtableTable, s.airtableRecordId), { ...s, dedupeKey: video.dedupeKey });
    }
    return { videos, sources };
  },

  async upsertVideos(videos) {
    // Nuevos: en bloque (una consulta por cada 200). Existentes: actualización uno a uno.
    const existing = new Set<string>();
    for (const part of chunks(videos.map((v) => v.dedupeKey))) {
      const rows = await withDbRetry(() =>
        prisma.video.findMany({ where: { dedupeKey: { in: part } }, select: { dedupeKey: true } }),
      );
      for (const r of rows) existing.add(r.dedupeKey);
    }
    for (const part of chunks(videos.filter((v) => !existing.has(v.dedupeKey)))) {
      await withDbRetry(() => prisma.video.createMany({ data: part, skipDuplicates: true }));
    }
    for (const part of chunks(videos.filter((v) => existing.has(v.dedupeKey)), 50)) {
      await withDbRetry(() =>
        prisma.$transaction(part.map(({ dedupeKey, ...data }) => prisma.video.update({ where: { dedupeKey }, data }))),
      );
    }
  },

  async upsertSources(links) {
    if (!links.length) return;
    const ids = new Map<string, string>();
    for (const part of chunks([...new Set(links.map((l) => l.dedupeKey))])) {
      const rows = await withDbRetry(() =>
        prisma.video.findMany({ where: { dedupeKey: { in: part } }, select: { id: true, dedupeKey: true } }),
      );
      for (const r of rows) ids.set(r.dedupeKey, r.id);
    }
    const toRow = ({ dedupeKey, ...rest }: SourceLink) => ({ ...rest, videoId: ids.get(dedupeKey)!, syncedAt: new Date() });

    // Vínculos que ya existen (por tabla + registro) se actualizan; los demás se crean en bloque
    const existing = new Set<string>();
    for (const table of new Set(links.map((l) => l.airtableTable))) {
      const recIds = links.filter((l) => l.airtableTable === table).map((l) => l.airtableRecordId);
      for (const part of chunks(recIds)) {
        const rows = await withDbRetry(() =>
          prisma.videoSource.findMany({
            where: { airtableTable: table, airtableRecordId: { in: part } },
            select: { airtableRecordId: true },
          }),
        );
        for (const r of rows) existing.add(sourceKey(table, r.airtableRecordId));
      }
    }
    const isOld = (l: SourceLink) => existing.has(sourceKey(l.airtableTable, l.airtableRecordId));

    for (const part of chunks(links.filter((l) => !isOld(l)))) {
      await withDbRetry(() => prisma.videoSource.createMany({ data: part.map(toRow), skipDuplicates: true }));
    }
    for (const part of chunks(links.filter(isOld), 50)) {
      await withDbRetry(() =>
        prisma.$transaction(
          part.map((l) => {
            const { airtableTable, airtableRecordId, ...data } = toRow(l);
            return prisma.videoSource.update({
              where: { airtableTable_airtableRecordId: { airtableTable, airtableRecordId } },
              data,
            });
          }),
        ),
      );
    }
  },

  async stats() {
    const [total, propia, externa] = await withDbRetry(() =>
      Promise.all([
        prisma.video.count(),
        prisma.video.count({ where: { sources: { some: { kind: 'PROPIA' } } } }),
        prisma.video.count({ where: { sources: { some: { kind: 'EXTERNA' } } } }),
      ]),
    );
    return { total, PROPIA: propia, EXTERNA: externa };
  },
};
