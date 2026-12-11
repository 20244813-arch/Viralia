import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma, withDbRetry } from '../../db.js';
import type { VideoAnalysisData } from '../analysis/schema.js';

// Videos de referencia para la biblioteca de patrones: solo análisis LISTO (los incompletos nunca entran),
// filtrados por fuente, cuenta, etiqueta, plataforma, views, fecha, tropes y tipo de hook.
// La misma selección se usará en "Nuevo análisis" (fase 6).

export const MIN_VIDEOS = 10;
export const MAX_VIDEOS_LIMIT = 400;

const list = z.array(z.string().trim().min(1)).default([]);
const optInt = z.coerce.number().int().min(0).optional();
const optDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'usa el formato AAAA-MM-DD')
  .optional();

export const ReferenceFilters = z.object({
  /** propia, externa o ambas (las dos fuentes) */
  fuentes: z.enum(['propia', 'externa', 'ambas']).default('ambas'),
  cuentas: list,
  etiquetas: list,
  plataforma: z.enum(['todas', 'TIKTOK', 'INSTAGRAM']).default('todas'),
  minViews: optInt,
  maxViews: optInt,
  desde: optDate,
  hasta: optDate,
  /** El video tiene al menos uno de estos tropes (coincidencia parcial, sin mayúsculas) */
  tropes: list,
  tiposHook: list,
  /** Tope de videos enviados al modelo (los de más views) para controlar el costo */
  maxVideos: z.coerce.number().int().min(1).max(MAX_VIDEOS_LIMIT).default(150),
})
  .refine((f) => f.minViews == null || f.maxViews == null || f.minViews <= f.maxViews, {
    message: 'las views mínimas son mayores que las máximas',
  })
  .refine((f) => !f.desde || !f.hasta || f.desde <= f.hasta, { message: 'la fecha "desde" es posterior a "hasta"' });
export type ReferenceFilters = z.infer<typeof ReferenceFilters>;

export interface ReferenceVideo {
  id: string;
  url: string;
  platform: 'TIKTOK' | 'INSTAGRAM';
  account: string;
  /** propia si el video aparece en la fuente propia (aunque también esté en la externa) */
  source: 'propia' | 'externa';
  labels: string[];
  views: number | null;
  likes: number | null;
  saves: number | null;
  comments: number | null;
  usesAltMetric: boolean;
  publishedAt: Date | null;
  analysis: VideoAnalysisData;
}

const norm = (s: string) => s.toLowerCase().replace(/^@/, '').trim();

function where(f: ReferenceFilters): Prisma.VideoWhereInput {
  const and: Prisma.VideoWhereInput[] = [{ analysis: { is: { status: 'LISTO' } } }];
  if (f.fuentes === 'propia') and.push({ sources: { some: { kind: 'PROPIA' } } });
  if (f.fuentes === 'externa') and.push({ sources: { some: { kind: 'EXTERNA' } } });
  if (f.cuentas.length) and.push({ OR: f.cuentas.map((c) => ({ account: { equals: norm(c), mode: 'insensitive' as const } })) });
  if (f.etiquetas.length) and.push({ sources: { some: { label: { in: f.etiquetas } } } });
  if (f.plataforma !== 'todas') and.push({ platform: f.plataforma });
  if (f.minViews != null || f.maxViews != null) and.push({ views: { gte: f.minViews, lte: f.maxViews } });
  if (f.desde || f.hasta) {
    and.push({
      publishedAt: {
        gte: f.desde ? new Date(`${f.desde}T00:00:00Z`) : undefined,
        lte: f.hasta ? new Date(`${f.hasta}T23:59:59Z`) : undefined,
      },
    });
  }
  if (f.tiposHook.length) and.push({ analysis: { is: { hookType: { in: f.tiposHook } } } });
  return { AND: and };
}

/** Los tropes son texto libre del modelo: se filtran en memoria por coincidencia parcial. */
const matchesTropes = (tropes: string[], wanted: string[]) =>
  !wanted.length || tropes.some((t) => wanted.some((w) => t.toLowerCase().includes(w.toLowerCase())));

const INCLUDE = {
  sources: { select: { kind: true, label: true } },
  analysis: { select: { data: true, tropes: true } },
} as const;
type Row = Prisma.VideoGetPayload<{ include: typeof INCLUDE }>;

const toReference = (v: Row): ReferenceVideo => ({
  id: v.id,
  url: v.url,
  platform: v.platform,
  account: v.account,
  source: v.sources.some((s) => s.kind === 'PROPIA') ? 'propia' : 'externa',
  labels: [...new Set(v.sources.map((s) => s.label).filter((l): l is string => !!l))],
  views: v.views,
  likes: v.likes,
  saves: v.saves,
  comments: v.comments,
  usesAltMetric: v.usesAltMetric,
  publishedAt: v.publishedAt,
  analysis: v.analysis!.data as unknown as VideoAnalysisData,
});

export interface Selection {
  videos: ReferenceVideo[];
  /** Cuántos cumplen los filtros antes del tope maxVideos */
  matched: number;
}

export async function selectReferenceVideos(raw: unknown): Promise<Selection> {
  const f = ReferenceFilters.parse(raw);
  const rows = await withDbRetry(() =>
    prisma.video.findMany({
      where: where(f),
      orderBy: [{ views: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
      include: INCLUDE,
    }),
  );
  const matching = rows.filter((v) => matchesTropes(v.analysis?.tropes ?? [], f.tropes));
  return { videos: matching.slice(0, f.maxVideos).map(toReference), matched: matching.length };
}

/** Carga los videos indicados (los de una versión ya creada), en el mismo orden. Solo análisis LISTO. */
export async function loadReferenceVideos(ids: string[]): Promise<ReferenceVideo[]> {
  const rows = await withDbRetry(() =>
    prisma.video.findMany({ where: { id: { in: ids }, analysis: { is: { status: 'LISTO' } } }, include: INCLUDE }),
  );
  const byId = new Map(rows.map((v) => [v.id, toReference(v)]));
  return ids.map((id) => byId.get(id)).filter((v): v is ReferenceVideo => !!v);
}

/** Valores disponibles para los filtros (solo de videos con análisis LISTO). */
export async function filterOptions() {
  const [accounts, labels, analyses] = await withDbRetry(() =>
    Promise.all([
      prisma.video.groupBy({
        by: ['account'],
        where: { analysis: { is: { status: 'LISTO' } } },
        _count: { _all: true },
        orderBy: { account: 'asc' },
      }),
      prisma.videoSource.groupBy({
        by: ['label'],
        where: { label: { not: null }, video: { analysis: { is: { status: 'LISTO' } } } },
        _count: { _all: true },
      }),
      prisma.videoAnalysis.findMany({ where: { status: 'LISTO' }, select: { hookType: true, tropes: true } }),
    ]),
  );
  const count = (values: (string | null)[]) => {
    const m = new Map<string, number>();
    for (const v of values) if (v) m.set(v, (m.get(v) ?? 0) + 1);
    return [...m].map(([value, n]) => ({ value, n })).sort((a, b) => b.n - a.n || a.value.localeCompare(b.value));
  };
  return {
    cuentas: accounts.map((a) => ({ value: a.account, n: a._count._all })),
    etiquetas: labels.map((l) => ({ value: l.label!, n: l._count._all })),
    tiposHook: count(analyses.map((a) => a.hookType)),
    tropes: count(analyses.flatMap((a) => a.tropes)).slice(0, 60),
    listos: analyses.length,
  };
}
