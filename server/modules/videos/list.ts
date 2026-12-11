import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import type { AnalysisStatus, VideoDetail, VideoListItem, VideoListResponse } from '../../../shared/airtable.js';
import { prisma, withDbRetry } from '../../db.js';
import { env } from '../../env.js';
import { getLastSync } from '../airtable/service.js';

// Lista de videos de la pantalla Virales, con filtros por fuente, plataforma, views y estado del análisis.

const STATUSES = ['PENDIENTE', 'PROCESANDO', 'LISTO', 'INCOMPLETO', 'ERROR'] as const;

export const VideoListQuery = z.object({
  fuente: z.enum(['todas', 'propia', 'externa', 'ambas']).default('todas'),
  plataforma: z.enum(['todas', 'TIKTOK', 'INSTAGRAM']).default('todas'),
  estado: z.enum(['todos', 'SIN_ANALIZAR', ...STATUSES]).default('todos'),
  minViews: z.coerce.number().int().min(0).optional(),
  maxViews: z.coerce.number().int().min(0).optional(),
  orden: z.enum(['views', 'fecha', 'likes', 'saves']).default('views'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});

const INCLUDE = {
  sources: { select: { kind: true } },
  analysis: { select: { status: true, data: true, incompleteReason: true, error: true } },
} as const;

type Row = Prisma.VideoGetPayload<{ include: typeof INCLUDE }>;

function toItem(v: Row): VideoListItem {
  const hook = (v.analysis?.data as { hook_texto_pantalla?: string | null } | null)?.hook_texto_pantalla ?? null;
  return {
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
    hookPreview: hook ? (hook.length > 120 ? `${hook.slice(0, 120)}…` : hook) : null,
    analysisNote: v.analysis?.incompleteReason ?? v.analysis?.error ?? null,
  };
}

export async function listVideos(raw: unknown): Promise<VideoListResponse> {
  const q = VideoListQuery.parse(raw);

  const and: Prisma.VideoWhereInput[] = [];
  if (q.fuente === 'propia') and.push({ sources: { some: { kind: 'PROPIA' } } });
  if (q.fuente === 'externa') and.push({ sources: { some: { kind: 'EXTERNA' } } });
  if (q.fuente === 'ambas') and.push({ sources: { some: { kind: 'PROPIA' } } }, { sources: { some: { kind: 'EXTERNA' } } });
  if (q.plataforma !== 'todas') and.push({ platform: q.plataforma });
  if (q.minViews != null || q.maxViews != null) and.push({ views: { gte: q.minViews, lte: q.maxViews } });
  if (q.estado === 'SIN_ANALIZAR') and.push({ analysis: { is: null } });
  else if (q.estado !== 'todos') and.push({ analysis: { is: { status: q.estado } } });
  const where: Prisma.VideoWhereInput = and.length ? { AND: and } : {};

  const orderBy: Prisma.VideoOrderByWithRelationInput =
    q.orden === 'fecha'
      ? { publishedAt: { sort: 'desc', nulls: 'last' } }
      : { [q.orden]: { sort: 'desc', nulls: 'last' } };

  const [rows, total, all, propia, externa, ambas, byStatus] = await withDbRetry(() =>
    Promise.all([
      prisma.video.findMany({
        where,
        orderBy: [orderBy, { id: 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: INCLUDE,
      }),
      prisma.video.count({ where }),
      prisma.video.count(),
      prisma.video.count({ where: { sources: { some: { kind: 'PROPIA' } } } }),
      prisma.video.count({ where: { sources: { some: { kind: 'EXTERNA' } } } }),
      prisma.video.count({
        where: { AND: [{ sources: { some: { kind: 'PROPIA' } } }, { sources: { some: { kind: 'EXTERNA' } } }] },
      }),
      prisma.videoAnalysis.groupBy({ by: ['status'], _count: { _all: true } }),
    ]),
  );

  const analysisCounts = Object.fromEntries([['SIN_ANALIZAR', 0], ...STATUSES.map((s) => [s, 0])]) as VideoListResponse['analysisCounts'];
  let analyzed = 0;
  for (const g of byStatus) {
    analysisCounts[g.status as AnalysisStatus] = g._count._all;
    analyzed += g._count._all;
  }
  analysisCounts.SIN_ANALIZAR = all - analyzed;

  return {
    items: rows.map(toItem),
    total,
    page: q.page,
    pageSize: q.pageSize,
    counts: { all, propia, externa, ambas },
    analysisCounts,
    aiMode: env.AI_MODE,
    lastSync: getLastSync(),
  };
}

export async function getVideoDetail(id: string): Promise<VideoDetail | null> {
  const v = await withDbRetry(() =>
    prisma.video.findUnique({
      where: { id },
      include: { sources: { select: { kind: true } }, analysis: true },
    }),
  );
  if (!v) return null;
  const a = v.analysis;
  return {
    ...toItem({ ...v, analysis: a }),
    knownHookText: v.knownHookText,
    analysis: a && {
      status: a.status,
      method: a.method,
      model: a.model,
      attempts: a.attempts,
      incompleteReason: a.incompleteReason,
      error: a.error,
      analyzedAt: a.analyzedAt?.toISOString() ?? null,
      airtableWrittenAt: a.airtableWrittenAt?.toISOString() ?? null,
      data: (a.data as Record<string, unknown> | null) ?? null,
    },
  };
}
