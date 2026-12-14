import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { PermanentAnalysisError, TemporaryAnalysisError, ZERO_USAGE, type AnalyzerResponse, type CallUsage } from '../analysis/analyzer.js';
import { classify } from '../analysis/liveAnalyzer.js';
import { dialogueLines, normalizeText, plainAlgospeak } from '../books/textMatch.js';
import { sonnetCostUsd } from '../patterns/generator.js';
import { ChatOutputSchema } from './schema.js';

// Chat de mejora: "mock_fixtures" (modo simulado, fixtures/mejora) y "claude" (Sonnet 5.5, fase 10: implementado, NO ejecutado).

export const CHAT_MODEL = 'claude-sonnet-5-5';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatCall {
  /** Contexto fijo (pasaje, guía, biblioteca…): en live va en el system con prompt caching */
  system: string;
  /** Historial + el mensaje nuevo del usuario (el último) */
  messages: ChatTurn[];
  /** Lo que usa el modo simulado */
  mock: { pasaje: string; opciones: string[]; base: string; turno: number };
}

export interface ChatGenerator {
  method: string;
  model: string;
  mock: boolean;
  call(req: ChatCall, attempt: number): Promise<AnalyzerResponse>;
}

// ---------- Modo simulado ----------

export const FIXTURES_DIR = path.resolve(process.cwd(), 'fixtures/mejora');

/** Cada archivo trae una respuesta por línea (un turno del chat por línea, en orden). */
export function loadChatFixtures(dir = FIXTURES_DIR): string[][] {
  let files: string[] = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith('.json') || f.endsWith('.jsonl'));
  } catch {
    return [];
  }
  return files.sort().map((f) =>
    readFileSync(path.join(dir, f), 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean),
  );
}

/** Un fixture corresponde a un hook si alguno de sus diálogos del cuerpo está en el pasaje. */
export function fixtureMatches(turns: string[], pasaje: string): boolean {
  const text = normalizeText(pasaje);
  for (const raw of turns) {
    let parsed: { versiones?: { cuerpo?: string | null }[] };
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    for (const v of parsed.versiones ?? []) {
      for (const line of dialogueLines(v.cuerpo ?? '')) {
        const q = normalizeText(plainAlgospeak(line)).replace(/^["']|["',.!?]+$/g, '');
        if (q.length >= 12 && text.includes(q)) return true;
      }
    }
  }
  return false;
}

/** Sin fixture para este hook: respuesta de ejemplo con las variaciones que ya existen. */
export function exampleResponse(req: ChatCall['mock']): string {
  const others = req.opciones.filter((o) => o.trim() && o !== req.base);
  const pool = others.length ? others : [req.base];
  const start = req.turno % pool.length;
  const picked = [...pool.slice(start), ...pool.slice(0, start)].slice(0, 3);
  return JSON.stringify({
    mensaje:
      '(Simulado) No hay respuestas de ejemplo para este hook en fixtures/mejora: te propongo variaciones que ya existían, para que pruebes el flujo.',
    versiones: picked.map((hook, i) => ({
      hook,
      cuerpo: null,
      que_cambio: `Ejemplo simulado ${i + 1}: es otra de las variaciones del análisis, propuesta como alternativa.`,
    })),
  });
}

export function createMockChatGenerator(opts: { fixtures?: string[][]; delayMs?: number } = {}): ChatGenerator {
  let fixtures = opts.fixtures;
  const delayMs = opts.delayMs ?? 700;
  return {
    method: 'mock_fixtures',
    model: CHAT_MODEL,
    mock: true,
    async call(req) {
      fixtures ??= loadChatFixtures();
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const turns = fixtures.find((t) => fixtureMatches(t, req.mock.pasaje));
      const text = turns ? turns[req.mock.turno % turns.length] : exampleResponse(req.mock);
      return { text, model: CHAT_MODEL, usage: ZERO_USAGE };
    },
  };
}

// ---------- Modo live (fase 10): implementado, NO ejecutado ----------

/**
 * Claude Sonnet 5.5. El contexto fijo (pasaje, guía, biblioteca) va en el system con cache_control:
 * en los turnos siguientes del mismo chat se lee de la caché (más barato y rápido).
 * Salida estructurada con el esquema de la respuesta, y fallbacks "default" ante una negativa por política.
 */
export function createLiveChatGenerator(opts: { apiKey: string; model?: string }): ChatGenerator {
  const model = opts.model ?? CHAT_MODEL;
  const client = new Anthropic({ apiKey: opts.apiKey, maxRetries: 2, timeout: 5 * 60 * 1000 });
  const schema = z.toJSONSchema(ChatOutputSchema) as Record<string, unknown>;
  return {
    method: 'claude',
    model,
    mock: false,
    async call(req) {
      try {
        const message = await client.beta.messages.create({
          model,
          max_tokens: 8_000,
          betas: ['server-side-fallback-2026-07-01'],
          fallbacks: 'default',
          output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
          system: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }],
          messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
        });
        const usage: Omit<CallUsage, 'costUsd'> = {
          inputTokens: message.usage.input_tokens,
          outputTokens: message.usage.output_tokens,
          cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: message.usage.cache_creation_input_tokens ?? 0,
        };
        const text = message.content
          .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
          .map((b) => b.text)
          .join('\n');
        // Aunque no sirva, ya se cobró: va en el error para registrarla en el panel de costos
        const response: AnalyzerResponse = { text, model: message.model, usage: { ...usage, costUsd: sonnetCostUsd(usage) } };
        if (message.stop_reason === 'refusal') throw new PermanentAnalysisError('Claude se negó a responder esta petición.', response);
        if (!text.trim()) throw new TemporaryAnalysisError('Claude devolvió una respuesta vacía.', response);
        return response;
      } catch (err) {
        if (err instanceof PermanentAnalysisError || err instanceof TemporaryAnalysisError) throw err;
        throw classify(err);
      }
    },
  };
}
