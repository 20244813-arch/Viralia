import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import {
  PermanentAnalysisError,
  TemporaryAnalysisError,
  ZERO_USAGE,
  type AnalyzerResponse,
  type CallUsage,
} from '../analysis/analyzer.js';
import { classify, costUsd as haikuCostUsd } from '../analysis/liveAnalyzer.js';
import { sonnetCostUsd } from '../patterns/generator.js';
import { normalizeText } from './textMatch.js';

// Las dos pasadas del análisis de libro:
//  - pasada 1: Claude Haiku busca pasajes candidatos en cada bloque de capítulos (prompts/03_pasajes.md)
//  - pasada 2: Claude Sonnet elige los mejores y escribe hook + cuerpo (prompts/04_hooks.md)
// "mock_fixtures" (modo simulado, fixtures/hooks) y "claude" (modo live, fase 10: implementado, NO ejecutado).

export const PASSAGES_MODEL = 'claude-haiku-5-5';
export const HOOKS_MODEL = 'claude-sonnet-5-5';

export type BookCall =
  | { kind: 'pasada1'; prompt: string; chunkBody: string; range: string }
  | { kind: 'pasada2'; prompt: string };

export interface BookGenerator {
  method: string;
  mock: boolean;
  modelFor(kind: BookCall['kind']): string;
  /** attempt: 0 en el primer intento (el mock rota los fixtures con él) */
  call(req: BookCall, attempt: number): Promise<AnalyzerResponse>;
}

// ---------- Modo simulado ----------

export const FIXTURES_DIR = path.resolve(process.cwd(), 'fixtures/hooks');

export function loadHooksFixtures(dir = FIXTURES_DIR): string[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  if (!files.length) throw new Error(`No hay fixtures en ${dir}`);
  return files.map((f) => readFileSync(path.join(dir, f), 'utf8'));
}

type FixturePassage = {
  rank?: number;
  capitulo?: string;
  paginas?: string;
  pasaje_completo?: string;
  frase_para_pantalla?: string;
  resumen_escena?: string;
  tropes?: string[];
  es_spoiler_final?: boolean;
};

/**
 * Pasada 1 simulada: los pasajes del fixture que están en este bloque, como candidatos.
 * Si el bloque no tiene ninguno (otro libro), propone el primer trozo real del bloque para que el flujo siga.
 */
export function mockCandidates(fixture: string, chunkBody: string, range: string): string {
  let passages: FixturePassage[] = [];
  try {
    passages = (JSON.parse(fixture) as { pasajes?: FixturePassage[] }).pasajes ?? [];
  } catch {
    // fixture inválido: se sigue con el trozo del bloque
  }
  const body = normalizeText(chunkBody);
  const inChunk = passages.filter((p) => {
    const firstParagraph = (p.pasaje_completo ?? '').split('\n').find((l) => l.trim()) ?? '';
    return firstParagraph && body.includes(normalizeText(firstParagraph));
  });
  const candidatos = inChunk.map((p) => {
    const [desde, hasta] = String(p.paginas ?? '').split(/[–-]/).map((s) => s.trim());
    return {
      capitulo: p.capitulo ?? range,
      pagina_inicio: desde ?? '',
      pagina_fin: hasta ?? desde ?? '',
      pasaje_completo: p.pasaje_completo,
      frase_clave: p.frase_para_pantalla ?? '',
      resumen_escena: p.resumen_escena ?? '',
      tropes: p.tropes ?? [],
      es_spoiler_final: p.es_spoiler_final ?? false,
      potencial_preliminar: Math.max(1, 11 - (p.rank ?? 10)),
    };
  });
  if (!candidatos.length) {
    const text = chunkBody.replace(/\[p\.\s*\d+\]\s?/g, '');
    const paragraphs = text.split('\n').filter((l) => l.trim().split(/\s+/).length >= 8);
    const piece = paragraphs.slice(0, 4).join('\n');
    if (piece) {
      candidatos.push({
        capitulo: range,
        pagina_inicio: chunkBody.match(/\[p\.\s*(\d+)\]/)?.[1] ?? '',
        pagina_fin: '',
        pasaje_completo: piece,
        frase_clave: paragraphs[0],
        resumen_escena: 'SIMULADO: primer trozo del bloque (el fixture es de otro libro).',
        tropes: [],
        es_spoiler_final: false,
        potencial_preliminar: 3,
      });
    }
  }
  return JSON.stringify({ candidatos });
}

export function createMockBookGenerator(opts: { fixtures?: string[]; delayMs?: number } = {}): BookGenerator {
  let fixtures = opts.fixtures;
  const delayMs = opts.delayMs ?? 600;
  return {
    method: 'mock_fixtures',
    mock: true,
    modelFor: (kind) => (kind === 'pasada1' ? PASSAGES_MODEL : HOOKS_MODEL),
    async call(req, attempt) {
      fixtures ??= loadHooksFixtures();
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const fixture = fixtures[attempt % fixtures.length];
      const text = req.kind === 'pasada1' ? mockCandidates(fixture, req.chunkBody, req.range) : fixture;
      return { text, model: req.kind === 'pasada1' ? PASSAGES_MODEL : HOOKS_MODEL, usage: ZERO_USAGE };
    },
  };
}

// ---------- Modo live (fase 10): implementado, NO ejecutado ----------

type Usage = Omit<CallUsage, 'costUsd'>;
const usageOf = (u: Anthropic.Usage | Anthropic.Beta.BetaUsage): Usage => ({
  inputTokens: u.input_tokens,
  outputTokens: u.output_tokens,
  cacheReadTokens: u.cache_read_input_tokens ?? 0,
  cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
});

function finish(
  kind: BookCall['kind'],
  message: { content: { type: string }[]; stop_reason: string | null; model: string },
  usage: Usage,
  cost: (u: Usage) => number,
): AnalyzerResponse {
  const text = message.content
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
  // Aunque la respuesta no sirva, ya se cobró: va en el error para registrarla en el panel de costos
  const response: AnalyzerResponse = { text, model: message.model, usage: { ...usage, costUsd: cost(usage) } };
  const what = kind === 'pasada1' ? 'buscar pasajes' : 'escribir los hooks';
  if (message.stop_reason === 'refusal') throw new PermanentAnalysisError(`Claude se negó a ${what}.`, response);
  if (message.stop_reason === 'max_tokens') console.warn(`[libro] ${kind}: la respuesta llegó al máximo de tokens`);
  if (!text.trim()) throw new TemporaryAnalysisError('Claude devolvió una respuesta vacía.', response);
  return response;
}

export function createLiveBookGenerator(opts: { apiKey: string }): BookGenerator {
  const client = new Anthropic({ apiKey: opts.apiKey, maxRetries: 2, timeout: 15 * 60 * 1000 });
  return {
    method: 'claude',
    mock: false,
    modelFor: (kind) => (kind === 'pasada1' ? PASSAGES_MODEL : HOOKS_MODEL),
    async call(req) {
      try {
        if (req.kind === 'pasada1') {
          // Haiku 5.5: sin respaldo automático del lado del servidor; una negativa queda como error del bloque
          const message = await client.messages
            .stream({ model: PASSAGES_MODEL, max_tokens: 32_000, messages: [{ role: 'user', content: req.prompt }] })
            .finalMessage();
          return finish(req.kind, message, usageOf(message.usage), haikuCostUsd);
        }
        // Streaming: la respuesta es larga (hasta 15 pasajes con su texto completo).
        // fallbacks "default": si Sonnet 5.5 rechaza por política, el servidor reintenta con el modelo de respaldo.
        const message = await client.beta.messages
          .stream({
            model: HOOKS_MODEL,
            max_tokens: 64_000,
            output_config: { effort: 'high' },
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
            messages: [{ role: 'user', content: req.prompt }],
          })
          .finalMessage();
        return finish(req.kind, message, usageOf(message.usage), sonnetCostUsd);
      } catch (err) {
        if (err instanceof PermanentAnalysisError || err instanceof TemporaryAnalysisError) throw err;
        throw classify(err);
      }
    },
  };
}
