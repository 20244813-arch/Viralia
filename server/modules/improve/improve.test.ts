import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { PatternLibraryData } from '../../../shared/patterns.js';
import { realSchema } from '../airtable/fixtures.js';
import { loadMapping } from '../airtable/mapping.js';
import { buildHookFields, fitToTable } from '../airtable/records.js';
import { parseModelJson } from '../books/schema.js';
import { mainProof } from './airtableSend.js';
import { finalSummary, sortVersions, versionLabels } from './final.js';
import { createMockChatGenerator, exampleResponse, fixtureMatches, loadChatFixtures } from './generator.js';
import { ChatResponseSchema } from './schema.js';
import { relevantPatterns, userTurn } from './service.js';

// Chat de mejora (fase 8): fixture, respuesta simulada, versiones y fila para "Hooks virales".

const hooks = JSON.parse(readFileSync('fixtures/hooks/mafia_king.json', 'utf8')) as {
  pasajes: { rank: number; pasaje_completo: string }[];
};
const passage = (rank: number) => hooks.pasajes.find((p) => p.rank === rank)!.pasaje_completo;

test('el fixture de mejora es JSON válido: un turno por línea, con el formato de prompts/07_mejora.md', () => {
  const [turns] = loadChatFixtures();
  assert.equal(turns.length, 2);
  const parsed = turns.map((t) => parseModelJson(t, ChatResponseSchema, '07_mejora'));
  assert.deepEqual(
    parsed.map((p) => p.versiones.length),
    [4, 3],
  );
  for (const p of parsed) {
    assert.ok(p.mensaje);
    for (const v of p.versiones) {
      assert.ok(v.hook && v.que_cambio);
      assert.ok(v.cuerpo === null || v.cuerpo.includes('\n'), 'el cuerpo es null o la microescena completa');
    }
  }
});

test('el fixture se usa solo en el hook al que corresponde (sus diálogos están en el pasaje)', async () => {
  const [turns] = loadChatFixtures();
  assert.equal(fixtureMatches(turns, passage(1)), true);
  assert.equal(fixtureMatches(turns, passage(2)), false);

  const g = createMockChatGenerator({ delayMs: 0 });
  const call = (pasaje: string, turno: number) =>
    g.call({ system: '', messages: [], mock: { pasaje, opciones: ['H', 'V1', 'V2', 'V3'], base: 'H', turno } }, 0);
  assert.equal((await call(passage(1), 0)).text, turns[0]);
  assert.equal((await call(passage(1), 1)).text, turns[1]);
  assert.equal((await call(passage(1), 2)).text, turns[0], 'después del último turno vuelve a empezar');
  const other = parseModelJson((await call(passage(2), 0)).text, ChatResponseSchema, '07');
  assert.match(other.mensaje, /Simulado/);
  assert.deepEqual(
    other.versiones.map((v) => v.hook),
    ['V1', 'V2', 'V3'],
    'sin fixture: propone las variaciones que ya existían (menos la base)',
  );
});

test('respuesta de ejemplo: rota las variaciones existentes por turno', () => {
  const r = (turno: number) => JSON.parse(exampleResponse({ pasaje: '', opciones: ['H', 'A', 'B'], base: 'H', turno })).versiones.map((v: { hook: string }) => v.hook);
  assert.deepEqual(r(0), ['A', 'B']);
  assert.deepEqual(r(1), ['B', 'A']);
});

test('respuesta del chat: "cuerpo" null o "null" quedan como null; una versión sin hook es inválida', () => {
  const ok = ChatResponseSchema.parse({ mensaje: 'x', versiones: [{ hook: 'h', cuerpo: 'null', que_cambio: 'c' }, { hook: 'h2', cuerpo: null }] });
  assert.deepEqual(
    ok.versiones.map((v) => v.cuerpo),
    [null, null],
  );
  assert.equal(ok.versiones[1].que_cambio, '');
  assert.equal(ChatResponseSchema.safeParse({ mensaje: 'x', versiones: [{ hook: '', cuerpo: null }] }).success, false);
  assert.equal(ChatResponseSchema.safeParse({ mensaje: 'x', versiones: [] }).success, false);
});

test('el mensaje para el modelo lleva la versión de trabajo (hook + cuerpo) y la petición', () => {
  const t = userTurn({ text: 'MI HOOK', body: null }, 'CUERPO DEL PASAJE', 'más corto');
  assert.match(t, /HOOK: MI HOOK\nCUERPO:\nCUERPO DEL PASAJE\n\nPetición: más corto/);
  assert.match(userTurn({ text: 'H', body: 'CUERPO PROPIO' }, 'X', 'y'), /CUERPO PROPIO/);
});

const at = (s: number) => new Date(2026, 0, 1, 0, 0, s);
const versions = [
  { id: 'c2', origin: 'CHAT' as const, position: null, text: 'chat 2', body: 'otro cuerpo', isFinal: true, createdAt: at(9) },
  { id: 'v1', origin: 'GENERADO' as const, position: 1, text: 'var 1', body: null, isFinal: false, createdAt: at(1) },
  { id: 'h', origin: 'GENERADO' as const, position: 0, text: 'hook', body: null, isFinal: false, createdAt: at(1) },
  { id: 'c1', origin: 'CHAT' as const, position: null, text: 'chat 1', body: null, isFinal: false, createdAt: at(5) },
];

test('historial: etiquetas y orden (hook, variaciones, chat en orden); el FINAL lleva su cuerpo', () => {
  const labels = versionLabels(versions);
  assert.deepEqual(
    sortVersions(versions).map((v) => labels.get(v.id)),
    ['Hook', 'Variación 1', 'Chat 1', 'Chat 2'],
  );
  const air = { airtableRecordId: 'rec1', airtableStatus: 'enviado', airtableError: null, airtableSentAt: at(10), airtableSkipped: ['Body'] };
  const f = finalSummary(versions, air, 'CUERPO DEL PASAJE')!;
  assert.equal(f.label, 'Chat 2');
  assert.equal(f.body, 'otro cuerpo');
  assert.equal(f.airtable?.status, 'enviado');
  assert.deepEqual(f.airtable?.skipped, ['Body']);
  assert.equal(finalSummary(versions.map((v) => ({ ...v, isFinal: false })), air, 'x'), null);
  const f2 = finalSummary(versions.map((v) => ({ ...v, isFinal: v.id === 'c1' })), air, 'CUERPO DEL PASAJE')!;
  assert.equal(f2.body, 'CUERPO DEL PASAJE', 'sin cuerpo propio, va el del pasaje');
});

const data = {
  hookFinal: 'NO BC WDYM…',
  libro: 'Mafia King',
  capitulo: '3',
  paginas: null,
  pasaje: 'Pasaje',
  frasePantalla: 'Frase',
  why: 'Porque sí',
  proof: { cuenta: 'thornsandtomes7', views: 48100, url: 'https://www.tiktok.com/@t/video/1', fuente: 'EXTERNA' as const },
  formatoSugerido: 'Face video',
  puntajeGemini: 7,
  cuerpo: 'HIM: "You?"',
};

test('fila de "Hooks virales": el cuerpo va en Body; al actualizar, los vacíos se envían como null', () => {
  const h = loadMapping().hooks;
  const create = buildHookFields(h, data, { mock: false });
  assert.equal(create.Body, 'HIM: "You?"');
  assert.equal(create['Puntaje Gemini'], 7);
  assert.equal(create['Proof account + views'], '@thornsandtomes7 · 48,100 views');
  assert.equal(create.Source, 'External');
  assert.equal('Pages' in create, false, 'al crear, un dato vacío se omite');
  assert.equal('Created' in create, false);
  const update = buildHookFields(h, { ...data, puntajeGemini: null }, { mock: false, clearEmpty: true });
  assert.equal(update.Pages, null, 'al actualizar, se vacía');
  assert.equal(update['Puntaje Gemini'], null, 'sin revisión, el puntaje queda vacío');
  assert.equal(buildHookFields(h, data, { mock: true })['Puntaje Gemini'], undefined, 'en simulado no se escribe el puntaje');
});

test('si la tabla no tiene "Body", ese campo se salta y el resto se envía igual', () => {
  const table = realSchema().find((t) => t.name === 'Hooks virales')!;
  table.fields = table.fields.filter((x) => x.name !== 'Body');
  const all = buildHookFields(loadMapping().hooks, data, { mock: false });
  const { fields, skipped } = fitToTable(all, table);
  assert.deepEqual(skipped, ['Body']);
  assert.equal(Object.keys(fields).length, Object.keys(all).length - 1);
  assert.equal(fields['Hook final'], data.hookFinal);
  // Sin esquema (no se pudo leer) no se filtra nada
  assert.deepEqual(fitToTable(all, null).skipped, []);
  // Un campo calculado tampoco se escribe
  const withCreated = fitToTable({ ...all, Created: 'x' }, table);
  assert.ok(withCreated.skipped.includes('Created'));
});

test('proof para Airtable: el primero verificado en la base; la fuente se traduce a propia/externa', () => {
  const item = (o: Partial<{ valid: boolean; fuente: string; url: string; cuenta: string }>) => ({
    patron: '',
    cuenta: 'a',
    fuente: 'externa',
    plataforma: 'TikTok',
    views: 10,
    url: 'https://x/1',
    hook_original: '',
    conexion: '',
    video_id: null,
    valid: false,
    ...o,
  });
  assert.equal(mainProof([item({ url: 'https://x/1' }), item({ url: 'https://x/2', valid: true, fuente: 'propia' })])?.url, 'https://x/2');
  assert.equal(mainProof([item({ valid: true, fuente: 'propia' })])?.fuente, 'PROPIA');
  assert.equal(mainProof([item({})])?.fuente, 'EXTERNA');
  assert.equal(mainProof([]), null);
});

test('patrones relevantes: primero los citados en el proof, luego los que comparten tropes', () => {
  const p = (nombre: string, tropes: string[], fuerza: 'alta' | 'media' = 'media') => ({
    id: nombre,
    nombre,
    descripcion: 'd',
    tipo_hook: 't',
    formato_visual: '',
    tropes_asociados: tropes,
    emocion: '',
    por_que_funciona: 'p',
    evidencia: [],
    fuerza,
    plantilla_hook: 'x',
  });
  const lib: PatternLibraryData = {
    patrones: [p('A', ['otro'], 'alta'), p('B', ['mafia']), p('C', ['mafia', 'arranged marriage']), p('D', [])],
    observaciones_generales: [],
    que_evitar: [],
  };
  const out = relevantPatterns(lib, [{ patron: 'D' } as never], ['Mafia', 'Arranged marriage'], 3);
  assert.deepEqual(
    out.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2, 3)),
    ['D', 'C', 'B'],
  );
  assert.equal(relevantPatterns(null, [], []), '(sin biblioteca de patrones)');
});
