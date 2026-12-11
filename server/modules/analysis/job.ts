import type { Prisma } from '@prisma/client';
import { prisma, withDbRetry } from '../../db.js';
import { PermanentJobError } from '../../queue/queue.js';
import type { AirtableClient } from '../airtable/client.js';
import type { AirtableMapping } from '../airtable/mapping.js';
import { ownTableName } from '../airtable/verify.js';
import { PermanentAnalysisError, type VideoAnalyzer } from './analyzer.js';
import { writeAnalysisToAirtable, type AnalysisTarget } from './airtableWrite.js';
import { analyzeVideo } from './analyzeVideo.js';

// Trabajo "analyze_video" de la cola: analiza un video y guarda el resultado en VideoAnalysis.
// Estados del análisis: PENDIENTE → PROCESANDO → LISTO | INCOMPLETO | ERROR.

export const ANALYZE_JOB = 'analyze_video';

export interface AnalysisDeps {
  analyzer: VideoAnalyzer;
  /** Para escribir el análisis en Airtable (solo si hay campos configurados). null = no escribir. */
  airtable: { client: AirtableClient; mapping: AirtableMapping; ownTable?: string } | null;
}

export type AnalysisJobResult =
  | { skipped: string }
  | { status: 'LISTO' | 'INCOMPLETO' | 'ERROR'; calls: number; airtableRows: number };

const STALE_MINUTES = 15;

/**
 * Toma el análisis de forma atómica: solo un trabajo puede pasarlo de PENDIENTE a PROCESANDO.
 * Así un video LISTO nunca se vuelve a analizar y dos trabajos del mismo video no se pisan.
 */
async function claim(videoId: string, method: string): Promise<number | null> {
  const rows = await withDbRetry(() =>
    prisma.$queryRaw<{ attempts: number }[]>`
      UPDATE "VideoAnalysis"
         SET status = 'PROCESANDO'::"AnalysisStatus",
             attempts = attempts + 1,
             method = ${method},
             "updatedAt" = (now() AT TIME ZONE 'UTC')
       WHERE "videoId" = ${videoId}
         AND (status = 'PENDIENTE'::"AnalysisStatus"
              OR (status = 'PROCESANDO'::"AnalysisStatus"
                  AND "updatedAt" < (now() AT TIME ZONE 'UTC') - make_interval(mins => ${STALE_MINUTES}::int)))
      RETURNING attempts`,
  );
  return rows[0]?.attempts ?? null;
}

async function recordCall(
  videoId: string,
  analyzer: VideoAnalyzer,
  model: string,
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: number },
  ok: boolean,
) {
  await withDbRetry(() =>
    prisma.apiCall.create({
      data: {
        provider: 'anthropic',
        model,
        purpose: 'video',
        mock: analyzer.mock,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        cacheReadTokens: usage.cacheReadTokens,
        cacheWriteTokens: usage.cacheWriteTokens,
        costUsd: usage.costUsd,
        ok,
        videoId,
      },
    }),
  );
}

const errMsg = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function runAnalysisJob(
  payload: { videoId: string },
  job: { attempts: number; maxAttempts: number },
  deps: AnalysisDeps,
): Promise<AnalysisJobResult> {
  const { videoId } = payload;
  const { analyzer } = deps;

  const attempts = await claim(videoId, analyzer.method);
  if (attempts == null) {
    const current = await withDbRetry(() =>
      prisma.videoAnalysis.findUnique({ where: { videoId }, select: { status: true } }),
    );
    return { skipped: current ? `el análisis ya está ${current.status.toLowerCase()}` : 'el video no tiene análisis pendiente' };
  }

  const video = await withDbRetry(() =>
    prisma.video.findUnique({
      where: { id: videoId },
      include: { sources: { select: { kind: true, airtableTable: true, airtableRecordId: true } } },
    }),
  );
  if (!video) throw new PermanentJobError('El video ya no existe');

  const save = (data: Prisma.VideoAnalysisUpdateInput) =>
    withDbRetry(() => prisma.videoAnalysis.update({ where: { videoId }, data }));

  let outcome;
  try {
    outcome = await analyzeVideo(video, analyzer, {
      attempt: attempts - 1,
      onCall: (res, ok) => recordCall(videoId, analyzer, res.model, res.usage, ok),
    });
  } catch (err) {
    const permanent = err instanceof PermanentAnalysisError;
    const finalAttempt = job.attempts >= job.maxAttempts;
    if (!permanent && !finalAttempt) {
      // Temporal: vuelve a PENDIENTE y la cola reintenta con espera creciente
      await save({ status: 'PENDIENTE', error: `Reintento programado (intento ${job.attempts}/${job.maxAttempts}): ${errMsg(err)}` });
      throw err;
    }
    await save({ status: 'ERROR', error: errMsg(err), analyzedAt: new Date() });
    throw new PermanentJobError(errMsg(err));
  }

  await save({
    status: outcome.status,
    model: outcome.model,
    data: (outcome.data ?? undefined) as Prisma.InputJsonValue | undefined,
    hookType: outcome.data?.tipo_hook ?? null,
    tropes: outcome.data?.tropes ?? [],
    emotion: outcome.data?.emocion_disparada ?? null,
    incompleteReason: outcome.incompleteReason,
    error: outcome.error,
    analyzedAt: new Date(),
  });
  if (outcome.status === 'ERROR') throw new PermanentJobError(outcome.error ?? 'Error en el análisis');

  // Airtable: solo si la fuente del video tiene campos de escritura del análisis configurados (hoy no)
  let airtableRows = 0;
  if (deps.airtable && outcome.data) {
    const { client, mapping, ownTable } = deps.airtable;
    const ownName = ownTableName(mapping, { ownTable });
    const targets: AnalysisTarget[] = video.sources.map((s) => ({
      table: s.airtableTable,
      recordId: s.airtableRecordId,
      source: s.kind === 'PROPIA' && s.airtableTable === ownName ? mapping.propia : mapping.externa,
    }));
    try {
      airtableRows = await writeAnalysisToAirtable(client, targets, outcome.status, outcome.data);
      if (airtableRows) await save({ airtableWrittenAt: new Date() });
    } catch (err) {
      console.warn(`[análisis] no se pudo escribir en Airtable el video ${videoId}: ${errMsg(err)}`);
    }
  }

  return { status: outcome.status, calls: outcome.calls, airtableRows };
}

/** Al arrancar (un solo proceso): lo que quedó "procesando" por un reinicio vuelve a pendiente. */
export async function recoverInterruptedAnalyses(): Promise<number> {
  const { count } = await withDbRetry(() =>
    prisma.videoAnalysis.updateMany({ where: { status: 'PROCESANDO' }, data: { status: 'PENDIENTE' } }),
  );
  if (count) console.log(`[análisis] ${count} análisis interrumpidos vuelven a pendiente`);
  return count;
}
