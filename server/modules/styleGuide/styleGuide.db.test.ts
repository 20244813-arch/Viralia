import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { parseChatHtml, parseConversationsJson } from '../../../shared/chatgptExport.js';
import { chatHtml, exportedConversation, makePdf, sampleConversation } from './testHelpers.js';

// Pruebas con Postgres real de la guía de estilo: cada formato de entrada llega a una guía, hay una sola guía
// (subir otra la reemplaza; si falla, sigue la anterior) y la conversación original no queda guardada.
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
  generator: typeof import('./generator.js');
};
let m: Mods;

before(async () => {
  if (skip) return;
  m = {
    prisma: (await import('../../db.js')).prisma,
    service: await import('./service.js'),
    generator: await import('./generator.js'),
  };
});

beforeEach(async () => {
  if (skip) return;
  await m.prisma.$executeRawUnsafe('TRUNCATE "StyleGuide", "ApiCall", "Job", "Book" CASCADE');
});

after(async () => {
  if (!skip) await m.prisma.$disconnect();
});

const SECRET = 'MARCADOR_PRIVADO_7f3a';
const conversationText = `PERSONA:\nQuiero hooks con el estilo de siempre. ${SECRET}\n\nASISTENTE:\nNO BC WDYM she ST4.B.S him???`;
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

/** Genera con el modo simulado (sin espera) y devuelve la versión ya terminada. */
async function generate(req: Record<string, unknown>, generator = m.generator.createMockStyleGuideGenerator({ delayMs: 0 })) {
  const { guide, done } = await m.service.createStyleGuide(req, { generator });
  assert.equal(guide.status, 'PROCESANDO');
  await done;
  return (await m.service.getStyleGuide(guide.id))!;
}

/** Todo lo guardado en la base que podría contener la conversación. */
async function dbDump(): Promise<string> {
  const rows = await m.prisma.$queryRawUnsafe<{ j: string }[]>(
    `SELECT row_to_json(t)::text AS j FROM "StyleGuide" t
     UNION ALL SELECT row_to_json(t)::text FROM "ApiCall" t
     UNION ALL SELECT row_to_json(t)::text FROM "Job" t`,
  );
  return rows.map((r) => r.j).join('\n');
}

test('texto pegado → guía LISTO y en uso, llamada registrada a $0 y la conversación no se guarda', { skip }, async () => {
  const g = await generate({ kind: 'texto', text: conversationText, title: 'Mi chat' });
  assert.equal(g.status, 'LISTO');
  assert.equal(g.isActive, true);
  assert.equal(g.sourceKind, 'texto');
  assert.equal(g.mock, true);
  assert.equal(g.data!.reglas.length, 25);
  const calls = await m.prisma.apiCall.findMany();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].purpose, 'guia');
  assert.equal(calls[0].styleGuideId, g.id);
  assert.equal(Number(calls[0].costUsd), 0);
  assert.ok(!(await dbDump()).includes(SECRET), 'la conversación original no debe quedar en la base');
  assert.equal(await m.prisma.job.count(), 0); // no pasa por la cola (la cola guardaría el texto)
});

test('exportación conversations.json y chat.html → guía LISTO con el archivo y el título de la conversación elegida', { skip }, async () => {
  const convs = [exportedConversation('Otra', [{ role: 'user', text: 'hola' }, { role: 'assistant', text: 'hola' }]), sampleConversation()];
  const fromJson = parseConversationsJson(JSON.stringify(convs))[1];
  const g1 = await generate({ kind: 'json', text: fromJson.text, title: fromJson.title, fileName: 'conversations.json' });
  assert.equal(g1.status, 'LISTO');
  assert.deepEqual(g1.sourceFiles, ['conversations.json']);
  assert.equal(g1.sourceTitle, 'Hooks mafia romance');

  const fromHtml = parseChatHtml(chatHtml(convs))[1];
  const g2 = await generate({ kind: 'html', text: fromHtml.text, title: fromHtml.title, fileName: 'chat.html' });
  assert.equal(g2.status, 'LISTO');
  assert.deepEqual(g2.sourceFiles, ['chat.html']);
  assert.equal(g2.isActive, true);
});

test('un PDF y varios PDF de la misma conversación → UNA guía, con los archivos en el orden indicado', { skip }, async () => {
  const one = await generate({ kind: 'pdf', files: [{ name: 'chat.pdf', data: b64(await makePdf(5)) }] });
  assert.equal(one.status, 'LISTO');
  assert.equal(one.pages, 5);
  assert.equal(one.parts, 1);

  const files = [
    { name: 'parte 1.pdf', data: b64(await makePdf(3, 200)) },
    { name: 'parte 2.pdf', data: b64(await makePdf(4, 300)) },
    { name: 'parte 3.pdf', data: b64(await makePdf(2, 400)) },
  ];
  const several = await generate({ kind: 'pdf', files });
  assert.equal(several.status, 'LISTO');
  assert.deepEqual(several.sourceFiles, ['parte 1.pdf', 'parte 2.pdf', 'parte 3.pdf']);
  assert.equal(several.pages, 9);
  assert.equal(await m.prisma.styleGuide.count(), 1); // una sola guía, no una por archivo
  assert.ok(!(await dbDump()).includes(files[1].data.slice(0, 60)), 'los PDF no deben quedar en la base');
});

test('un PDF demasiado grande se divide en partes y produce UNA sola guía (partes combinadas)', { skip }, async () => {
  const g = await generate({ kind: 'pdf', files: [{ name: 'larga.pdf', data: b64(await makePdf(250)) }] });
  assert.equal(g.status, 'LISTO');
  assert.equal(g.parts, 3);
  assert.equal(g.pages, 250);
  assert.equal(await m.prisma.styleGuide.count(), 1);
  const purposes = await m.prisma.apiCall.count({ where: { styleGuideId: g.id } });
  assert.equal(purposes, 4); // 3 partes + 1 combinación
});

test('hay una sola guía: subir otra conversación la reemplaza; getActiveStyleGuide() devuelve la actual', { skip }, async () => {
  assert.equal(await m.service.getActiveStyleGuide(), null);
  const first = await generate({ kind: 'texto', text: conversationText, title: 'Primera' });
  assert.equal((await m.service.getActiveStyleGuide())!.id, first.id);

  const second = await generate({ kind: 'texto', text: conversationText, title: 'Segunda' });
  assert.equal(await m.prisma.styleGuide.count(), 1); // la primera se borró
  assert.equal(await m.service.getStyleGuide(first.id), null);
  const active = (await m.service.getActiveStyleGuide())!;
  assert.equal(active.id, second.id);
  assert.match(active.promptText, /"tono":/);

  const state = await m.service.getStyleGuideState();
  assert.equal(state.current!.sourceTitle, 'Segunda');
  assert.equal(state.latest, null);
});

test('si la nueva subida falla, la guía anterior sigue en uso y el error se muestra', { skip }, async () => {
  const good = await generate({ kind: 'texto', text: conversationText, title: 'Buena' });
  const broken = { ...m.generator.createMockStyleGuideGenerator({ delayMs: 0 }), call: async () => ({ text: 'no es json', model: 'x', usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }) };
  const failed = await generate({ kind: 'texto', text: conversationText, title: 'Mala' }, broken);
  assert.equal(failed.status, 'ERROR');
  assert.equal(failed.isActive, false);
  const state = await m.service.getStyleGuideState();
  assert.equal(state.current!.id, good.id);
  assert.equal(state.latest!.id, failed.id);
  assert.match(state.latest!.error!, /3 intentos/);
  assert.equal((await m.service.getActiveStyleGuide())!.id, good.id);

  // La base misma impide dos guías en uso (índice único parcial)
  await assert.rejects(m.prisma.styleGuide.update({ where: { id: failed.id }, data: { isActive: true } }));

  // Una subida buena después borra también la fallida
  await generate({ kind: 'texto', text: conversationText, title: 'Otra' });
  assert.equal(await m.prisma.styleGuide.count(), 1);
});

test('una subida a la vez; varias subidas fallidas seguidas no se acumulan', { skip }, async () => {
  const slow = m.generator.createMockStyleGuideGenerator({ delayMs: 300 });
  const first = await m.service.createStyleGuide({ kind: 'texto', text: conversationText }, { generator: slow });
  await assert.rejects(m.service.createStyleGuide({ kind: 'texto', text: conversationText }), /espera a que termine/);
  await first.done;
  assert.equal(await m.prisma.styleGuide.count(), 1);

  const broken = { ...slow, call: async () => ({ text: 'roto', model: 'x', usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 } }) };
  await generate({ kind: 'texto', text: conversationText }, broken);
  await generate({ kind: 'texto', text: conversationText }, broken);
  assert.equal(await m.prisma.styleGuide.count({ where: { status: 'ERROR' } }), 1);
  assert.equal((await m.service.getStyleGuideState()).current!.id, (await m.service.getActiveStyleGuide())!.id);
});

test('manuscrito asociado: va en el prompt como contexto y queda registrado en la versión', { skip }, async () => {
  const book = await m.prisma.book.create({
    data: { title: 'Corazón de Mafia', manuscriptText: 'Capítulo 1. Ella lo apuñaló el día de la boda.', structure: {}, sourceFormat: 'txt' },
  });
  const prompts: string[] = [];
  const mock = m.generator.createMockStyleGuideGenerator({ delayMs: 0 });
  const g = await generate({ kind: 'texto', text: conversationText, bookId: book.id }, {
    ...mock,
    call: (req, attempt) => {
      prompts.push(req.prompt);
      return mock.call(req, attempt);
    },
  });
  assert.equal(g.status, 'LISTO');
  assert.deepEqual(g.book, { id: book.id, title: 'Corazón de Mafia' });
  assert.match(prompts[0], /<manuscrito>Capítulo 1\. Ella lo apuñaló el día de la boda\.<\/manuscrito>/);
  assert.match(prompts[0], new RegExp(SECRET));
  const opts = await m.service.styleGuideOptions();
  assert.deepEqual(
    opts.books.map((b) => b.title),
    ['Corazón de Mafia'],
  );
});

test('entradas inválidas: mensaje claro y no se crea ninguna versión', { skip }, async () => {
  const E = m.service.StyleGuideRequestError;
  await assert.rejects(m.service.createStyleGuide({ kind: 'texto', text: 'hola' }), /demasiado corta/);
  await assert.rejects(m.service.createStyleGuide({ kind: 'pdf', files: [] }), E);
  await assert.rejects(
    m.service.createStyleGuide({ kind: 'pdf', files: [{ name: 'x.pdf', data: b64(new TextEncoder().encode('no es pdf')) }] }),
    /no es un PDF válido/,
  );
  await assert.rejects(m.service.createStyleGuide({ kind: 'texto', text: conversationText, bookId: 'no-existe' }), /ya no existe/);
  assert.equal(await m.prisma.styleGuide.count(), 0);
});

test('una generación interrumpida por un reinicio queda en ERROR con el motivo (la conversación no se guardó)', { skip }, async () => {
  await m.prisma.styleGuide.create({ data: { status: 'PROCESANDO', sourceKind: 'texto' } });
  assert.equal(await m.service.recoverInterruptedStyleGuides(), 1);
  const g = (await m.prisma.styleGuide.findFirst())!;
  assert.equal(g.status, 'ERROR');
  assert.match(g.error!, /volver a subirla/);
});
