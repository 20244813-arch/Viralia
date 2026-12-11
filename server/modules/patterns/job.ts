import type { Prisma } from '@prisma/client';
import { prisma, withDbRetry } from '../../db.js';
import { PermanentJobError } from '../../queue/queue.js';
import { PermanentAnalysisError, type AnalyzerResponse } from '../analysis/analyzer.js';
import { buildPatternLibrary } from './buildLibrary.js';
import type { PatternGenerator } from './generator.js';
import { loadReferenceVideos, MIN_VIDEOS } from './selection.js';

// Trabajo "build_pattern_library": genera UNA versión de la biblioteca. Estados: PENDIENTE → PROCESANDO → LISTO | ERROR.

export const PATTERNS_JOB = 'build_pattern_library';

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Solo un trabajo puede pasar la versión de PENDIENTE a PROCESANDO (una versión LISTO no se regenera:
 * "Regenerar" crea otra versión). Lo que quedó PROCESANDO por un reinicio lo devuelve a PENDIENTE
 * recoverInterruptedLibraries() al arrancar.
 */
async function claim(libraryId: string): Promise<boolean> {
  const { count } = await withDbRetry(() =>
    prisma.patternLibrary.updateMany({
      where: { id: libraryId, status: 'PENDIENTE' },
      data: { status: 'PROCESANDO', attempts: { increment: 1 } },
    }),
  );
  return count > 0;
}

export async function runPatternJob(
  payload: { libraryId: string },
  job: { attempts: number; maxAttempts: number },
  generator: PatternGenerator,
) {
  const { libraryId } = payload;
  if (!(await claim(libraryId))) return { skipped: 'la versión ya no está pendiente' };

  const save = (data: Prisma.PatternLibraryUpdateInput) =>
    withDbRetry(() => prisma.patternLibrary.update({ where: { id: libraryId }, data }));

  // Todo lo que pasa después de tomar la versión va dentro del try: si algo falla (también la base),
  // la versión vuelve a PENDIENTE o queda en ERROR, nunca "procesando" para siempre.
  let outcome;
  try {
    const lib = await withDbRetry(() => prisma.patternLibrary.findUniqueOrThrow({ where: { id: libraryId } }));
    const videos = await loadReferenceVideos(lib.videoIds);
    if (videos.length < MIN_VIDEOS) {
      throw new PermanentAnalysisError(
        `Solo ${videos.length} de los videos elegidos siguen con análisis listo; se necesitan al menos ${MIN_VIDEOS}.`,
      );
    }

    const recordCall = (res: AnalyzerResponse, ok: boolean) =>
      withDbRetry(() =>
        prisma.apiCall.create({
          data: {
            provider: 'anthropic',
            model: res.model,
            purpose: 'patrones',
            mock: generator.mock,
            inputTokens: res.usage.inputTokens,
            outputTokens: res.usage.outputTokens,
            cacheReadTokens: res.usage.cacheReadTokens,
            cacheWriteTokens: res.usage.cacheWriteTokens,
            costUsd: res.usage.costUsd,
            ok,
            bookAnalysisId: lib.analysisId,
            patternLibraryId: libraryId,
          },
        }),
      ).then(() => undefined);

    outcome = await buildPatternLibrary(videos, generator, { onCall: recordCall });
  } catch (err) {
    const permanent = err instanceof PermanentAnalysisError;
    if (!permanent && job.attempts < job.maxAttempts) {
      await save({ status: 'PENDIENTE', error: `Reintento programado (intento ${job.attempts}/${job.maxAttempts}): ${errMsg(err)}` });
      throw err;
    }
    await save({ status: 'ERROR', error: errMsg(err), finishedAt: new Date() });
    throw new PermanentJobError(errMsg(err));
  }

  await save({
    status: outcome.status,
    model: outcome.model,
    data: (outcome.data ?? undefined) as Prisma.InputJsonValue | undefined,
    checks: (outcome.checks ?? undefined) as Prisma.InputJsonValue | undefined,
    error: outcome.error,
    finishedAt: new Date(),
  });
  if (outcome.status === 'ERROR') throw new PermanentJobError(outcome.error ?? 'Error al generar la biblioteca');
  return { status: outcome.status, calls: outcome.calls, patrones: outcome.checks?.patrones ?? 0 };
}

/** Al arrancar: las versiones que quedaron "procesando" por un reinicio vuelven a pendiente. */
export async function recoverInterruptedLibraries(): Promise<number> {
  const { count } = await withDbRetry(() =>
    prisma.patternLibrary.updateMany({ where: { status: 'PROCESANDO' }, data: { status: 'PENDIENTE' } }),
  );
  if (count) console.log(`[patrones] ${count} bibliotecas interrumpidas vuelven a pendiente`);
  return count;
}
