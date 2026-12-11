import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AirtableClient } from '../airtable/client.js';
import { loadMapping } from '../airtable/mapping.js';
import { PermanentAnalysisError, TemporaryAnalysisError, ZERO_USAGE, type VideoAnalyzer, type VideoInput } from './analyzer.js';
import { buildAnalysisFields, writeAnalysisToAirtable } from './airtableWrite.js';
import { analyzeVideo } from './analyzeVideo.js';
import { costUsd, renderVideoPrompt, VIDEO_MODEL } from './liveAnalyzer.js';
import { createMockAnalyzer, loadFixtures } from './mockAnalyzer.js';
import { parseAnalysis } from './schema.js';

// Pruebas de analyzeVideo con respuestas simuladas: no se llama a Claude.

const video: VideoInput = {
  id: 'vid1',
  dedupeKey: 'tiktok:7696764726193179934',
  url: 'https://www.tiktok.com/@mariapiaandhertbr23/video/7696764726193179934',
  platform: 'TIKTOK',
  account: 'mariapiaandhertbr23',
  views: 2631,
  likes: 172,
  saves: 83,
  caption: null,
};

const realFixtures = () => loadFixtures().filter((f) => !f.includes('SIMULADO'));
const validJson = () => realFixtures()[0];

/** Analizador falso que devuelve, en orden, las respuestas dadas (texto o error). */
function scripted(responses: (string | Error)[]): VideoAnalyzer & { calls: number } {
  const a = {
    method: 'test',
    model: VIDEO_MODEL,
    mock: true,
    calls: 0,
    async call() {
      const r = responses[Math.min(a.calls, responses.length - 1)];
      a.calls++;
      if (r instanceof Error) throw r;
      return { text: r, model: VIDEO_MODEL, usage: ZERO_USAGE };
    },
  };
  return a;
}

const withHook = (hook: string | null, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ ...JSON.parse(validJson()), hook_texto_pantalla: hook, ...extra });

test('los 5 fixtures reales cumplen el esquema de prompts/01_video.md', () => {
  const fixtures = realFixtures();
  assert.equal(fixtures.length, 5);
  for (const f of fixtures) {
    const d = parseAnalysis(f);
    assert.ok(d.hook_texto_pantalla && d.hook_texto_pantalla.length > 10);
    assert.ok(d.tropes.length > 0);
  }
});

test('JSON válido → LISTO, con los datos validados', async () => {
  const a = scripted([validJson()]);
  const r = await analyzeVideo(video, a);
  assert.equal(r.status, 'LISTO');
  assert.equal(r.calls, 1);
  assert.equal(r.incompleteReason, null);
  assert.equal(r.data?.tipo_hook, 'trope reveal');
  assert.equal(r.data?.emocion_disparada, 'shock');
  assert.equal(r.data?.idioma, 'en');
  // Lo que el modelo repite del video (views, cuenta…) no se guarda: la fuente de verdad es Airtable
  assert.equal((r.data as Record<string, unknown>).views, undefined);
});

test('hook_texto_pantalla null, vacío o igual a la descripción → INCOMPLETO', async () => {
  const cases: [string, VideoInput, string, RegExp][] = [
    ['null', video, withHook(null), /es null/],
    ['vacío', video, withHook('   \n '), /está vacío/],
    [
      'igual a la descripción del video',
      { ...video, caption: 'Mi descripción #booktok' },
      withHook('  mi DESCRIPCIÓN   #booktok '),
      /idéntico a la descripción del video/,
    ],
    [
      'igual a la descripción que leyó el modelo',
      video,
      withHook('📕: Falling for Mr. October', { descripcion: '📕: Falling for Mr. October' }),
      /descripción que leyó el modelo/,
    ],
  ];
  for (const [name, v, json, reason] of cases) {
    const r = await analyzeVideo(v, scripted([json]));
    assert.equal(r.status, 'INCOMPLETO', name);
    assert.match(r.incompleteReason ?? '', reason, name);
    assert.ok(r.data, `${name}: el análisis incompleto se guarda igual`);
  }
});

test('JSON inválido: se reintenta 2 veces y luego ERROR con el mensaje', async () => {
  const a = scripted(['esto no es JSON', '{"hook_texto_pantalla": "x"', '{"tipo_hook": "otro"}']);
  const r = await analyzeVideo(video, a);
  assert.equal(a.calls, 3, '1 intento + 2 reintentos');
  assert.equal(r.status, 'ERROR');
  assert.equal(r.data, null);
  assert.match(r.error ?? '', /JSON inválido en 3 intentos/);
  assert.match(r.error ?? '', /por_que_funciona|hook_texto_pantalla|formato/);
});

test('JSON inválido y luego válido → LISTO al segundo intento', async () => {
  const a = scripted(['```json\n{roto\n```', `Aquí va:\n\`\`\`json\n${validJson()}\n\`\`\``]);
  const r = await analyzeVideo(video, a);
  assert.equal(r.status, 'LISTO');
  assert.equal(a.calls, 2);
});

test('un error temporal no se convierte en ERROR: se lanza para que la cola reintente', async () => {
  await assert.rejects(analyzeVideo(video, scripted([new TemporaryAnalysisError('429')])), TemporaryAnalysisError);
});

test('una negativa de Claude ya cobrada se registra (ok=false) con su costo antes de marcar el error', async () => {
  const charged = { text: '', model: VIDEO_MODEL, usage: { ...ZERO_USAGE, inputTokens: 900, costUsd: 0.0001 } };
  const recorded: { cost: number; ok: boolean }[] = [];
  await assert.rejects(
    analyzeVideo(video, scripted([new PermanentAnalysisError('se negó', charged)]), {
      onCall: (res, ok) => void recorded.push({ cost: res.usage.costUsd, ok }),
    }),
    PermanentAnalysisError,
  );
  assert.deepEqual(recorded, [{ cost: 0.0001, ok: false }]);
  // Un error sin respuesta (p. ej., de red) no registra nada: no hubo consumo
  const none: boolean[] = [];
  await assert.rejects(
    analyzeVideo(video, scripted([new TemporaryAnalysisError('red')]), { onCall: (_r, ok) => void none.push(ok) }),
  );
  assert.deepEqual(none, []);
});

test('tipo_hook fuera de la lista se guarda como "otro"', () => {
  const d = parseAnalysis(withHook('hook', { tipo_hook: 'Storytime dramático' }));
  assert.equal(d.tipo_hook, 'otro');
});

test('modo mock: mismo video → mismo fixture; al reintentar rota al siguiente', async () => {
  const mock = createMockAnalyzer({ delayMs: 0 });
  const a = await mock.call(video, 0);
  const b = await mock.call(video, 0);
  const c = await mock.call(video, 1);
  assert.equal(a.text, b.text);
  assert.notEqual(a.text, c.text);
  assert.equal(mock.method, 'mock_fixtures');
  assert.deepEqual(a.usage, ZERO_USAGE);
});

test('prompt live: rellena link, métricas y cuenta; costo de Haiku por tokens', () => {
  const p = renderVideoPrompt(video);
  assert.match(p, /Video: https:\/\/www\.tiktok\.com\/@mariapiaandhertbr23\/video\/7696764726193179934/);
  assert.match(p, /views 2,631, likes 172, guardados 83, cuenta @mariapiaandhertbr23/);
  assert.match(p, /descripción: \(sin descripción en Airtable\)/);
  assert.doesNotMatch(p, /\{(platform|video_url|views|caption)\}/);
  // 20K de entrada + 1K de salida a $0.10 / $0.50 por millón
  assert.equal(costUsd({ inputTokens: 20_000, outputTokens: 1_000, cacheReadTokens: 0, cacheWriteTokens: 0 }), 0.0025);
});

test('Airtable: sin campos de análisis configurados no se escribe nada', async () => {
  let calls = 0;
  const client = new AirtableClient('tok', 'app', async () => {
    calls++;
    return Response.json({});
  });
  const mapping = loadMapping();
  const data = parseAnalysis(validJson());
  const n = await writeAnalysisToAirtable(
    client,
    [{ table: 'Video Tracking', recordId: 'rec1', source: mapping.propia }],
    'LISTO',
    data,
  );
  assert.equal(n, 0);
  assert.equal(calls, 0);
});

test('Airtable: si se configuran campos, escribe solo esos en la fila del video', async () => {
  const sent: { url: string; body: string; method?: string }[] = [];
  const client = new AirtableClient('tok', 'app', async (url, init) => {
    sent.push({ url, body: init.body ?? '', method: init.method });
    return Response.json({});
  });
  const source = loadMapping().propia;
  source.escrituraAnalisis.hookDetectado = 'Hook IA';
  source.escrituraAnalisis.tropes = 'Tropes IA';
  const data = parseAnalysis(validJson());
  assert.deepEqual(Object.keys(buildAnalysisFields(source, 'LISTO', data)), ['Hook IA', 'Tropes IA']);
  const n = await writeAnalysisToAirtable(client, [{ table: 'Video Tracking', recordId: 'rec1', source }], 'LISTO', data);
  assert.equal(n, 1);
  assert.equal(sent[0].method, 'PATCH');
  assert.match(sent[0].url, /Video%20Tracking\/rec1$/);
  assert.match(JSON.parse(sent[0].body).fields['Tropes IA'], /brother's best friend/);
});
