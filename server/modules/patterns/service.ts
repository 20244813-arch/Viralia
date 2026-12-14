import type { PatternLibrary, Prisma } from '@prisma/client';
import type {
  LibraryChecks,
  LibraryDetail,
  LibrarySummary,
  PatternLibraryData,
  ReferenceFiltersInput,
  SelectionPreview,
} from '../../../shared/patterns.js';
import { prisma, withDbRetry } from '../../db.js';
import { env, isMock } from '../../env.js';
import { kick, registerJob } from '../../queue/queue.js';
import { createLivePatternGenerator, createMockPatternGenerator, sonnetCostUsd, type PatternGenerator } from './generator.js';
import { PATTERNS_JOB, runPatternJob } from './job.js';
import { estimateTokens, renderPatternsPrompt } from './prompt.js';
import { loadReferenceVideos, MIN_VIDEOS, ReferenceFilters, selectReferenceVideos } from './selection.js';

// Biblioteca de patrones: elegir videos, crear versiones (cada generación es una versión nueva) y consultarlas.

let generator: PatternGenerator | null = null;

/** mock: fixtures/patrones · live: Claude Sonnet (fase 10). */
export function getPatternGenerator(): PatternGenerator {
  generator ??= isMock ? createMockPatternGenerator() : createLivePatternGenerator({ apiKey: env.ANTHROPIC_API_KEY! });
  return generator;
}

registerJob(PATTERNS_JOB, (payload: { libraryId: string }, job) => runPatternJob(payload, job, getPatternGenerator()));

/** Error con mensaje para mostrar al usuario (respuesta 400). */
export class PatternRequestError extends Error {}

/** Salida estimada de una biblioteca (5–10 patrones con evidencia) más el razonamiento del modelo. */
const ESTIMATED_OUTPUT_TOKENS = 12_000;

export async function previewSelection(raw: unknown): Promise<SelectionPreview> {
  const { videos, matched } = await selectReferenceVideos(raw);
  const inputTokens = videos.length ? estimateTokens(renderPatternsPrompt(videos)) : 0;
  return {
    videos: videos.length,
    matched,
    propios: videos.filter((v) => v.source === 'propia').length,
    externos: videos.filter((v) => v.source === 'externa').length,
    estimatedInputTokens: inputTokens,
    estimatedCostUsd:
      isMock || !videos.length
        ? 0
        : sonnetCostUsd({ inputTokens, outputTokens: ESTIMATED_OUTPUT_TOKENS, cacheReadTokens: 0, cacheWriteTokens: 0 }),
    enough: videos.length >= MIN_VIDEOS,
    minVideos: MIN_VIDEOS,
  };
}

/**
 * Crea una versión nueva y la encola. analysisId: el análisis de libro (fase 6); null = biblioteca sin libro.
 * La versión es correlativa dentro del mismo análisis; un candado evita que dos pedidos tomen el mismo número.
 * enqueue=false: no se crea su trabajo en la cola (el análisis de libro la genera dentro del suyo).
 */
export async function createLibrary(opts: { filters: unknown; analysisId?: string | null; enqueue?: boolean }): Promise<LibrarySummary> {
  const filters = ReferenceFilters.parse(opts.filters);
  const { videos } = await selectReferenceVideos(filters);
  if (videos.length < MIN_VIDEOS) {
    throw new PatternRequestError(
      `Con estos filtros hay ${videos.length} videos con análisis listo; se necesitan al menos ${MIN_VIDEOS}.`,
    );
  }
  const g = getPatternGenerator();
  const analysisId = opts.analysisId ?? null;

  const lib = await withDbRetry(() =>
    prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pattern_library:${analysisId ?? 'sin-libro'}`}))`;
      const last = await tx.patternLibrary.aggregate({ where: { analysisId }, _max: { version: true } });
      const created = await tx.patternLibrary.create({
        data: {
          analysisId,
          version: (last._max.version ?? 0) + 1,
          filters: filters as Prisma.InputJsonValue,
          videoIds: videos.map((v) => v.id),
          method: g.method,
          model: g.model,
        },
      });
      // Un intento de JSON inválido ya se reintenta dentro (2 veces); la cola reintenta solo errores temporales
      if (opts.enqueue !== false) {
        await tx.job.create({ data: { type: PATTERNS_JOB, payload: { libraryId: created.id }, maxAttempts: 3 } });
      }
      return created;
    }),
  );
  if (opts.enqueue !== false) kick();
  return toSummary(lib);
}

/** "Regenerar": otra versión con los mismos filtros (se vuelven a elegir los videos: entran los analizados desde entonces). */
export async function regenerateLibrary(id: string): Promise<LibrarySummary> {
  const lib = await withDbRetry(() => prisma.patternLibrary.findUnique({ where: { id } }));
  if (!lib) throw new PatternRequestError('Esa versión no existe.');
  return createLibrary({ filters: lib.filters, analysisId: lib.analysisId });
}

function toSummary(l: PatternLibrary): LibrarySummary {
  const data = l.data as PatternLibraryData | null;
  return {
    id: l.id,
    version: l.version,
    analysisId: l.analysisId,
    status: l.status,
    method: l.method,
    model: l.model,
    mock: l.method === 'mock_fixtures',
    videos: l.videoIds.length,
    patrones: data?.patrones.length ?? null,
    filters: l.filters as unknown as ReferenceFiltersInput,
    error: l.error,
    attempts: l.attempts,
    createdAt: l.createdAt.toISOString(),
    finishedAt: l.finishedAt?.toISOString() ?? null,
  };
}

export async function listLibraries(analysisId: string | null = null): Promise<LibrarySummary[]> {
  const rows = await withDbRetry(() =>
    prisma.patternLibrary.findMany({ where: { analysisId }, orderBy: { version: 'desc' }, take: 100 }),
  );
  return rows.map(toSummary);
}

export async function getLibrary(id: string): Promise<LibraryDetail | null> {
  const l = await withDbRetry(() => prisma.patternLibrary.findUnique({ where: { id } }));
  if (!l) return null;
  return { ...toSummary(l), data: l.data as PatternLibraryData | null, checks: l.checks as LibraryChecks | null };
}

/** El prompt exacto de esa versión (para revisarlo o para generar un fixture a mano con una respuesta real). */
export async function getLibraryPrompt(id: string): Promise<string | null> {
  const l = await withDbRetry(() => prisma.patternLibrary.findUnique({ where: { id }, select: { videoIds: true } }));
  if (!l) return null;
  return renderPatternsPrompt(await loadReferenceVideos(l.videoIds));
}

export { recoverInterruptedLibraries } from './job.js';
