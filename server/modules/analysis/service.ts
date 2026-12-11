import { env, isMock } from '../../env.js';
import { registerJob } from '../../queue/queue.js';
import { loadMapping } from '../airtable/mapping.js';
import { getAirtableClient } from '../airtable/status.js';
import type { VideoAnalyzer } from './analyzer.js';
import { enqueueAnalyses } from './enqueue.js';
import { ANALYZE_JOB, runAnalysisJob, type AnalysisDeps } from './job.js';
import { createLiveAnalyzer } from './liveAnalyzer.js';
import { createMockAnalyzer } from './mockAnalyzer.js';

// Punto de entrada del análisis de videos: elige la implementación según AI_MODE y registra el trabajo en la cola.

let analyzer: VideoAnalyzer | null = null;

/** mock: fixtures/video · live: Claude Haiku con web fetch (fase 10). */
export function getAnalyzer(): VideoAnalyzer {
  analyzer ??= isMock ? createMockAnalyzer() : createLiveAnalyzer({ apiKey: env.ANTHROPIC_API_KEY! });
  return analyzer;
}

function deps(): AnalysisDeps {
  const client = getAirtableClient();
  let airtable: AnalysisDeps['airtable'] = null;
  if (client) {
    try {
      airtable = { client, mapping: loadMapping(), ownTable: env.AIRTABLE_OWN_TABLE };
    } catch {
      airtable = null; // mapeo inválido: lo reporta "Verificar Airtable"; el análisis sigue sin escribir
    }
  }
  return { analyzer: getAnalyzer(), airtable };
}

registerJob(ANALYZE_JOB, (payload: { videoId: string }, job) => runAnalysisJob(payload, job, deps()));

/** "Analizar pendientes" y la sincronización: encola los videos aún sin analizar. */
export function enqueuePendingAnalyses(videoIds?: string[]) {
  const a = getAnalyzer();
  return enqueueAnalyses({ method: a.method, mock: a.mock, videoIds });
}

/** "Reintentar": vuelve a encolar los INCOMPLETO y ERROR (todos, o los indicados). */
export function retryAnalyses(videoIds?: string[]) {
  const a = getAnalyzer();
  return enqueueAnalyses({ method: a.method, mock: a.mock, videoIds, retry: true });
}
