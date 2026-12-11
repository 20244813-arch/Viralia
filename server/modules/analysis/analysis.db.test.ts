import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

// Pruebas con Postgres real: estados del análisis, "no analizar dos veces" y "no duplicar trabajos".
// Solo corren con TEST_DATABASE_URL (npm run test:db, que usa la base aparte viralia_test).

const TEST_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_URL ? false : 'sin TEST_DATABASE_URL: corre npm run test:db';

if (TEST_URL) {
  process.env.DATABASE_URL = TEST_URL;
  process.env.APP_PASSWORD ??= 'contraseña-de-prueba';
  process.env.AI_MODE = 'mock';
}

type Mods = {
  prisma: typeof import('../../db.js').prisma;
  queue: typeof import('../../queue/queue.js');
  job: typeof import('./job.js');
  enqueue: typeof import('./enqueue.js');
  analyzer: typeof import('./analyzer.js');
  sync: typeof import('../airtable/sync.js');
  store: typeof import('../airtable/prismaStore.js');
  client: typeof import('../airtable/client.js');
  fixtures: typeof import('../airtable/fixtures.js');
  mapping: typeof import('../airtable/mapping.js');
  mock: typeof import('./mockAnalyzer.js');
};
let m: Mods;

before(async () => {
  if (skip) return;
  m = {
    prisma: (await import('../../db.js')).prisma,
    queue: await import('../../queue/queue.js'),
    job: await import('./job.js'),
    enqueue: await import('./enqueue.js'),
    analyzer: await import('./analyzer.js'),
    sync: await import('../airtable/sync.js'),
    store: await import('../airtable/prismaStore.js'),
    client: await import('../airtable/client.js'),
    fixtures: await import('../airtable/fixtures.js'),
    mapping: await import('../airtable/mapping.js'),
    mock: await import('./mockAnalyzer.js'),
  };
});

beforeEach(async () => {
  if (skip) return;
  await m.prisma.$executeRawUnsafe('TRUNCATE "Job", "ApiCall", "VideoAnalysis", "VideoSource", "Video" CASCADE');
});

after(async () => {
  if (!skip) await m.prisma.$disconnect();
});

const VALID = () => m.mock.loadFixtures().find((f) => !f.includes('SIMULADO'))!;

async function makeVideo(n: number, caption: string | null = null) {
  return m.prisma.video.create({
    data: {
      dedupeKey: `tiktok:${n}`,
      url: `https://www.tiktok.com/@cuenta/video/${n}`,
      platform: 'TIKTOK',
      account: 'cuenta',
      views: 1000 + n,
      caption,
    },
  });
}

/** Analizador de prueba que cuenta llamadas y devuelve respuestas fijas. */
function scripted(responses: (string | Error)[]) {
  const a = {
    method: 'mock_fixtures',
    model: 'claude-haiku-5-5',
    mock: true,
    calls: 0,
    async call() {
      const r = responses[Math.min(a.calls, responses.length - 1)];
      a.calls++;
      if (r instanceof Error) throw r;
      return { text: r, model: 'claude-haiku-5-5', usage: m.analyzer.ZERO_USAGE };
    },
  };
  return a;
}

const enqueuePending = () => m.enqueue.enqueueAnalyses({ method: 'mock_fixtures', mock: true });
const jobsFor = (videoId: string) =>
  m.prisma.job.count({ where: { type: 'analyze_video', payload: { path: ['videoId'], equals: videoId } } });
const run = (videoId: string, analyzer: ReturnType<typeof scripted>, attempts = 1, maxAttempts = 4) =>
  m.job.runAnalysisJob({ videoId }, { attempts, maxAttempts }, { analyzer, airtable: null });

test('cola: JSON válido → LISTO guardado en la base (con su llamada registrada)', { skip }, async () => {
  const v = await makeVideo(1);
  assert.equal((await enqueuePending()).enqueued, 1);
  const r = await run(v.id, scripted([VALID()]));
  assert.deepEqual(r, { status: 'LISTO', calls: 1, airtableRows: 0 });
  const a = await m.prisma.videoAnalysis.findUniqueOrThrow({ where: { videoId: v.id } });
  assert.equal(a.status, 'LISTO');
  assert.equal(a.hookType, 'trope reveal');
  assert.ok(a.tropes.length > 0);
  assert.equal(a.attempts, 1);
  assert.ok(a.analyzedAt);
  assert.equal(a.airtableWrittenAt, null, 'sin campos configurados no se escribe en Airtable');
  assert.equal(await m.prisma.apiCall.count({ where: { videoId: v.id, mock: true, purpose: 'video' } }), 1);
});

test('cola: hook igual a la descripción del video → INCOMPLETO', { skip }, async () => {
  const v = await makeVideo(2, 'Lee este libro YA #booktok');
  await enqueuePending();
  const json = JSON.stringify({ ...JSON.parse(VALID()), hook_texto_pantalla: 'lee este libro ya #BookTok' });
  const r = await run(v.id, scripted([json]));
  assert.equal('status' in r && r.status, 'INCOMPLETO');
  const a = await m.prisma.videoAnalysis.findUniqueOrThrow({ where: { videoId: v.id } });
  assert.equal(a.status, 'INCOMPLETO');
  assert.match(a.incompleteReason ?? '', /idéntico a la descripción/);
});

test('cola: JSON inválido → 2 reintentos y ERROR con el mensaje; el trabajo no se reintenta', { skip }, async () => {
  const v = await makeVideo(3);
  await enqueuePending();
  const analyzer = scripted(['no es json']);
  await assert.rejects(run(v.id, analyzer), m.queue.PermanentJobError);
  assert.equal(analyzer.calls, 3);
  const a = await m.prisma.videoAnalysis.findUniqueOrThrow({ where: { videoId: v.id } });
  assert.equal(a.status, 'ERROR');
  assert.match(a.error ?? '', /JSON inválido en 3 intentos/);
  assert.equal(await m.prisma.apiCall.count({ where: { videoId: v.id, ok: false } }), 3);
});

test('cola: error temporal → vuelve a PENDIENTE para reintentar; en el último intento, ERROR', { skip }, async () => {
  const v = await makeVideo(4);
  await enqueuePending();
  const temp = () => scripted([new m.analyzer.TemporaryAnalysisError('Claude no disponible por ahora: 529')]);
  await assert.rejects(run(v.id, temp(), 1, 4), m.analyzer.TemporaryAnalysisError);
  let a = await m.prisma.videoAnalysis.findUniqueOrThrow({ where: { videoId: v.id } });
  assert.equal(a.status, 'PENDIENTE');
  assert.match(a.error ?? '', /Reintento programado \(intento 1\/4\)/);

  await assert.rejects(run(v.id, temp(), 4, 4), m.queue.PermanentJobError);
  a = await m.prisma.videoAnalysis.findUniqueOrThrow({ where: { videoId: v.id } });
  assert.equal(a.status, 'ERROR');
});

test('un video ya analizado no se vuelve a analizar ni a encolar', { skip }, async () => {
  const v = await makeVideo(5);
  await enqueuePending();
  await run(v.id, scripted([VALID()]));

  // Un segundo trabajo del mismo video (p. ej. duplicado) no llama al modelo
  const again = scripted([VALID()]);
  const r = await run(v.id, again);
  assert.deepEqual(r, { skipped: 'el análisis ya está listo' });
  assert.equal(again.calls, 0);

  // "Analizar pendientes" no lo encola de nuevo, y "Reintentar" tampoco (solo incompletos y errores)
  assert.equal((await enqueuePending()).enqueued, 0);
  assert.equal((await m.enqueue.enqueueAnalyses({ method: 'mock_fixtures', mock: true, retry: true })).enqueued, 0);
  assert.equal(await jobsFor(v.id), 1);
});

test('reintentar: solo incompletos y errores vuelven a la cola', { skip }, async () => {
  const [ok, inc, err] = [await makeVideo(6), await makeVideo(7), await makeVideo(8)];
  await enqueuePending();
  await run(ok.id, scripted([VALID()]));
  await run(inc.id, scripted([JSON.stringify({ ...JSON.parse(VALID()), hook_texto_pantalla: null })]));
  await run(err.id, scripted(['x'])).catch(() => {});

  const r = await m.enqueue.enqueueAnalyses({ method: 'mock_fixtures', mock: true, retry: true });
  assert.deepEqual(r.videoIds.sort(), [inc.id, err.id].sort());
  const statuses = await m.prisma.videoAnalysis.findMany({ select: { videoId: true, status: true } });
  assert.deepEqual(
    Object.fromEntries(statuses.map((s) => [s.videoId, s.status])),
    { [ok.id]: 'LISTO', [inc.id]: 'PENDIENTE', [err.id]: 'PENDIENTE' },
  );
  // Reintentar dos veces seguidas no duplica: el segundo no encuentra nada en INCOMPLETO/ERROR
  assert.equal((await m.enqueue.enqueueAnalyses({ method: 'mock_fixtures', mock: true, retry: true })).enqueued, 0);
});

test('modo live: lo analizado con fixtures se vuelve a encolar; lo analizado con Claude no', { skip }, async () => {
  const [a, b] = [await makeVideo(9), await makeVideo(10)];
  await enqueuePending();
  await run(a.id, scripted([VALID()]));
  await run(b.id, scripted([VALID()]));
  await m.prisma.videoAnalysis.update({ where: { videoId: b.id }, data: { method: 'claude_web_fetch' } });
  const r = await m.enqueue.enqueueAnalyses({ method: 'claude_web_fetch', mock: false });
  assert.deepEqual(r.videoIds, [a.id]);
});

test('sincronizar dos veces no duplica trabajos en la cola', { skip }, async () => {
  const { AirtableClient } = m.client;
  const records = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `rec${i}`,
      fields: {
        ID_Video: `70${i}`,
        'Video Link': `https://www.tiktok.com/@c/video/70${i}`,
        Username: 'c',
        Views: 100 + i,
      },
    }));
  let own = records(120);
  const fetchFn = async (raw: string) => {
    const url = new URL(raw);
    if (url.pathname.startsWith('/v0/meta/')) return Response.json({ tables: m.fixtures.realSchema() });
    const table = decodeURIComponent(url.pathname.split('/')[3]);
    const all = table === 'Video Tracking' ? own : [];
    const start = Number(url.searchParams.get('offset') ?? 0);
    const end = Math.min(start + 100, all.length);
    return Response.json({ records: all.slice(start, end), ...(end < all.length ? { offset: String(end) } : {}) });
  };
  const syncAndEnqueue = async () => {
    const report = await m.sync.syncAirtable({
      client: new AirtableClient('tok', 'app', fetchFn, 1),
      mapping: m.mapping.loadMapping(),
      settings: m.fixtures.settings,
      store: m.store.prismaVideoStore,
    });
    return { report, enq: await enqueuePending() };
  };

  const first = await syncAndEnqueue();
  assert.equal(first.report.created, 120);
  assert.equal(first.enq.enqueued, 120);
  const second = await syncAndEnqueue();
  assert.equal(second.report.created, 0);
  assert.equal(second.enq.enqueued, 0, 'la segunda sincronización no encola nada');
  assert.equal(await m.prisma.job.count({ where: { type: 'analyze_video' } }), 120);

  // Un video nuevo en Airtable: solo ese se encola
  own = records(121);
  const third = await syncAndEnqueue();
  assert.equal(third.report.created, 1);
  assert.equal(third.enq.enqueued, 1);
  assert.equal(await m.prisma.job.count({ where: { type: 'analyze_video' } }), 121);
});
