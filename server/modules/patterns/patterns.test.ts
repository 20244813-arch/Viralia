import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PermanentAnalysisError, ZERO_USAGE } from '../analysis/analyzer.js';
import { loadFixtures } from '../analysis/mockAnalyzer.js';
import { parseAnalysis } from '../analysis/schema.js';
import { buildPatternLibrary } from './buildLibrary.js';
import { anchorFixture, createMockPatternGenerator, loadPatternFixtures, sonnetCostUsd, type PatternGenerator } from './generator.js';
import { renderPatternsPrompt } from './prompt.js';
import { InvalidPatternsJson, parsePatterns } from './schema.js';
import { ReferenceFilters, type ReferenceVideo } from './selection.js';
import { verifyLibrary } from './validate.js';

// Biblioteca de patrones sin base de datos: formato, evidencia verificada, reintentos y modo simulado.

const analyses = loadFixtures()
  .filter((f) => !f.includes('SIMULADO'))
  .map((f) => parseAnalysis(f));

/** 12 videos de referencia con los análisis reales de fixtures/video (rotados). */
function videos(n = 12): ReferenceVideo[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `vid${i}`,
    url: `https://www.tiktok.com/@cuenta${i % 4}/video/${1000 + i}`,
    platform: 'TIKTOK' as const,
    account: `cuenta${i % 4}`,
    source: i % 3 === 0 ? ('externa' as const) : ('propia' as const),
    labels: [],
    views: 10_000 - i * 100,
    likes: 500,
    saves: 50,
    comments: 10,
    usesAltMetric: false,
    publishedAt: new Date('2026-11-01T00:00:00Z'),
    analysis: analyses[i % analyses.length],
  }));
}

const evidence = (v: ReferenceVideo, extra: Record<string, unknown> = {}) => ({
  video_id: v.id,
  cuenta: `@${v.account}`,
  fuente: v.source,
  plataforma: 'TikTok',
  views: v.views,
  url: v.url,
  hook: v.analysis.hook_texto_pantalla,
  ...extra,
});

function pattern(id: string, ev: unknown[], fuerza = 'alta') {
  return {
    id,
    nombre: `Patrón ${id}`,
    descripcion: 'descripción',
    tipo_hook: 'trope reveal',
    formato_visual: 'texto',
    tropes_asociados: ['fake dating'],
    emocion: 'deseo',
    por_que_funciona: 'mecanismo',
    evidencia: ev,
    fuerza,
    plantilla_hook: 'plantilla',
  };
}

function library(vs: ReferenceVideo[], n = 5) {
  return {
    patrones: Array.from({ length: n }, (_, i) => pattern(`P${i + 1}`, [evidence(vs[i]), evidence(vs[i + 1])])),
    observaciones_generales: ['obs'],
    que_evitar: ['evitar'],
  };
}

test('el fixture de patrones cumple el formato de prompts/02_patrones.md', () => {
  for (const f of loadPatternFixtures()) {
    const raw = parsePatterns(f);
    assert.ok(raw.patrones.length >= 5 && raw.patrones.length <= 10);
  }
});

test('JSON con texto alrededor o en bloque ```json se acepta; uno roto o sin patrones, no', () => {
  const vs = videos();
  const json = JSON.stringify(library(vs));
  assert.equal(parsePatterns(`Aquí va:\n\`\`\`json\n${json}\n\`\`\``).patrones.length, 5);
  assert.throws(() => parsePatterns('{"patrones": [ {'), InvalidPatternsJson);
  assert.throws(() => parsePatterns('{"patrones": []}'), InvalidPatternsJson);
  assert.throws(() => parsePatterns('sin json'), InvalidPatternsJson);
});

test('evidencia válida: se guarda tal cual, con los datos de la base', () => {
  const vs = videos();
  const { data, checks } = verifyLibrary(parsePatterns(JSON.stringify(library(vs))), vs);
  assert.equal(data.patrones.length, 5);
  assert.equal(checks.evidencias, 10);
  assert.deepEqual(checks.datosCorregidos, []);
  assert.deepEqual(checks.evidenciaDescartada, []);
  assert.equal(data.patrones[0].evidencia[0].fuente, vs[0].source);
});

test('un video que no se envió (inventado) se descarta de la evidencia', () => {
  const vs = videos();
  const lib = library(vs);
  lib.patrones[0].evidencia.push({ video_id: 'inventado', cuenta: '@nadie', views: 999_999, url: 'https://x.com/1' } as never);
  const { data, checks } = verifyLibrary(parsePatterns(JSON.stringify(lib)), vs);
  assert.equal(data.patrones[0].evidencia.length, 2);
  assert.equal(checks.evidenciaDescartada.length, 1);
  assert.ok(!JSON.stringify(data).includes('inventado'));
});

test('cuenta, views, fuente y hook mal escritos se corrigen con los datos reales', () => {
  const vs = videos();
  const lib = library(vs);
  lib.patrones[0].evidencia[0] = evidence(vs[0], { cuenta: '@otra', views: 123, fuente: 'externa', hook: 'hook inventado' }) as never;
  const { data, checks } = verifyLibrary(parsePatterns(JSON.stringify(lib)), vs);
  const e = data.patrones[0].evidencia[0];
  assert.equal(e.cuenta, `@${vs[0].account}`);
  assert.equal(e.views, vs[0].views);
  assert.equal(e.hook, vs[0].analysis.hook_texto_pantalla);
  const fixed = checks.datosCorregidos[0].campos;
  for (const c of ['cuenta', 'views', 'hook']) assert.ok(fixed.includes(c), c);
});

test('se reconoce el video por su URL si el modelo no copió bien el video_id', () => {
  const vs = videos();
  const lib = library(vs);
  lib.patrones[0].evidencia[0] = evidence(vs[0], { video_id: 'v-mal-copiado' }) as never;
  const { data, checks } = verifyLibrary(parsePatterns(JSON.stringify(lib)), vs);
  assert.equal(data.patrones[0].evidencia[0].video_id, vs[0].id);
  assert.deepEqual(checks.datosCorregidos[0].campos, ['video_id']);
});

test('patrón con 1 video de evidencia queda con fuerza "media"; sin evidencia real, se descarta', () => {
  const vs = videos();
  const lib = library(vs, 7);
  lib.patrones[0].evidencia = [evidence(vs[0])];
  lib.patrones[1].evidencia = [{ video_id: 'inventado' }];
  const { data, checks } = verifyLibrary(parsePatterns(JSON.stringify(lib)), vs);
  assert.equal(data.patrones.find((p) => p.id === 'P1')!.fuerza, 'media');
  assert.deepEqual(checks.fuerzaAjustada, ['P1']);
  assert.ok(!data.patrones.some((p) => p.id === 'P2'));
  assert.equal(checks.patronesDescartados[0].id, 'P2');
});

test('menos de 5 patrones con evidencia real → respuesta inválida; más de 10 → se recortan a 10', () => {
  const vs = videos();
  assert.throws(() => verifyLibrary(parsePatterns(JSON.stringify(library(vs, 4))), vs), InvalidPatternsJson);
  const { data, checks } = verifyLibrary(parsePatterns(JSON.stringify(library(vs, 11))), vs);
  assert.equal(data.patrones.length, 10);
  assert.equal(checks.patronesDescartados.length, 1);
});

test('el prompt lleva los videos con su análisis y no deja {json_videos} sin rellenar', () => {
  const vs = videos(3);
  const prompt = renderPatternsPrompt(vs);
  assert.ok(!prompt.includes('{json_videos}'));
  for (const v of vs) assert.ok(prompt.includes(v.id));
  assert.ok(prompt.includes('"fuente": "externa"') && prompt.includes('"fuente": "propia"'));
});

test('modo simulado: la evidencia se ancla a videos enviados, sin repetir dentro de un patrón', () => {
  const vs = videos();
  const anchored = JSON.parse(anchorFixture(loadPatternFixtures()[0], vs));
  const ids = new Set(vs.map((v) => v.id));
  for (const p of anchored.patrones) {
    const cited = p.evidencia.map((e: { video_id: string }) => e.video_id);
    assert.ok(cited.every((id: string) => ids.has(id)));
    assert.equal(new Set(cited).size, cited.length);
  }
});

test('modo simulado: genera una biblioteca LISTO sin correcciones ni descartes, costo $0', async () => {
  const vs = videos();
  const calls: boolean[] = [];
  const out = await buildPatternLibrary(vs, createMockPatternGenerator({ delayMs: 0 }), {
    onCall: (res, ok) => {
      assert.equal(res.usage.costUsd, 0);
      calls.push(ok);
    },
  });
  assert.equal(out.status, 'LISTO');
  assert.ok(out.data!.patrones.length >= 5);
  assert.deepEqual(out.checks!.datosCorregidos, []);
  assert.deepEqual(out.checks!.evidenciaDescartada, []);
  assert.deepEqual(calls, [true]);
});

const scripted = (responses: string[]): PatternGenerator => ({
  method: 'test',
  model: 'test',
  mock: true,
  async call(_p, _v, attempt) {
    return { text: responses[Math.min(attempt, responses.length - 1)], model: 'test', usage: ZERO_USAGE };
  },
});

test('JSON inválido → se reintenta hasta 2 veces y luego "error" con el motivo', async () => {
  const out = await buildPatternLibrary(videos(), scripted(['no es json']));
  assert.equal(out.status, 'ERROR');
  assert.equal(out.calls, 3);
  assert.match(out.error!, /3 intentos.*no contiene un objeto JSON/);
});

test('JSON inválido y luego válido → "listo" al segundo intento', async () => {
  const vs = videos();
  const out = await buildPatternLibrary(vs, scripted(['{"patrones": "roto"}', JSON.stringify(library(vs))]));
  assert.equal(out.status, 'LISTO');
  assert.equal(out.calls, 2);
});

test('un hook con "$&", "$\'" o "$$" pasa al prompt tal cual (sin interpretarse como patrón de reemplazo)', () => {
  const [v] = videos(1);
  const hook = "Costó $$ y dijo $& antes de $' FIN";
  const prompt = renderPatternsPrompt([{ ...v, analysis: { ...v.analysis, hook_texto_pantalla: hook } }], 'A {json_videos} B');
  assert.ok(prompt.startsWith('A [') && prompt.endsWith('] B'));
  assert.ok(prompt.includes(JSON.stringify(hook)));
});

test('una negativa de Claude ya cobrada se registra (ok=false) y el error sube a la cola', async () => {
  const charged = { text: '', model: 'test', usage: { ...ZERO_USAGE, outputTokens: 2000, costUsd: 0.02 } };
  const refusing: PatternGenerator = {
    ...scripted(['']),
    async call() {
      throw new PermanentAnalysisError('se negó', charged);
    },
  };
  const recorded: { cost: number; ok: boolean }[] = [];
  await assert.rejects(
    buildPatternLibrary(videos(), refusing, { onCall: (res, ok) => void recorded.push({ cost: res.usage.costUsd, ok }) }),
    PermanentAnalysisError,
  );
  assert.deepEqual(recorded, [{ cost: 0.02, ok: false }]);
});

test('filtros: rangos de views o fechas al revés se rechazan con un mensaje claro', () => {
  const views = ReferenceFilters.safeParse({ minViews: 5000, maxViews: 100 });
  assert.equal(views.success, false);
  assert.match(views.error!.issues[0].message, /mínimas son mayores/);
  const dates = ReferenceFilters.safeParse({ desde: '2026-12-01', hasta: '2026-01-01' });
  assert.equal(dates.success, false);
  assert.match(dates.error!.issues[0].message, /posterior/);
  assert.equal(ReferenceFilters.safeParse({ minViews: 100, maxViews: 100, desde: '2026-01-01', hasta: '2026-01-01' }).success, true);
});

test('costo de Claude Sonnet 5.5: $2 entrada y $10 salida por millón', () => {
  assert.equal(sonnetCostUsd({ inputTokens: 50_000, outputTokens: 10_000, cacheReadTokens: 0, cacheWriteTokens: 0 }), 0.2);
});
