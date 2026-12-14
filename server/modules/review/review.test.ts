import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { alertReasons, needsAlert, scoreTone, sortPassages, type HookReview } from '../../../shared/review.js';
import { createMockReviewGenerator, geminiCostUsd, loadReviewFixtures } from './generator.js';
import { matchReviews, renderReviewPrompt, resolveBestOption, resultForReview, reviewHooks, type ReviewPassageInput } from './review.js';
import { ReviewOutputSchema, ReviewResponseSchema } from './schema.js';

// Revisión de Gemini (fase 7): validación de la respuesta, colores, alertas y orden.

const hooksFixture = JSON.parse(readFileSync('fixtures/hooks/mafia_king.json', 'utf8')) as {
  pasajes: { rank: number; titulo: string; hooks: { hook_id: string; hook: string; variaciones: string[]; why_this_hook?: string }[] }[];
};

/** Los 10 pasajes del fixture de la fase 6, como los lee la supervisión de la base. */
function passages(): ReviewPassageInput[] {
  return hooksFixture.pasajes.map((p) => ({
    rank: p.rank,
    titulo: p.titulo,
    capitulo: '1',
    paginas: null,
    pasaje_completo: 'texto',
    frase_para_pantalla: 'frase',
    cuerpo: 'cuerpo',
    resumen_escena: '',
    tropes: [],
    riesgo: 'ninguno',
    es_spoiler_final: false,
    hooks: p.hooks.map((h) => ({
      id: `db-${p.rank}`,
      hook_id: h.hook_id,
      angulo: '',
      tipo_hook: '',
      hook: h.hook,
      variaciones: h.variaciones,
      proof: [],
      formato_sugerido: '',
    })),
  }));
}

const review = (o: Partial<Record<string, unknown>> = {}) => ({
  hook_id: 'H1',
  pasaje_rank: 1,
  puntaje: 8,
  proof_valido: true,
  fiel_al_pasaje: true,
  respeta_guia: true,
  mejor_variacion: 'v2',
  observaciones: 'bien',
  ...o,
});
const parse = (revisiones: unknown[]) => ReviewResponseSchema.parse({ revisiones, comentario_general: 'ok' });

test('el fixture de la supervisión cumple el esquema y corresponde a los 10 hooks de la fase 6', () => {
  const raw = loadReviewFixtures()[0];
  ReviewOutputSchema.parse(JSON.parse(raw));
  const { reviews, ignoradas, avisos } = matchReviews(parse(JSON.parse(raw).revisiones), passages());
  assert.equal(reviews.size, 10);
  assert.deepEqual(ignoradas, []);
  assert.deepEqual(avisos, []);
  const scores = [...reviews.values()].map((r) => r.score);
  assert.equal(scores.reduce((a, b) => a + b, 0) / scores.length, 5.9);
  assert.equal([...reviews.values()].filter(needsAlert).length, 9);
});

test('una revisión válida: puntaje, indicadores, mejor variación y color', () => {
  const { reviews } = matchReviews(parse([review({ puntaje: 9, respeta_guia: false, mejor_variacion: 'v3' })]), passages());
  const r = reviews.get('db-1')!;
  assert.equal(r.score, 9);
  assert.equal(r.followsGuide, false);
  assert.equal(r.bestOption, 3);
  assert.equal(scoreTone(r.score), 'verde');
  assert.equal(needsAlert(r), true, 'un indicador en ✗ dispara la alerta aunque el puntaje sea alto');
  assert.deepEqual(alertReasons(r), ['no respeta la guía']);
});

test('colores del puntaje: 8–10 verde, 6–7 amarillo, menos de 6 rojo', () => {
  assert.deepEqual([10, 8, 7, 6, 5, 1].map(scoreTone), ['verde', 'verde', 'amarillo', 'amarillo', 'rojo', 'rojo']);
  const ok: HookReview = { score: 6, proofValid: true, faithful: true, followsGuide: true, notes: '', bestOption: null };
  assert.equal(needsAlert(ok), false);
  assert.equal(needsAlert({ ...ok, score: 5 }), true);
  assert.deepEqual(alertReasons({ ...ok, score: 4, proofValid: false }), ['puntaje 4', 'proof no válido']);
});

test('un hook_id o pasaje_rank inexistente se ignora y se registra, sin romper el resto', () => {
  const { reviews, ignoradas } = matchReviews(
    parse([review(), review({ hook_id: 'H9', pasaje_rank: 2 }), review({ pasaje_rank: 42 }), review({ pasaje_rank: 3, hook_id: 'h1' })]),
    passages(),
  );
  assert.deepEqual([...reviews.keys()], ['db-1', 'db-3'], 'el hook_id se compara sin mayúsculas');
  assert.equal(ignoradas.length, 2);
  assert.match(ignoradas.map((i) => i.motivo).join(' | '), /H9[\s\S]*42|42[\s\S]*H9|no existe|no hay/i);
});

test('puntaje fuera de 1–10 o no entero: la revisión se ignora', () => {
  const { reviews, ignoradas } = matchReviews(
    parse([review({ puntaje: 11 }), review({ pasaje_rank: 2, puntaje: 0 }), review({ pasaje_rank: 3, puntaje: 7.5 }), review({ pasaje_rank: 4, puntaje: '7' })]),
    passages(),
  );
  assert.deepEqual([...reviews.keys()], ['db-4'], 'un "7" en texto se acepta como 7');
  assert.equal(reviews.get('db-4')!.score, 7);
  assert.equal(ignoradas.length, 3);
});

test('una revisión duplicada para el mismo hook: se queda la primera', () => {
  const { reviews, ignoradas } = matchReviews(parse([review({ puntaje: 9 }), review({ puntaje: 2 })]), passages());
  assert.equal(reviews.get('db-1')!.score, 9);
  assert.equal(ignoradas.length, 1);
});

test('mejor_variacion inexistente se ignora (con aviso); la revisión se conserva', () => {
  const p = passages();
  const n = p[0].hooks[0].variaciones.length;
  const { reviews, avisos } = matchReviews(parse([review({ mejor_variacion: `v${n + 1}` })]), p);
  assert.equal(reviews.get('db-1')!.bestOption, null);
  assert.equal(reviews.get('db-1')!.score, 8);
  assert.equal(avisos.length, 1);

  const h = { hook: 'El hook', variaciones: ['Uno', 'Dos “comillas”'] };
  assert.equal(resolveBestOption('hook', h), 0);
  assert.equal(resolveBestOption('V2', h), 2);
  assert.equal(resolveBestOption('v0', h), 0);
  assert.equal(resolveBestOption('v3', h), null);
  assert.equal(resolveBestOption('Dos "comillas"', h), 2, 'también por el texto exacto de la variación');
  assert.equal(resolveBestOption('otra cosa', h), null);
  assert.equal(resolveBestOption('', h), null);
});

test('si Gemini falla, responde mal o no hay clave: "sin revisión", nunca lanza', async () => {
  const input = { passages: passages(), library: null, styleGuide: null };
  const none = await reviewHooks(input, null);
  assert.equal(none.summary.status, 'sin_revision');
  assert.match(none.summary.error!, /GEMINI_API_KEY/);

  const failing = { method: 'gemini', model: 'g', mock: false, call: async () => Promise.reject(new Error('timeout')) };
  const failed = await reviewHooks(input, failing);
  assert.equal(failed.summary.status, 'sin_revision');
  assert.match(failed.summary.error!, /timeout/);
  assert.equal(failed.reviews.size, 0);

  let calls = 0;
  const bad = await reviewHooks(input, createMockReviewGenerator({ fixtures: ['{no json'], delayMs: 0 }), { onCall: () => void calls++ });
  assert.equal(bad.summary.status, 'sin_revision');
  assert.equal(calls, 3, 'reintenta el JSON inválido 2 veces y registra cada llamada');

  const ok = await reviewHooks(input, createMockReviewGenerator({ delayMs: 0 }));
  assert.equal(ok.summary.status, 'ok');
  assert.equal(ok.summary.revisados, 10);
  assert.equal(ok.summary.total, 10);
  assert.ok(ok.summary.comentario_general);
});

test('ordenar por puntaje de Gemini: mayor primero, empates por rank, sin revisión al final', () => {
  const r = (score: number): HookReview => ({ score, proofValid: true, faithful: true, followsGuide: true, notes: '', bestOption: null });
  const ps = [
    { rank: 1, hooks: [{ review: r(7) }] },
    { rank: 2, hooks: [{ review: null }] },
    { rank: 3, hooks: [{ review: r(9) }] },
    { rank: 4, hooks: [{ review: r(7) }] },
    { rank: 5, hooks: [{ review: r(4) }] },
  ];
  assert.deepEqual(sortPassages(ps, 'puntaje').map((p) => p.rank), [3, 1, 4, 5, 2]);
  assert.deepEqual(sortPassages(ps, 'rank').map((p) => p.rank), [1, 2, 3, 4, 5]);
  assert.deepEqual(ps.map((p) => p.rank), [1, 2, 3, 4, 5], 'no modifica el arreglo original');
});

test('el prompt lleva biblioteca, guía y resultado, pero no el razonamiento de Claude', () => {
  const input = { passages: passages(), library: { patrones: [{ nombre: 'Patrón X' }] } as never, styleGuide: 'GUIA-EN-USO' };
  const prompt = renderReviewPrompt(input);
  assert.match(prompt, /Patrón X/);
  assert.match(prompt, /GUIA-EN-USO/);
  assert.match(prompt, new RegExp(hooksFixture.pasajes[0].titulo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(prompt, /\{(json_biblioteca|guia_estilo|json_hooks)\}/);
  const json = JSON.stringify(resultForReview(passages()));
  assert.doesNotMatch(json, /why_this_hook|"why"|db-1/);
  const why = hooksFixture.pasajes[0].hooks[0].why_this_hook;
  if (why) assert.equal(prompt.includes(why), false);
});

test('costo de Gemini Flash: precio actual y el de 2027', () => {
  const u = { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0 };
  assert.equal(geminiCostUsd(u, new Date('2026-12-14')), 1.125);
  assert.equal(geminiCostUsd(u, new Date('2027-01-02')), 2.25);
});
