import { callAndRecord, type AnalyzerResponse } from '../analysis/analyzer.js';
import type { PatternGenerator } from './generator.js';
import { renderPatternsPrompt } from './prompt.js';
import { InvalidPatternsJson, parsePatterns, type PatternLibraryData } from './schema.js';
import type { ReferenceVideo } from './selection.js';
import { verifyLibrary, type LibraryChecks } from './validate.js';

// Genera la biblioteca de patrones con los videos seleccionados.
// Una respuesta inválida (JSON mal formado, formato distinto o menos de 5 patrones con evidencia real)
// se reintenta hasta maxJsonRetries veces; si sigue fallando, el resultado es ERROR con el último motivo.
// Los errores temporales (red, límite de uso) se propagan: los reintenta la cola con espera creciente.

export interface BuildOutcome {
  status: 'LISTO' | 'ERROR';
  data: PatternLibraryData | null;
  checks: LibraryChecks | null;
  error: string | null;
  model: string;
  calls: number;
}

export async function buildPatternLibrary(
  videos: ReferenceVideo[],
  generator: PatternGenerator,
  opts: { maxJsonRetries?: number; onCall?: (res: AnalyzerResponse, ok: boolean) => Promise<void> | void; template?: string } = {},
): Promise<BuildOutcome> {
  const maxJsonRetries = opts.maxJsonRetries ?? 2;
  const prompt = renderPatternsPrompt(videos, opts.template);
  let lastError = '';
  let model = generator.model;

  for (let attempt = 0; attempt <= maxJsonRetries; attempt++) {
    const res = await callAndRecord(() => generator.call(prompt, videos, attempt), opts.onCall);
    model = res.model;
    try {
      const { data, checks } = verifyLibrary(parsePatterns(res.text), videos);
      await opts.onCall?.(res, true);
      return { status: 'LISTO', data, checks, error: null, model, calls: attempt + 1 };
    } catch (err) {
      if (!(err instanceof InvalidPatternsJson)) throw err;
      await opts.onCall?.(res, false);
      lastError = err.message;
    }
  }
  return {
    status: 'ERROR',
    data: null,
    checks: null,
    error: `Respuesta inválida en ${maxJsonRetries + 1} intentos. Último error: ${lastError}`,
    model,
    calls: maxJsonRetries + 1,
  };
}
