// Interfaz común de analyzeVideo: cada implementación recibe el video y devuelve el texto
// crudo del modelo (que luego se valida con Zod), el modelo usado y el consumo.
// Implementaciones: "mock_fixtures" (modo simulado) y "claude_web_fetch" (modo live).

export interface VideoInput {
  id: string;
  dedupeKey: string;
  url: string;
  platform: 'TIKTOK' | 'INSTAGRAM';
  account: string;
  views: number | null;
  likes: number | null;
  saves: number | null;
  caption: string | null;
}

export interface CallUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
}

export interface AnalyzerResponse {
  /** Texto de la respuesta: debería ser el JSON de prompts/01_video.md */
  text: string;
  model: string;
  usage: CallUsage;
}

export interface VideoAnalyzer {
  /** Se guarda en VideoAnalysis.method */
  method: string;
  model: string;
  mock: boolean;
  /** attempt: cuántas veces se analizó antes este video (el mock rota el fixture con él) */
  call(input: VideoInput, attempt: number): Promise<AnalyzerResponse>;
}

/**
 * Error de una llamada al modelo. Si la llamada llegó a responder (p. ej., se negó o vino vacía),
 * `response` lleva el consumo para registrarlo en el panel de costos aunque el resultado no sirva.
 */
export class AnalysisCallError extends Error {
  constructor(
    message: string,
    public response?: AnalyzerResponse,
  ) {
    super(message);
  }
}
/** Error que vale la pena reintentar más tarde (límite de velocidad, servidor caído, red). */
export class TemporaryAnalysisError extends AnalysisCallError {}
/** Error que no se arregla reintentando (credenciales, solicitud rechazada). */
export class PermanentAnalysisError extends AnalysisCallError {}

/** Llama al modelo; si falla con una respuesta ya cobrada, la registra (ok=false) antes de relanzar el error. */
export async function callAndRecord(
  call: () => Promise<AnalyzerResponse>,
  onCall?: (res: AnalyzerResponse, ok: boolean) => Promise<void> | void,
): Promise<AnalyzerResponse> {
  try {
    return await call();
  } catch (err) {
    if (err instanceof AnalysisCallError && err.response) await onCall?.(err.response, false);
    throw err;
  }
}

export const ZERO_USAGE: CallUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 };
