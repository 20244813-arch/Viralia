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
    for (const part of chunks(videos, 50)) {
      await withDbRetry(() =>
        prisma.$transaction(
          part.map(({ dedupeKey, ...data }) =>
            prisma.video.upsert({ where: { dedupeKey }, create: { dedupeKey, ...data }, update: data }),
          ),
        ),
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
    for (const part of chunks(links, 50)) {
      await withDbRetry(() =>
        prisma.$transaction(
          part.map(({ dedupeKey, airtableTable, airtableRecordId, ...rest }) => {
            const data = { ...rest, videoId: ids.get(dedupeKey)!, syncedAt: new Date() };
            return prisma.videoSource.upsert({
              where: { airtableTable_airtableRecordId: { airtableTable, airtableRecordId } },
              create: { airtableTable, airtableRecordId, ...data },
              update: data,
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
