import { callAndRecord, type AnalyzerResponse, type VideoAnalyzer, type VideoInput } from './analyzer.js';
import { incompleteReason, InvalidAnalysisJson, parseAnalysis, type VideoAnalysisData } from './schema.js';

// analyzeVideo(video): llama a la implementación activa, valida el JSON con Zod y decide el estado.
// - JSON válido con hook en pantalla           → LISTO
// - hook null, vacío o igual a la descripción  → INCOMPLETO (se guarda, pero no va a la biblioteca de patrones)
// - JSON inválido: se reintenta hasta 2 veces  → si sigue mal, ERROR con el mensaje
// Los errores temporales (límite de velocidad, red) se lanzan para que la cola reintente con espera.

export const MAX_JSON_RETRIES = 2;

export interface AnalysisOutcome {
  status: 'LISTO' | 'INCOMPLETO' | 'ERROR';
  data: VideoAnalysisData | null;
  incompleteReason: string | null;
  error: string | null;
  model: string;
  /** Llamadas hechas al modelo (1 + reintentos por JSON inválido) */
  calls: number;
}

export async function analyzeVideo(
  video: VideoInput,
  analyzer: VideoAnalyzer,
  opts: {
    /** Veces que ya se analizó este video (el mock rota el fixture) */
    attempt?: number;
    maxJsonRetries?: number;
    /** Se llama después de cada respuesta del modelo (para registrar el costo) */
    onCall?: (res: AnalyzerResponse, ok: boolean) => Promise<void> | void;
  } = {},
): Promise<AnalysisOutcome> {
  const maxRetries = opts.maxJsonRetries ?? MAX_JSON_RETRIES;
  let lastError = '';
  let model = analyzer.model;

  for (let i = 0; i <= maxRetries; i++) {
    const res = await callAndRecord(() => analyzer.call(video, (opts.attempt ?? 0) + i), opts.onCall);
    model = res.model;
    let data: VideoAnalysisData;
    try {
      data = parseAnalysis(res.text);
    } catch (err) {
      if (!(err instanceof InvalidAnalysisJson)) throw err;
      lastError = err.message;
      await opts.onCall?.(res, false);
      continue;
    }
    await opts.onCall?.(res, true);
    const reason = incompleteReason(data, video.caption);
    return {
      status: reason ? 'INCOMPLETO' : 'LISTO',
      data,
      incompleteReason: reason,
      error: null,
      model,
      calls: i + 1,
    };
  }

  return {
    status: 'ERROR',
    data: null,
    incompleteReason: null,
    error: `JSON inválido en ${maxRetries + 1} intentos. Último error: ${lastError}`,
    model,
    calls: maxRetries + 1,
  };
}
