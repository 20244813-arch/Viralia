import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { ZERO_USAGE, type VideoAnalyzer } from './analyzer.js';
import { VIDEO_MODEL } from './liveAnalyzer.js';

// Modo simulado: respuestas desde fixtures/video/*.json (cada archivo, un objeto o un arreglo de objetos).
// Rotación estable: el mismo video recibe siempre el mismo fixture, y al reintentarlo, el siguiente.

export const FIXTURES_DIR = path.resolve(process.cwd(), 'fixtures/video');

export function loadFixtures(dir = FIXTURES_DIR): string[] {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const out: string[] = [];
  for (const file of files) {
    const json = JSON.parse(readFileSync(path.join(dir, file), 'utf8'));
    for (const item of Array.isArray(json) ? json : [json]) out.push(JSON.stringify(item));
  }
  if (!out.length) throw new Error(`No hay fixtures en ${dir}`);
  return out;
}

/** Hash estable (FNV-1a) para repartir los fixtures entre videos. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function createMockAnalyzer(opts: { fixtures?: string[]; delayMs?: number } = {}): VideoAnalyzer {
  let fixtures = opts.fixtures;
  const delayMs = opts.delayMs ?? 150;
  return {
    method: 'mock_fixtures',
    model: VIDEO_MODEL,
    mock: true,
    async call(input, attempt) {
      fixtures ??= loadFixtures();
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      const text = fixtures[(hash(input.dedupeKey) + attempt) % fixtures.length];
      return { text, model: VIDEO_MODEL, usage: ZERO_USAGE };
    },
  };
}
