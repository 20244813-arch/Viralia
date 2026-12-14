import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';

// Pruebas con Postgres real del análisis de libro: subida del manuscrito, trabajo de la cola
// (biblioteca → pasada 1 → pasada 2 → validación → supervisión de Gemini), reintentos y resultados guardados.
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
  service: typeof import('./service.js');
  job: typeof import('./job.js');
  generator: typeof import('./generator.js');
  patterns: typeof import('../patterns/generator.js');
  review: typeof import('../review/generator.js');
  analyzer: typeof import('../analysis/analyzer.js');
  mock: typeof import('../analysis/mockAnalyzer.js');
};
let m: Mods;

before(async () => {
  if (skip) return;
  m = {
    prisma: (await import('../../db.js')).prisma,
    service: await import('./service.js'),
    job: await import('./job.js'),
    generator: await import('./generator.js'),
    patterns: await import('../patterns/generator.js'),
    review: await import('../review/generator.js'),
    analyzer: await import('../analysis/analyzer.js'),
    mock: await import('../analysis/mockAnalyzer.js'),
  };
});

beforeEach(async () => {
  if (skip) return;
  await m.prisma.$executeRawUnsafe(
    'TRUNCATE "Job", "ApiCall", "Candidate", "Passage", "BookAnalysis", "Book", "PatternLibrary", "StyleGuide", "VideoAnalysis", "VideoSource", "Video" CASCADE',
  );
});

after(async () => {
  if (!skip) await m.prisma.$disconnect();
});

type FixturePassage = {
  rank: number;
  pasaje_completo: string;
  hooks: { proof: { url: string }[] }[];
  es_spoiler_final?: boolean;
};
const fixture = () => JSON.parse(m.generator.loadHooksFixtures()[0]) as { pasajes: FixturePassage[] };

/** Videos con análisis listo; los primeros llevan las URLs que cita el proof del fixture (para que existan en la base). */
async function makeVideos(n: number) {
  const proofUrls = [...new Set(fixture().pasajes.flatMap((p) => p.hooks.flatMap((h) => h.proof.map((x) => x.url))))];
  const fixtures = m.mock.loadFixtures().filter((f) => !f.includes('SIMULADO'));
  for (let i = 0; i < n; i++) {
    const url = proofUrls[i] ?? `https://www.tiktok.com/@c/video/${900 + i}`;
    const id = url.match(/video\/(\d+)/)![1];
    const data = JSON.parse(fixtures[i % fixtures.length]);
    await m.prisma.video.create({
      data: {
        dedupeKey: `tiktok:${id}`,
        url,
        platform: 'TIKTOK',
        account: 'thefantasyverse2',
        views: 1000 + i,
        sources: { create: { kind: 'PROPIA', airtableTable: 't', airtableRecordId: `rec${i}` } },
        analysis: { create: { status: 'LISTO', method: 'mock_fixtures', data, hookType: data.tipo_hook, tropes: data.tropes } },
      },
    });
  }
}

async function makeLibrary() {
  const data = JSON.parse(m.patterns.loadPatternFixtures()[0]);
  return m.prisma.patternLibrary.create({
    data: { version: 1, status: 'LISTO', filters: {}, videoIds: [], method: 'mock_fixtures', data },
  });
}

/** Un "manuscrito" hecho con los pasajes del fixture, un capítulo cada uno, con relleno entre medio. */
async function makeBook() {
  const filler = Array.from({ length: 900 }, (_, i) => `word${i % 70}`).join(' ');
  const chapters = fixture().pasajes.map((p, i) => `${i + 1}\n${filler}\n${p.pasaje_completo}\n${filler}`);
  const text = ['Contents', 'Chapter 1', 'Chapter 2', '', ...chapters].join('\n');
  const { detectChapters, estimatePages } = await import('./extract.js');
  return m.prisma.book.create({
    data: {
      title: 'Mafia King (prueba)',
      manuscriptText: text,
      structure: { chapters: detectChapters(text), pages: estimatePages(text), pagesEstimated: true, words: 0 } as object,
      sourceFormat: 'docx',
    },
  });
}

const deps = (over: Partial<import('./job.js').BookJobDeps> = {}) => ({
  generator: m.generator.createMockBookGenerator({ delayMs: 0 }),
  patternGenerator: m.patterns.createMockPatternGenerator({ delayMs: 0 }),
  reviewGenerator: m.review.createMockReviewGenerator({ delayMs: 0 }),
  ...over,
});

/** Corre los trabajos pendientes del análisis como lo haría la cola (sin esperar los reintentos). */
async function runJobs(d = deps(), attempts = 1) {
  const jobs = await m.prisma.job.findMany({ where: { type: 'book_analysis', status: 'PENDIENTE' } });
  for (const j of jobs) {
    try {
      await m.job.runBookAnalysisJob(j.payload as { analysisId: string }, { attempts, maxAttempts: 3 }, d);
      await m.prisma.job.update({ where: { id: j.id }, data: { status: 'LISTO' } });
    } catch {
      // un error temporal deja el trabajo pendiente para el siguiente intento
    }
  }
}

test('subir un PDF: se guarda solo el texto con sus páginas; el archivo no', { skip }, async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let p = 0; p < 3; p++) {
    const page = pdf.addPage([800, 1000]);
    for (let i = 0; i < 40; i++) page.drawText(`Page ${p + 1} line ${i} with some words of the novel`, { x: 20, y: 970 - i * 22, size: 9, font });
  }
  const bytes = Buffer.from(await pdf.save());
  const book = await m.service.uploadBook({ fileName: 'OceanofPDF.com_Mi_Libro_-_Autora.pdf', dataBase64: bytes.toString('base64') });
  assert.equal(book.title, 'Mi Libro - Autora');
  assert.equal(book.format, 'pdf');
  assert.equal(book.pages, 3);
  assert.equal(book.pagesEstimated, false);
  const row = await m.prisma.book.findUniqueOrThrow({ where: { id: book.id } });
  assert.match(row.manuscriptText, /Page 2 line 5/);
  assert.equal(JSON.stringify(row).includes(bytes.toString('base64').slice(0, 200)), false);

  await assert.rejects(m.service.uploadBook({ fileName: 'notas.txt', dataBase64: Buffer.from('hola').toString('base64') }), /PDF, DOCX o DOC/);
});

test('análisis completo (mock): pasada 1 por bloques → pasada 2 → validación; todo guardado y en OK', { skip }, async () => {
  await makeVideos(12);
  const lib = await makeLibrary();
  const book = await makeBook();
  const created = await m.service.createAnalysis({ bookId: book.id });
  assert.equal(created.status, 'PENDIENTE');
  assert.equal(created.library?.id, lib.id, 'por defecto, la última biblioteca lista');
  assert.equal(created.params.nVariaciones, 4);
  assert.equal(created.params.nPasajes, null);
  assert.equal(created.params.spoilers, false);

  await runJobs();
  const a = (await m.service.getAnalysis(created.id))!;
  assert.equal(a.status, 'LISTO', a.error ?? '');
  assert.deepEqual(a.progress.steps, {
    extraccion: 'listo',
    biblioteca: 'omitido',
    pasada1: 'listo',
    pasada2: 'listo',
    validacion: 'listo',
    supervision: 'listo',
  });
  assert.ok(a.progress.bloques.total >= 1);
  assert.equal(a.progress.bloques.hechos, a.progress.bloques.total);
  assert.ok(a.progress.candidatos >= 10);

  assert.equal(a.passages.length, 10);
  assert.deepEqual(a.passages.map((p) => p.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  for (const p of a.passages) {
    assert.equal(p.checks.pasaje.ok, true, `pasaje ${p.rank}`);
    assert.equal(p.checks.frase.ok, true, `frase ${p.rank}`);
    // El cuerpo puede citar diálogos de fuera del pasaje: este manuscrito de prueba solo tiene los pasajes,
    // así que aquí solo se comprueba que se validaron (contra el libro real se comprueba en la entrega de la fase)
    assert.ok(p.checks.cuerpo.length > 0, `cuerpo ${p.rank}`);
    assert.equal(p.hooks.length, 1);
    assert.ok(p.hooks[0].variaciones.length >= 3);
    assert.ok(p.hooks[0].proof.every((x) => x.valid && x.video_id), `proof ${p.rank}`);
  }
  assert.deepEqual(a.checks!.citas.pasaje, [10, 10]);
  assert.deepEqual(a.checks!.citas.frase, [10, 10]);
  assert.equal(a.checks!.proof[0], a.checks!.proof[1]);

  const calls = await m.prisma.apiCall.groupBy({ by: ['purpose'], where: { bookAnalysisId: a.id }, _count: { _all: true } });
  const byPurpose = Object.fromEntries(calls.map((c) => [c.purpose, c._count._all]));
  assert.equal(byPurpose.pasada1, a.progress.bloques.total);
  assert.equal(byPurpose.hooks, 1);
  assert.equal(byPurpose.supervisor, 1);

  // Revisión de Gemini (fixture): guardada en el análisis y en cada hook
  assert.equal(a.review?.status, 'ok');
  assert.equal(a.review?.revisados, 10);
  assert.ok(a.review?.comentario_general);
  assert.equal(await m.prisma.review.count(), 10);
  const r1 = a.passages[0].hooks[0].review!;
  assert.deepEqual(
    { score: r1.score, proofValid: r1.proofValid, faithful: r1.faithful, followsGuide: r1.followsGuide, bestOption: r1.bestOption },
    { score: 7, proofValid: true, faithful: true, followsGuide: false, bestOption: 4 },
  );
  assert.ok(r1.notes.length > 0);
  // El puntaje queda listo para Airtable ("Puntaje Gemini", fase 8)
  const row = await m.prisma.review.findFirstOrThrow({ where: { hookId: a.passages[0].hooks[0].id } });
  assert.equal(row.score, 7);
  assert.equal(row.bestVariation, 'v4');
  assert.ok(await m.prisma.apiCall.count({ where: { bookAnalysisId: a.id, mock: true } }));
});

test('"nueva biblioteca": se genera dentro del análisis, ligada a él', { skip }, async () => {
  await makeVideos(12);
  const book = await makeBook();
  const created = await m.service.createAnalysis({ bookId: book.id, newLibraryFilters: { fuentes: 'propia' }, nPasajes: 3 });
  const lib = await m.prisma.patternLibrary.findUniqueOrThrow({ where: { id: created.library!.id } });
  assert.equal(lib.analysisId, created.id);
  assert.equal(lib.status, 'PENDIENTE');
  assert.equal(await m.prisma.job.count({ where: { type: 'build_pattern_library' } }), 0, 'no se encola aparte');

  await runJobs();
  const a = (await m.service.getAnalysis(created.id))!;
  assert.equal(a.status, 'LISTO', a.error ?? '');
  assert.equal(a.progress.steps.biblioteca, 'listo');
  assert.equal((await m.prisma.patternLibrary.findUniqueOrThrow({ where: { id: lib.id } })).status, 'LISTO');
  assert.equal(a.passages.length, 3, 'se pidieron 3 pasajes');
  assert.equal(a.checks!.sobrantes, 7);
});

test('con spoilers desactivados, los pasajes de spoiler del final no aparecen; con spoilers, sí', { skip }, async () => {
  await makeVideos(12);
  await makeLibrary();
  const book = await makeBook();
  const fx = fixture();
  fx.pasajes[1].es_spoiler_final = true;
  const d = deps({ generator: m.generator.createMockBookGenerator({ delayMs: 0, fixtures: [JSON.stringify(fx)] }) });

  const off = await m.service.createAnalysis({ bookId: book.id, spoilers: false });
  const on = await m.service.createAnalysis({ bookId: book.id, spoilers: true });
  await runJobs(d);
  const a = (await m.service.getAnalysis(off.id))!;
  assert.equal(a.passages.length, 9);
  assert.ok(!a.passages.some((p) => p.rank === 2));
  assert.deepEqual(a.checks!.spoilersDescartados.map((s) => s.rank), [2]);
  assert.equal((await m.service.getAnalysis(on.id))!.passages.length, 10);
});

test('error temporal en la pasada 2: vuelve a pendiente y al reintentar NO repite los bloques de la pasada 1', { skip }, async () => {
  await makeVideos(12);
  await makeLibrary();
  const book = await makeBook();
  const created = await m.service.createAnalysis({ bookId: book.id });
  const base = m.generator.createMockBookGenerator({ delayMs: 0 });
  let fail = true;
  const flaky = {
    ...base,
    async call(req: import('./generator.js').BookCall, attempt: number) {
      if (req.kind === 'pasada2' && fail) throw new m.analyzer.TemporaryAnalysisError('límite de uso (simulado)');
      return base.call(req, attempt);
    },
  };
  await runJobs(deps({ generator: flaky }), 1);
  let row = await m.prisma.bookAnalysis.findUniqueOrThrow({ where: { id: created.id } });
  assert.equal(row.status, 'PENDIENTE');
  assert.match(row.error!, /Reintento programado/);
  const pass1 = await m.prisma.apiCall.count({ where: { bookAnalysisId: created.id, purpose: 'pasada1' } });
  assert.ok(pass1 >= 1);

  fail = false;
  await runJobs(deps({ generator: flaky }), 2);
  row = await m.prisma.bookAnalysis.findUniqueOrThrow({ where: { id: created.id } });
  assert.equal(row.status, 'LISTO');
  assert.equal(await m.prisma.apiCall.count({ where: { bookAnalysisId: created.id, purpose: 'pasada1' } }), pass1);
  assert.equal(await m.prisma.candidate.count({ where: { analysisId: created.id } }), (await m.prisma.candidate.findMany({ where: { analysisId: created.id } })).length);
});

test('respuesta inválida en la pasada 2 en todos los intentos: ERROR con el motivo y el paso marcado', { skip }, async () => {
  await makeVideos(12);
  await makeLibrary();
  const book = await makeBook();
  const created = await m.service.createAnalysis({ bookId: book.id });
  const base = m.generator.createMockBookGenerator({ delayMs: 0 });
  const broken = {
    ...base,
    async call(req: import('./generator.js').BookCall, attempt: number) {
      if (req.kind === 'pasada2') return { text: '{"pasajes": []}', model: 'x', usage: m.analyzer.ZERO_USAGE };
      return base.call(req, attempt);
    },
  };
  await runJobs(deps({ generator: broken }));
  const a = (await m.service.getAnalysis(created.id))!;
  assert.equal(a.status, 'ERROR');
  assert.match(a.error!, /3 intentos/);
  assert.equal(a.progress.steps.pasada2, 'error');
  assert.equal(await m.prisma.apiCall.count({ where: { bookAnalysisId: created.id, purpose: 'hooks', ok: false } }), 3);
});

test('parámetros: sin biblioteca lista, libro inexistente o variaciones fuera de 3–5 se rechazan con un mensaje claro', { skip }, async () => {
  const book = await makeBook();
  await assert.rejects(m.service.createAnalysis({ bookId: book.id }), /No hay ninguna biblioteca/);
  await makeLibrary();
  await assert.rejects(m.service.createAnalysis({ bookId: 'nope' }), /no existe/);
  await assert.rejects(m.service.createAnalysis({ bookId: book.id, nVariaciones: 7 }), m.service.BookRequestError);
  await assert.rejects(m.service.createAnalysis({ bookId: book.id, newLibraryFilters: {} }), /se necesitan al menos 10/);
  assert.equal(await m.prisma.bookAnalysis.count(), 0);
});

test('al arrancar, un análisis interrumpido vuelve a pendiente', { skip }, async () => {
  const book = await makeBook();
  await m.prisma.bookAnalysis.create({ data: { bookId: book.id, params: {}, status: 'PROCESANDO' } });
  assert.equal(await m.job.recoverInterruptedBookAnalyses(), 1);
  assert.equal(await m.prisma.bookAnalysis.count({ where: { status: 'PENDIENTE' } }), 1);
});

test('supervisión: si Gemini falla o no hay revisor, el análisis queda LISTO con "sin revisión"', { skip }, async () => {
  await makeVideos(12);
  await makeLibrary();
  const book = await makeBook();

  // Gemini falla (error de la API)
  const failing = { method: 'gemini', model: 'gemini-x', mock: false, call: async () => { throw new Error('503 no disponible'); } };
  const a1 = await m.service.createAnalysis({ bookId: book.id });
  await runJobs(deps({ reviewGenerator: failing }));
  const d1 = (await m.service.getAnalysis(a1.id))!;
  assert.equal(d1.status, 'LISTO');
  assert.equal(d1.progress.steps.supervision, 'error');
  assert.equal(d1.review?.status, 'sin_revision');
  assert.match(d1.review?.error ?? '', /503/);
  assert.equal(d1.passages.length, 10, 'los resultados se muestran igual');
  assert.ok(d1.passages.every((p) => p.hooks.every((h) => h.review === null)));

  // Modo live sin GEMINI_API_KEY: no hay revisor
  const a2 = await m.service.createAnalysis({ bookId: book.id });
  await runJobs(deps({ reviewGenerator: null }));
  const d2 = (await m.service.getAnalysis(a2.id))!;
  assert.equal(d2.status, 'LISTO');
  assert.equal(d2.review?.status, 'sin_revision');
  assert.match(d2.review?.error ?? '', /GEMINI_API_KEY/);

  // JSON inválido en todos los intentos
  const a3 = await m.service.createAnalysis({ bookId: book.id });
  await runJobs(deps({ reviewGenerator: m.review.createMockReviewGenerator({ fixtures: ['no es json'], delayMs: 0 }) }));
  const d3 = (await m.service.getAnalysis(a3.id))!;
  assert.equal(d3.status, 'LISTO');
  assert.equal(d3.review?.status, 'sin_revision');
  assert.equal(await m.prisma.apiCall.count({ where: { bookAnalysisId: a3.id, purpose: 'supervisor', ok: false } }), 3);
});

test('supervisión: al retomar un análisis ya validado, solo se repite la revisión', { skip }, async () => {
  await makeVideos(12);
  await makeLibrary();
  const book = await makeBook();
  const created = await m.service.createAnalysis({ bookId: book.id });
  await runJobs();
  const before = await m.prisma.passage.findMany({ where: { analysisId: created.id }, select: { id: true } });
  // Simula un reinicio durante la supervisión
  const row = await m.prisma.bookAnalysis.findUniqueOrThrow({ where: { id: created.id } });
  const progress = row.progress as { steps: Record<string, string> };
  progress.steps.supervision = 'en_curso';
  await m.prisma.bookAnalysis.update({ where: { id: created.id }, data: { status: 'PENDIENTE', progress, review: undefined } });
  await m.prisma.job.create({ data: { type: 'book_analysis', payload: { analysisId: created.id } } });
  await runJobs();
  const a = (await m.service.getAnalysis(created.id))!;
  assert.equal(a.status, 'LISTO');
  assert.equal(a.progress.steps.supervision, 'listo');
  const afterIds = await m.prisma.passage.findMany({ where: { analysisId: created.id }, select: { id: true } });
  assert.deepEqual(afterIds, before, 'los pasajes no se rehicieron');
  assert.equal(await m.prisma.apiCall.count({ where: { bookAnalysisId: created.id, purpose: 'hooks' } }), 1);
  assert.equal(await m.prisma.review.count(), 10, 'la revisión se reemplazó, no se duplicó');
});
