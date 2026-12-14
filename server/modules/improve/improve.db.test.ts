import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Pruebas con Postgres real del chat de mejora, el historial de versiones, la versión FINAL y su envío
// a "Hooks virales" con Airtable SIMULADO (nunca se llama a la API real).
// Solo corren con TEST_DATABASE_URL (npm run test:db, base aparte viralia_test).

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
  generator: typeof import('./generator.js');
  review: typeof import('../review/generator.js');
  client: typeof import('../airtable/client.js');
  mapping: typeof import('../airtable/mapping.js');
  fixtures: typeof import('../airtable/fixtures.js');
};
let m: Mods;

before(async () => {
  if (skip) return;
  m = {
    prisma: (await import('../../db.js')).prisma,
    service: await import('./service.js'),
    generator: await import('./generator.js'),
    review: await import('../review/generator.js'),
    client: await import('../airtable/client.js'),
    mapping: await import('../airtable/mapping.js'),
    fixtures: await import('../airtable/fixtures.js'),
  };
});

beforeEach(async () => {
  if (skip) return;
  await m.prisma.$executeRawUnsafe('TRUNCATE "Job", "ApiCall", "Book", "PatternLibrary", "StyleGuide" CASCADE');
});

after(async () => {
  if (!skip) await m.prisma.$disconnect();
});

const hooksFixture = () =>
  JSON.parse(readFileSync('fixtures/hooks/mafia_king.json', 'utf8')) as {
    pasajes: {
      rank: number;
      titulo: string;
      capitulo: string;
      paginas: string;
      pasaje_completo: string;
      frase_para_pantalla: string;
      cuerpo: string;
      hooks: { hook_id: string; hook: string; variaciones: string[]; why_this_hook: string; proof: unknown[]; formato_sugerido: string }[];
    }[];
  };

/** Un análisis guardado con el pasaje `rank` del fixture (el #1 es el del fixture de mejora). */
async function makeHook(rank = 1, withReview = true) {
  const p = hooksFixture().pasajes.find((x) => x.rank === rank)!;
  const h = p.hooks[0];
  const book = await m.prisma.book.create({
    data: { title: 'Libro de prueba', manuscriptText: p.pasaje_completo, structure: {}, sourceFormat: 'docx' },
  });
  const analysis = await m.prisma.bookAnalysis.create({ data: { bookId: book.id, params: {}, status: 'LISTO' } });
  const proof = [
    { patron: 'X', cuenta: 'thornsandtomes7', fuente: 'propia', plataforma: 'TikTok', views: 217243, url: 'https://www.tiktok.com/@thornsandtomes7/video/1', hook_original: 'h', conexion: 'c', video_id: 'v1', valid: true },
  ];
  const passage = await m.prisma.passage.create({
    data: {
      analysisId: analysis.id,
      rank,
      title: p.titulo,
      chapter: '3',
      pages: '45-47',
      fullText: p.pasaje_completo,
      screenQuote: p.frase_para_pantalla,
      body: p.cuerpo,
      sceneSummary: '',
      tropes: [],
      risk: 'ninguno',
      hooks: {
        create: {
          hookKey: h.hook_id,
          text: h.hook,
          angle: '',
          hookType: '',
          why: h.why_this_hook,
          proof,
          suggestedFormat: h.formato_sugerido,
          variations: { create: h.variaciones.map((text, i) => ({ position: i + 1, text })) },
        },
      },
    },
    include: { hooks: true },
  });
  const hook = passage.hooks[0];
  if (withReview) {
    await m.prisma.review.create({
      data: { hookId: hook.id, score: 7, proofValid: true, faithful: true, followsGuide: false, notes: 'n', bestVariation: 'v4', bestOption: 4 },
    });
  }
  return { hook, passage, analysis };
}

/** Airtable simulado: guarda cada pedido y responde lo que diga `reply`. */
function fakeAirtable(reply: (req: { method: string; url: string; body: { fields: Record<string, unknown> } }) => Response | null = () => null) {
  const calls: { method: string; url: string; body: { fields: Record<string, unknown> } }[] = [];
  let n = 0;
  const fetchFn = async (url: string, init: { method?: string; body?: string }) => {
    const req = { method: init.method ?? 'GET', url, body: init.body ? JSON.parse(init.body) : { fields: {} } };
    calls.push(req);
    const custom = reply(req);
    if (custom) return custom;
    const id = req.method === 'POST' ? `recPRUEBA${++n}` : decodeURIComponent(url.split('/').at(-1)!);
    return new Response(JSON.stringify({ id, fields: req.body.fields }), { status: 200 });
  };
  return { calls, client: new m.client.AirtableClient('tok', 'appTEST', fetchFn, 1) };
}

const hooksTable = (withBody: boolean) => {
  const t = m.fixtures.realSchema().find((x) => x.name === 'Hooks virales')!;
  if (!withBody) t.fields = t.fields.filter((x) => x.name !== 'Body');
  return t;
};

const deps = (client: import('../airtable/client.js').AirtableClient | null, opts: { withBody?: boolean; schema?: boolean } = {}) => ({
  client,
  table: 'Hooks virales',
  mapping: () => m.mapping.loadMapping(),
  mock: false,
  schema: async () => (opts.schema === false ? null : hooksTable(opts.withBody ?? true)),
});

const chatGen = () => m.generator.createMockChatGenerator({ delayMs: 0 });

test('el chat guarda el historial y cada versión propuesta con su "que_cambio"', { skip }, async () => {
  const { hook } = await makeHook(1);
  const ws0 = await m.service.getWorkspace(hook.id);
  assert.deepEqual(
    ws0.versions.map((v) => v.label),
    ['Hook', 'Variación 1', 'Variación 2', 'Variación 3', 'Variación 4'],
  );
  assert.equal(ws0.versions[0].review?.score, 7, 'el hook y sus variaciones heredan la revisión de la fase 7');
  assert.equal(ws0.versions[0].reviewInherited, true);

  const base = ws0.versions[0];
  const ws1 = await m.service.sendChat(hook.id, { message: 'Prueba con When she', versionId: base.id }, chatGen());
  const chat1 = ws1.versions.filter((v) => v.origin === 'CHAT');
  assert.equal(chat1.length, 4);
  assert.ok(chat1.every((v) => v.note && v.note.length > 10), 'cada versión con su que_cambio');
  assert.deepEqual(
    chat1.map((v) => v.ownBody !== null),
    [true, false, true, false],
    'cuerpo propio solo si el chat lo cambió',
  );
  assert.equal(chat1[1].body, ws1.passage.cuerpo, 'sin cuerpo propio va el del pasaje');
  assert.deepEqual(
    ws1.messages.map((x) => x.role),
    ['user', 'assistant'],
  );
  assert.equal(ws1.messages[0].basedOnId, base.id);
  assert.deepEqual(ws1.messages[1].versionIds, chat1.map((v) => v.id));

  const ws2 = await m.service.sendChat(hook.id, { message: 'Más corto', versionId: chat1[0].id }, chatGen());
  assert.equal(ws2.versions.filter((v) => v.origin === 'CHAT').length, 7);
  assert.equal(ws2.messages.length, 4);
  assert.equal(ws2.pendingRetry, false);
  // Una versión sin cuerpo nuevo, pedida sobre una con cuerpo propio, conserva ese cuerpo
  const fromChat1 = ws2.versions.filter((v) => v.origin === 'CHAT').slice(4);
  assert.equal(fromChat1[0].ownBody, chat1[0].ownBody);
  assert.equal(await m.prisma.apiCall.count({ where: { purpose: 'mejora', ok: true } }), 2);

  // Historial completo guardado en la base
  assert.equal(await m.prisma.chatMessage.count({ where: { hookId: hook.id } }), 4);
  assert.ok((await m.prisma.chatMessage.findFirstOrThrow({ where: { role: 'assistant' } })).raw);
});

test('JSON inválido: se reintenta, luego da error sin perder el historial; "Reintentar" no duplica el mensaje', { skip }, async () => {
  const { hook } = await makeHook(1);
  const ws = await m.service.getWorkspace(hook.id);
  let calls = 0;
  const broken = { method: 'x', model: 'm', mock: true, call: async () => ({ text: '{"mensaje": "hola", "versiones": [', model: 'm', usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }) };
  const counting = { ...broken, call: async () => (calls++, broken.call()) };
  await assert.rejects(m.service.sendChat(hook.id, { message: 'hazlo más corto', versionId: ws.versions[0].id }, counting), (err: unknown) => {
    assert.ok(err instanceof m.service.ImproveRequestError);
    assert.equal(err.status, 502);
    assert.match(err.message, /JSON inválido en 3 intentos.*Reintentar/);
    return true;
  });
  assert.equal(calls, 3);
  assert.equal(await m.prisma.apiCall.count({ where: { purpose: 'mejora', ok: false } }), 3);

  const after = await m.service.getWorkspace(hook.id);
  assert.deepEqual(
    after.messages.map((x) => [x.role, x.content]),
    [['user', 'hazlo más corto']],
    'el mensaje del usuario quedó guardado',
  );
  assert.equal(after.pendingRetry, true);
  assert.equal(after.versions.filter((v) => v.origin === 'CHAT').length, 0);

  // Reintentar (sin mensaje nuevo) con el generador que sí responde
  const retried = await m.service.sendChat(hook.id, { versionId: ws.versions[0].id }, chatGen());
  assert.deepEqual(
    retried.messages.map((x) => x.role),
    ['user', 'assistant'],
  );
  assert.equal(retried.pendingRetry, false);
  await assert.rejects(m.service.sendChat(hook.id, { versionId: ws.versions[0].id }, chatGen()), /Escribe qué quieres cambiar/);
});

test('marcar FINAL crea el registro con todos los campos mapeados y guarda su id', { skip }, async () => {
  const { hook, passage } = await makeHook(1);
  const ws = await m.service.getWorkspace(hook.id);
  const air = fakeAirtable();
  const v2 = ws.versions.find((v) => v.label === 'Variación 2')!;
  const done = await m.service.markFinal(v2.id, {}, deps(air.client));

  assert.equal(air.calls.length, 1);
  const { method, url, body } = air.calls[0];
  assert.equal(method, 'POST');
  assert.match(url, /\/appTEST\/Hooks%20virales$/);
  assert.deepEqual(body.fields, {
    'Hook final': v2.hook,
    Book: 'Libro de prueba',
    Chapter: '3',
    Pages: '45-47',
    Passage: passage.fullText,
    Phrase: passage.screenQuote,
    'Why this hook': hook.why,
    Proof: 'https://www.tiktok.com/@thornsandtomes7/video/1',
    'Proof account + views': '@thornsandtomes7 · 217,243 views',
    Source: 'Own',
    'Formato sugerido': hook.suggestedFormat,
    'Puntaje Gemini': 7,
    Body: passage.body,
  });
  assert.equal('Created' in body.fields, false);
  assert.equal(done.final?.versionId, v2.id);
  assert.equal(done.final?.airtable?.status, 'enviado');
  assert.equal(done.final?.airtable?.recordId, 'recPRUEBA1');
  assert.equal((await m.prisma.hook.findUniqueOrThrow({ where: { id: hook.id } })).airtableRecordId, 'recPRUEBA1');
});

test('cambiar la versión FINAL pide confirmación y actualiza el MISMO registro; solo hay una FINAL', { skip }, async () => {
  const { hook } = await makeHook(1);
  const ws = await m.service.getWorkspace(hook.id);
  const air = fakeAirtable();
  await m.service.markFinal(ws.versions[0].id, {}, deps(air.client));
  const chat = await m.service.sendChat(hook.id, { message: 'otra', versionId: ws.versions[0].id }, chatGen());
  const nueva = chat.versions.find((v) => v.origin === 'CHAT' && v.ownBody === null)!;

  await assert.rejects(m.service.markFinal(nueva.id, {}, deps(air.client)), /ya tiene una versión FINAL \(Hook\)\. Confirma/);
  const after = await m.service.markFinal(nueva.id, { replace: true }, deps(air.client));

  assert.deepEqual(
    air.calls.map((c) => c.method),
    ['POST', 'PATCH'],
  );
  assert.match(air.calls[1].url, /\/recPRUEBA1$/);
  assert.equal(air.calls[1].body.fields['Hook final'], nueva.hook);
  assert.equal(air.calls[1].body.fields['Puntaje Gemini'], null, 'una versión del chat sin revisión deja el puntaje vacío');
  assert.equal(after.final?.versionId, nueva.id);
  assert.equal(after.final?.airtable?.recordId, 'recPRUEBA1');
  assert.equal(await m.prisma.hookVersion.count({ where: { hookId: hook.id, isFinal: true } }), 1);

  // La base impide dos FINAL en el mismo hook aunque se intente por fuera del servicio
  await assert.rejects(m.prisma.hookVersion.updateMany({ where: { hookId: hook.id }, data: { isFinal: true } }));
});

test('si la tabla no tiene "Body", el resto del registro se envía igual y se avisa', { skip }, async () => {
  const { hook } = await makeHook(1);
  const ws = await m.service.getWorkspace(hook.id);

  // Con el esquema de la tabla: Body se filtra antes de enviar
  const air = fakeAirtable();
  const done = await m.service.markFinal(ws.versions[0].id, {}, deps(air.client, { withBody: false }));
  assert.equal('Body' in air.calls[0].body.fields, false);
  assert.equal(Object.keys(air.calls[0].body.fields).length, 12);
  assert.equal(done.final?.airtable?.status, 'enviado');
  assert.deepEqual(done.final?.airtable?.skipped, ['Body']);

  // Sin poder leer el esquema: Airtable rechaza el campo desconocido, se quita y se reintenta
  const { hook: h2 } = await makeHook(2);
  const ws2 = await m.service.getWorkspace(h2.id);
  const air2 = fakeAirtable((req) =>
    'Body' in req.body.fields
      ? new Response(JSON.stringify({ error: { type: 'UNKNOWN_FIELD_NAME', message: 'Unknown field name: "Body"' } }), { status: 422 })
      : null,
  );
  const done2 = await m.service.markFinal(ws2.versions[0].id, {}, deps(air2.client, { schema: false }));
  assert.equal(air2.calls.length, 2);
  assert.equal(done2.final?.airtable?.status, 'enviado');
  assert.deepEqual(done2.final?.airtable?.skipped, ['Body']);
});

test('si Airtable falla, la versión queda FINAL "pendiente de enviar" y "Reintentar envío" funciona', { skip }, async () => {
  const { hook } = await makeHook(1);
  const ws = await m.service.getWorkspace(hook.id);
  let down = true;
  const air = fakeAirtable(() => (down ? new Response('{}', { status: 503 }) : null));
  const failed = await m.service.markFinal(ws.versions[0].id, {}, deps(air.client));
  assert.equal(failed.final?.versionId, ws.versions[0].id, 'queda FINAL en Neon igual');
  assert.equal(failed.final?.airtable?.status, 'pendiente');
  assert.match(failed.final?.airtable?.error ?? '', /503/);
  assert.equal(failed.final?.airtable?.recordId, null);
  assert.equal(air.calls.length, 3, 'el cliente reintenta los 5xx antes de rendirse');

  down = false;
  const ok = await m.service.retryAirtable(hook.id, deps(air.client));
  assert.equal(ok.final?.airtable?.status, 'enviado');
  assert.equal(ok.final?.airtable?.recordId, 'recPRUEBA1');
  assert.equal(ok.final?.airtable?.error, null);

  // Sin permiso de escritura: "error" (no se arregla reintentando solo), también con botón de reintento
  const { hook: h2 } = await makeHook(2);
  const ws2 = await m.service.getWorkspace(h2.id);
  const denied = fakeAirtable(() => new Response(JSON.stringify({ error: { type: 'INVALID_PERMISSIONS' } }), { status: 403 }));
  const e = await m.service.markFinal(ws2.versions[0].id, {}, deps(denied.client));
  assert.equal(e.final?.airtable?.status, 'error');
  assert.match(e.final?.airtable?.error ?? '', /data\.records:write/);

  // Airtable sin configurar
  const { hook: h3 } = await makeHook(3);
  const ws3 = await m.service.getWorkspace(h3.id);
  const nc = await m.service.markFinal(ws3.versions[0].id, {}, deps(null));
  assert.equal(nc.final?.airtable?.status, 'error');
  assert.match(nc.final?.airtable?.error ?? '', /no está configurado/);
});

test('si el registro se borró a mano en Airtable, al actualizar se crea uno nuevo', { skip }, async () => {
  const { hook } = await makeHook(1);
  const ws = await m.service.getWorkspace(hook.id);
  const air = fakeAirtable((req) => (req.method === 'PATCH' ? new Response(JSON.stringify({ error: 'NOT_FOUND' }), { status: 404 }) : null));
  await m.service.markFinal(ws.versions[0].id, {}, deps(air.client));
  const again = await m.service.markFinal(ws.versions[1].id, { replace: true }, deps(air.client));
  assert.deepEqual(
    air.calls.map((c) => c.method),
    ['POST', 'PATCH', 'POST'],
  );
  assert.equal(again.final?.airtable?.recordId, 'recPRUEBA2');
});

test('"Pedir revisión a Gemini" revisa solo esa versión; si es la FINAL, actualiza el puntaje en Airtable', { skip }, async () => {
  const { hook } = await makeHook(1);
  const ws = await m.service.getWorkspace(hook.id);
  const chat = await m.service.sendChat(hook.id, { message: 'x', versionId: ws.versions[0].id }, chatGen());
  const v = chat.versions.find((x) => x.origin === 'CHAT')!;
  assert.equal(v.review, null, 'una versión del chat empieza sin revisar');

  const air = fakeAirtable();
  await m.service.markFinal(v.id, {}, deps(air.client));
  assert.equal(air.calls[0].body.fields['Puntaje Gemini'], undefined, 'al crear sin revisión, el puntaje no se envía');

  const reviewed = await m.service.reviewVersion(v.id, m.review.createMockReviewGenerator({ delayMs: 0 }), deps(air.client));
  const rv = reviewed.versions.find((x) => x.id === v.id)!;
  assert.equal(rv.review?.score, 7, 'en simulado, la revisión del fixture para ese pasaje');
  assert.equal(rv.reviewInherited, false);
  assert.equal(await m.prisma.review.count({ where: { versionId: v.id } }), 1);
  assert.equal(air.calls.at(-1)!.method, 'PATCH');
  assert.equal(air.calls.at(-1)!.body.fields['Puntaje Gemini'], 7);

  // Sin revisor (live sin GEMINI_API_KEY): error claro, nada guardado
  await assert.rejects(m.service.reviewVersion(v.id, null, deps(air.client)), /Sin revisión de Gemini: Falta GEMINI_API_KEY/);
  assert.equal(await m.prisma.review.count({ where: { versionId: v.id } }), 1);
});

test('el detalle del análisis muestra el FINAL y su estado de envío', { skip }, async () => {
  const { hook, analysis } = await makeHook(1);
  const ws = await m.service.getWorkspace(hook.id);
  await m.service.markFinal(ws.versions[2].id, {}, deps(fakeAirtable().client));
  const { getAnalysis } = await import('../books/service.js');
  const a = (await getAnalysis(analysis.id))!;
  const f = a.passages[0].hooks[0].final!;
  assert.equal(f.label, 'Variación 2');
  assert.equal(f.hook, ws.versions[2].hook);
  assert.equal(f.airtable?.status, 'enviado');
});
