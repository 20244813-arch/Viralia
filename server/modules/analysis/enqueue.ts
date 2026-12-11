import { Prisma } from '@prisma/client';
import { prisma, withDbRetry } from '../../db.js';
import { kick } from '../../queue/queue.js';
import { ANALYZE_JOB } from './job.js';

// Encola análisis sin duplicar: el paso a PENDIENTE en VideoAnalysis es atómico (INSERT ... ON CONFLICT
// o UPDATE ... WHERE status IN (...)), y solo se crea un trabajo por cada video que de verdad cambió de estado.

export const ANALYZE_MAX_ATTEMPTS = 4;

const NOW_UTC = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

export interface EnqueueResult {
  enqueued: number;
  videoIds: string[];
}

const idFilter = (column: Prisma.Sql, ids?: string[]) =>
  ids ? Prisma.sql`AND ${column} = ANY(${ids}::text[])` : Prisma.empty;

/**
 * Videos sin análisis (o, con retry, los INCOMPLETO / ERROR) pasan a PENDIENTE y se encolan.
 * - Nunca toca un análisis LISTO del mismo modo: cada video se analiza una sola vez.
 * - En modo live, los análisis hechos con fixtures (mock) sí se rehacen con Claude.
 */
export async function enqueueAnalyses(opts: {
  method: string;
  mock: boolean;
  /** Limitar a estos videos */
  videoIds?: string[];
  /** Reintentar los INCOMPLETO y ERROR (botón "Reintentar") en vez de encolar los nuevos */
  retry?: boolean;
}): Promise<EnqueueResult> {
  const ids = new Set<string>();
  const add = (rows: { videoId: string }[]) => rows.forEach((r) => ids.add(r.videoId));

  if (opts.retry) {
    add(
      await withDbRetry(() =>
        prisma.$queryRaw<{ videoId: string }[]>`
          UPDATE "VideoAnalysis"
             SET status = 'PENDIENTE'::"AnalysisStatus", error = NULL, "incompleteReason" = NULL, "updatedAt" = ${NOW_UTC}
           WHERE status IN ('INCOMPLETO'::"AnalysisStatus", 'ERROR'::"AnalysisStatus")
             ${idFilter(Prisma.sql`"videoId"`, opts.videoIds)}
          RETURNING "videoId"`,
      ),
    );
  } else {
    // 1) Videos que nunca se analizaron
    add(
      await withDbRetry(() =>
        prisma.$queryRaw<{ videoId: string }[]>`
          INSERT INTO "VideoAnalysis" (id, "videoId", status, method, tropes, attempts, "updatedAt")
          SELECT gen_random_uuid()::text, v.id, 'PENDIENTE'::"AnalysisStatus", ${opts.method}, '{}'::text[], 0, ${NOW_UTC}
            FROM "Video" v
           WHERE NOT EXISTS (SELECT 1 FROM "VideoAnalysis" a WHERE a."videoId" = v.id)
             ${idFilter(Prisma.sql`v.id`, opts.videoIds)}
          ON CONFLICT ("videoId") DO NOTHING
          RETURNING "videoId"`,
      ),
    );
    // 2) Modo live: lo analizado con fixtures no cuenta como analizado
    if (!opts.mock) {
      add(
        await withDbRetry(() =>
          prisma.$queryRaw<{ videoId: string }[]>`
            UPDATE "VideoAnalysis"
               SET status = 'PENDIENTE'::"AnalysisStatus", error = NULL, "incompleteReason" = NULL, "updatedAt" = ${NOW_UTC}
             WHERE method = 'mock_fixtures'
               AND status IN ('LISTO'::"AnalysisStatus", 'INCOMPLETO'::"AnalysisStatus", 'ERROR'::"AnalysisStatus")
               ${idFilter(Prisma.sql`"videoId"`, opts.videoIds)}
            RETURNING "videoId"`,
        ),
      );
    }
    // 3) Pendientes sin trabajo activo (p. ej., un trabajo que se borró)
    add(
      await withDbRetry(() =>
        prisma.$queryRaw<{ videoId: string }[]>`
          SELECT a."videoId"
            FROM "VideoAnalysis" a
           WHERE a.status = 'PENDIENTE'::"AnalysisStatus"
             ${idFilter(Prisma.sql`a."videoId"`, opts.videoIds)}
             AND NOT EXISTS (
               SELECT 1 FROM "Job" j
                WHERE j.type = ${ANALYZE_JOB}
                  AND j.status IN ('PENDIENTE'::"JobStatus", 'PROCESANDO'::"JobStatus")
                  AND j.payload->>'videoId' = a."videoId")`,
      ),
    );
  }

  const videoIds = [...ids];
  if (videoIds.length) {
    await withDbRetry(() =>
      prisma.job.createMany({
        data: videoIds.map((videoId) => ({
          type: ANALYZE_JOB,
          payload: { videoId },
          maxAttempts: ANALYZE_MAX_ATTEMPTS,
        })),
      }),
    );
    kick();
  }
  return { enqueued: videoIds.length, videoIds };
}
