import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import {
  PermanentAnalysisError,
  TemporaryAnalysisError,
  ZERO_USAGE,
  type AnalyzerResponse,
} from '../analysis/analyzer.js';
import { classify } from '../analysis/liveAnalyzer.js';
import { platformLabel } from './prompt.js';
import type { ReferenceVideo } from './selection.js';

// Interfaz común para generar la biblioteca de patrones:
// "mock_fixtures" (modo simulado, fixtures/patrones) y "claude" (Claude Sonnet, modo live, fase 10).

export const PATTERNS_MODEL = 'claude-sonnet-5-5';

export interface PatternGenerator {
  method: string;
  model: string;
  mock: boolean;
  /** prompt: prompts/02_patrones.md ya rellenado · attempt: 0 en el primer intento */
  call(prompt: string, videos: ReferenceVideo[], attempt: number): Promise<AnalyzerResponse>;
}

// ---------- Modo simulado ----------

export const FIXTURES_DIR = path.resolve(process.cwd(), 'fixtures/patrones');

export function loadPatternFixtures(dir = FIXTURES_DIR): string[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  if (!files.length) throw new Error(`No hay fixtures en ${dir}`);
  return files.map((f) => readFileSync(path.join(dir, f), 'utf8'));
}

type FixtureEvidence = { video_id?: unknown; url?: unknown; [k: string]: unknown };
type FixturePattern = { tipo_hook?: unknown; evidencia?: FixtureEvidence[]; [k: string]: unknown };

/**
 * Un fixture no puede conocer los videos de cada selección. Su evidencia se "ancla" a videos reales enviados:
 * si cita un video_id o una URL que está en la selección, se respeta (sirve para fixtures hechos a mano con
 * respuestas reales); si no, cada hueco se llena con un video enviado del mismo tipo de hook (los de más views
 * primero, sin repetir dentro del patrón y rotando entre patrones). El texto del fixture no se toca.
 */
export function anchorFixture(fixture: string, videos: ReferenceVideo[]): string {
  const json = JSON.parse(fixture) as { patrones?: FixturePattern[] };
  const byId = new Map(videos.map((v) => [v.id, v]));
  const byUrl = new Map(videos.map((v) => [v.url, v]));
  const used = new Map<string, number>(); // veces citado, para repartir

  const pick = (tipo: string, exclude: Set<string>) => {
    const sameType = videos.filter((v) => v.analysis.tipo_hook.toLowerCase() === tipo.toLowerCase());
    const pool = (sameType.length ? sameType : videos).filter((v) => !exclude.has(v.id));
    // El menos citado; a igualdad, el de más views (la selección ya viene ordenada por views)
    return pool.sort((a, b) => (used.get(a.id) ?? 0) - (used.get(b.id) ?? 0))[0];
  };

  for (const p of json.patrones ?? []) {
    const inPattern = new Set<string>();
    p.evidencia = (p.evidencia ?? []).flatMap((e) => {
      const real = byId.get(String(e.video_id ?? '')) ?? byUrl.get(String(e.url ?? ''));
      const v = real && !inPattern.has(real.id) ? real : pick(String(p.tipo_hook ?? ''), inPattern);
      if (!v) return [];
      inPattern.add(v.id);
      used.set(v.id, (used.get(v.id) ?? 0) + 1);
      return [
        {
          video_id: v.id,
          cuenta: `@${v.account}`,
          fuente: v.source,
          plataforma: platformLabel(v.platform),
          views: v.views,
          url: v.url,
          hook: v.analysis.hook_texto_pantalla,
        },
      ];
    });
  }
  return JSON.stringify(json);
}

export function createMockPatternGenerator(opts: { fixtures?: string[]; delayMs?: number } = {}): PatternGenerator {
  let fixtures = opts.fixtures;
  const delayMs = opts.delayMs ?? 1500;
  return {
    method: 'mock_fixtures',
    model: PATTERNS_MODEL,
    mock: true,
    async call(_prompt, videos, attempt) {
      fixtures ??= loadPatternFixtures();
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const fixture = fixtures[attempt % fixtures.length];
      let text: string;
      try {
        text = anchorFixture(fixture, videos);
      } catch {
        text = fixture; // fixture que no es JSON: se devuelve tal cual y lo rechaza la validación
      }
      return { text, model: PATTERNS_MODEL, usage: ZERO_USAGE };
    },
  };
}

// ---------- Modo live (fase 10): implementado, NO ejecutado ----------

/** Claude Sonnet 5.5, por millón de tokens. Lectura de caché $0.10; escritura de caché 1.25×. */
const PRICE = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };

export function sonnetCostUsd(u: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }) {
  const usd =
    (u.inputTokens * PRICE.input + u.outputTokens * PRICE.output + u.cacheReadTokens * PRICE.cacheRead + u.cacheWriteTokens * PRICE.cacheWrite) /
    1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}

export function createLivePatternGenerator(opts: { apiKey: string; model?: string }): PatternGenerator {
  const model = opts.model ?? PATTERNS_MODEL;
  const client = new Anthropic({ apiKey: opts.apiKey, maxRetries: 2, timeout: 10 * 60 * 1000 });
  return {
    method: 'claude',
    model,
    mock: false,
    async call(prompt) {
      let message: Anthropic.Beta.BetaMessage;
      try {
        // Streaming: la respuesta puede ser larga (5–10 patrones con evidencia) y así no se corta por tiempo.
        // fallbacks "default": si Sonnet 5.5 rechaza por política, el servidor reintenta con el modelo de respaldo.
        message = await client.beta.messages
          .stream({
            model,
            max_tokens: 32_000,
            output_config: { effort: 'high' },
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
            messages: [{ role: 'user', content: prompt }],
          })
          .finalMessage();
      } catch (err) {
        throw classify(err);
      }
      const u = message.usage;
      const usage = {
        inputTokens: u.input_tokens,
        outputTokens: u.output_tokens,
        cacheReadTokens: u.cache_read_input_tokens ?? 0,
        cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
      };
      const text = message.content
        .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('\n');
      // Aunque la respuesta no sirva, ya se cobró: va en el error para registrarla en el panel de costos
      const response: AnalyzerResponse = { text, model: message.model, usage: { ...usage, costUsd: sonnetCostUsd(usage) } };
      if (message.stop_reason === 'refusal') {
        throw new PermanentAnalysisError('Claude se negó a generar la biblioteca de patrones.', response);
      }
      if (message.stop_reason === 'max_tokens') {
        // JSON cortado: lo rechaza la validación y se reintenta
        console.warn('[patrones] la respuesta llegó al máximo de tokens');
      }
      if (!text.trim()) throw new TemporaryAnalysisError('Claude devolvió una respuesta vacía.', response);
      return response;
    },
  };
}
