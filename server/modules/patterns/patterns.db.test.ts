import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

// Pruebas con Postgres real de la biblioteca de patrones: selección de videos, versiones y trabajo de la cola.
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
  selection: typeof import('./selection.js');
  service: typeof import('./service.js');
  job: typeof import('./job.js');
  generator: typeof import('./generator.js');
  analyzer: typeof import('../analysis/analyzer.js');
  mock: typeof import('../analysis/mockAnalyzer.js');
};
let m: Mods;

before(async () => {
  if (skip) return;
  m = {
    prisma: (await import('../../db.js')).prisma,
    selection: await import('./selection.js'),
    service: await import('./service.js'),
    job: await import('./job.js'),
    generator: await import('./generator.js'),
    analyzer: await import('../analysis/analyzer.js'),
    mock: await import('../analysis/mockAnalyzer.js'),
  };
});

beforeEach(async () => {
  if (skip) return;
  await m.prisma.$executeRawUnsafe(
    'TRUNCATE "Job", "ApiCall", "PatternLibrary", "VideoAnalysis", "VideoSource", "Video" CASCADE',
  );
});

after(async () => {
  if (!skip) await m.prisma.$disconnect();
});

type Status = 'LISTO' | 'INCOMPLETO' | 'ERROR' | 'PENDIENTE';

/** Crea un video con su análisis (el JSON real de un fixture) y su fuente. */
async function makeVideo(n: number, opts: { status?: Status; kind?: 'PROPIA' | 'EXTERNA'; account?: string } = {}) {
  const fixtures = m.mock.loadFixtures().filter((f) => !f.includes('SIMULADO'));
  const data = JSON.parse(fixtures[n % fixtures.length]);
  return m.prisma.video.create({
    data: {
      dedupeKey: `tiktok:${n}`,
      url: `https://www.tiktok.com/@c/video/${n}`,
      platform: 'TIKTOK',
      account: opts.account ?? `cuenta${n % 3}`,
      views: 1000 + n,
      sources: {
        create: { kind: opts.kind ?? 'PROPIA', airtableTable: 't', airtableRecordId: `rec${n}` },
      },
      analysis: {
        create: {
          status: opts.status ?? 'LISTO',
          method: 'mock_fixtures',
          data,
          hookType: data.tipo_hook,
          tropes: data.tropes,
        },
      },
    },
  });
}

const generator = () => m.generator.createMockPatternGenerator({ delayMs: 0 });

async function runAll() {
  const jobs = await m.prisma.job.findMany({ where: { type: 'build_pattern_library', status: 'PENDIENTE' } });
  for (const j of jobs) {
    await m.job.runPatternJob(j.payload as { libraryId: string }, { attempts: 1, maxAttempts: 3 }, generator()).catch(() => {});
    await m.prisma.job.update({ where: { id: j.id }, data: { status: 'LISTO' } });
  }
}

test('selección: solo entran análisis LISTO (nunca incompletos, con error ni pendientes)', { skip }, async () => {
  for (let i = 0; i < 6; i++) await makeVideo(i);
  await makeVideo(10, { status: 'INCOMPLETO' });
  await makeVideo(11, { status: 'ERROR' });
  await makeVideo(12, { status: 'PENDIENTE' });
  const { videos, matched } = await m.selection.selectReferenceVideos({});
  assert.equal(matched, 6);
  assert.ok(videos.every((v) => Number(v.url.split('/').pop()) < 10));
});

test('selección: filtra por fuente, cuenta, tipo de hook, tropes y respeta el tope (más views primero)', { skip }, async () => {
  for (let i = 0; i < 6; i++) await makeVideo(i, { kind: i < 4 ? 'PROPIA' : 'EXTERNA' });
  const s = m.selection.selectReferenceVideos;
  assert.equal((await s({ fuentes: 'propia' })).matched, 4);
  assert.equal((await s({ fuentes: 'externa' })).matched, 2);
  assert.equal((await s({ cuentas: ['@cuenta0'] })).matched, 2);
  assert.equal((await s({ tiposHook: ['trope reveal'] })).videos.every((v) => v.analysis.tipo_hook === 'trope reveal'), true);
  assert.ok((await s({ tropes: ['fake dating'] })).videos.every((v) => v.analysis.tropes.some((t) => t.includes('fake dating'))));
  const top = await s({ maxVideos: 2 });
  assert.equal(top.videos.length, 2);
  assert.equal(top.matched, 6);
  assert.deepEqual(top.videos.map((v) => v.views), [1005, 1004]);
});

test('con menos de 10 videos listos no se crea la biblioteca', { skip }, async () => {
  for (let i = 0; i < 9; i++) await makeVideo(i);
  await assert.rejects(m.service.createLibrary({ filters: {} }), m.service.PatternRequestError);
  assert.equal(await m.prisma.patternLibrary.count(), 0);
});

test('crear → versión 1 PENDIENTE con su trabajo; la cola la deja LISTO con evidencia real y llamada registrada', { skip }, async () => {
  for (let i = 0; i < 14; i++) await makeVideo(i, { kind: i % 2 ? 'EXTERNA' : 'PROPIA' });
  await makeVideo(20, { status: 'INCOMPLETO' });
  const lib = await m.service.createLibrary({ filters: { fuentes: 'ambas' } });
  assert.equal(lib.version, 1);
  assert.equal(lib.status, 'PENDIENTE');
  assert.equal(lib.videos, 14);
  assert.equal(await m.prisma.job.count({ where: { type: 'build_pattern_library' } }), 1);

  await runAll();
  const done = (await m.service.getLibrary(lib.id))!;
  assert.equal(done.status, 'LISTO');
  assert.ok(done.data!.patrones.length >= 5);
  const ids = new Set((await m.prisma.patternLibrary.findUniqueOrThrow({ where: { id: lib.id } })).videoIds);
  for (const p of done.data!.patrones) {
    for (const e of p.evidencia) {
      assert.ok(ids.has(e.video_id), 'la evidencia solo cita videos enviados');
      assert.ok(['propia', 'externa'].includes(e.fuente));
    }
  }
  const incompleto = await m.prisma.video.findFirstOrThrow({ where: { dedupeKey: 'tiktok:20' } });
  assert.ok(!ids.has(incompleto.id), 'el incompleto no se envía');
  assert.equal(await m.prisma.apiCall.count({ where: { purpose: 'patrones', mock: true, patternLibraryId: lib.id } }), 1);
});

test('regenerar crea la versión 2 y la versión 1 queda intacta', { skip }, async () => {
  for (let i = 0; i < 12; i++) await makeVideo(i);
  const v1 = await m.service.createLibrary({ filters: { maxVideos: 10 } });
  await runAll();
  const before = await m.prisma.patternLibrary.findUniqueOrThrow({ where: { id: v1.id } });
  const v2 = await m.service.regenerateLibrary(v1.id);
  assert.equal(v2.version, 2);
  assert.deepEqual(v2.filters, v1.filters);
  await runAll();
  const after = await m.prisma.patternLibrary.findUniqueOrThrow({ where: { id: v1.id } });
  assert.deepEqual(after.data, before.data);
  assert.equal((await m.service.listLibraries()).length, 2);
});

test('una versión LISTO no se vuelve a generar aunque su trabajo corra otra vez', { skip }, async () => {
  for (let i = 0; i < 10; i++) await makeVideo(i);
  const lib = await m.service.createLibrary({ filters: {} });
  const first = await m.job.runPatternJob({ libraryId: lib.id }, { attempts: 1, maxAttempts: 3 }, generator());
  assert.equal((first as { status: string }).status, 'LISTO');
  const again = await m.job.runPatternJob({ libraryId: lib.id }, { attempts: 1, maxAttempts: 3 }, generator());
  assert.ok('skipped' in again);
  assert.equal(await m.prisma.apiCall.count({ where: { patternLibraryId: lib.id } }), 1);
});

test('respuesta inválida 3 veces → versión en ERROR con el motivo y 3 llamadas registradas', { skip }, async () => {
  for (let i = 0; i < 10; i++) await makeVideo(i);
  const lib = await m.service.createLibrary({ filters: {} });
  const bad = m.generator.createMockPatternGenerator({ fixtures: ['esto no es json'], delayMs: 0 });
  await assert.rejects(m.job.runPatternJob({ libraryId: lib.id }, { attempts: 1, maxAttempts: 3 }, bad));
  const saved = await m.prisma.patternLibrary.findUniqueOrThrow({ where: { id: lib.id } });
  assert.equal(saved.status, 'ERROR');
  assert.match(saved.error!, /3 intentos/);
  assert.equal(await m.prisma.apiCall.count({ where: { patternLibraryId: lib.id, ok: false } }), 3);
});
