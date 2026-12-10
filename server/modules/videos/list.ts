import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import type { VideoListResponse } from '../../../shared/airtable.js';
import { prisma, withDbRetry } from '../../db.js';
import { getLastSync } from '../airtable/service.js';

// Lista de videos de la pantalla Virales, con filtros por fuente, plataforma y views.

export const VideoListQuery = z.object({
  fuente: z.enum(['todas', 'propia', 'externa', 'ambas']).default('todas'),
  plataforma: z.enum(['todas', 'TIKTOK', 'INSTAGRAM']).default('todas'),
  minViews: z.coerce.number().int().min(0).optional(),
  maxViews: z.coerce.number().int().min(0).optional(),
  orden: z.enum(['views', 'fecha', 'likes', 'saves']).default('views'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

export async function listVideos(raw: unknown): Promise<VideoListResponse> {
  const q = VideoListQuery.parse(raw);

  const where: Prisma.VideoWhereInput = {};
  if (q.fuente === 'propia') where.sources = { some: { kind: 'PROPIA' } };
  if (q.fuente === 'externa') where.sources = { some: { kind: 'EXTERNA' } };
  if (q.fuente === 'ambas') where.AND = [{ sources: { some: { kind: 'PROPIA' } } }, { sources: { some: { kind: 'EXTERNA' } } }];
  if (q.plataforma !== 'todas') where.platform = q.plataforma;
  if (q.minViews != null || q.maxViews != null) where.views = { gte: q.minViews, lte: q.maxViews };

  const orderBy: Prisma.VideoOrderByWithRelationInput =
    q.orden === 'fecha'
      ? { publishedAt: { sort: 'desc', nulls: 'last' } }
      : { [q.orden]: { sort: 'desc', nulls: 'last' } };

  const [rows, total, all, propia, externa, ambas] = await withDbRetry(() =>
    Promise.all([
      prisma.video.findMany({
        where,
        orderBy: [orderBy, { id: 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: { sources: { select: { kind: true } }, analysis: { select: { status: true } } },
      }),
      prisma.video.count({ where }),
      prisma.video.count(),
      prisma.video.count({ where: { sources: { some: { kind: 'PROPIA' } } } }),
      prisma.video.count({ where: { sources: { some: { kind: 'EXTERNA' } } } }),
      prisma.video.count({
        where: { AND: [{ sources: { some: { kind: 'PROPIA' } } }, { sources: { some: { kind: 'EXTERNA' } } }] },
      }),
    ]),
  );

  return {
    items: rows.map((v) => ({
      id: v.id,
      url: v.url,
      platform: v.platform,
      account: v.account,
      views: v.views,
      likes: v.likes,
      saves: v.saves,
      comments: v.comments,
      shares: v.shares,
      usesAltMetric: v.usesAltMetric,
      publishedAt: v.publishedAt?.toISOString() ?? null,
      caption: v.caption,
      sources: [...new Set(v.sources.map((s) => s.kind))].sort(),
      analysisStatus: v.analysis?.status ?? null,
    })),
    total,
    page: q.page,
    pageSize: q.pageSize,
    counts: { all, propia, externa, ambas },
    lastSync: getLastSync(),
  };
}
