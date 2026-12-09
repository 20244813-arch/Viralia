import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AirtableTable } from './client.js';
import { loadMapping } from './mapping.js';
import { buildHookFields, formatProofAccount, recordToVideo } from './records.js';
import { verifyMapping, type VerifySettings } from './verify.js';

// Esquema real de la base "Project Tiktok" (solo las tablas que usa Viralia), leído el 2026-12-08.
const f = (name: string, type: string, choices?: string[]) => ({
  id: `fld${name.replace(/\W/g, '').slice(0, 14).padEnd(14, 'x')}`,
  name,
  type,
  ...(choices ? { options: { choices: choices.map((c) => ({ id: `sel${c}`, name: c })) } } : {}),
});

const realSchema = (): AirtableTable[] => [
  {
    id: 'tblPhGtrrxZuCnzen',
    name: 'Video Tracking',
    primaryFieldId: 'x',
    views: [
      { id: 'v1', name: 'Grid view', type: 'grid' },
      { id: 'v2', name: 'viralia', type: 'grid' },
    ],
    fields: [
      f('ID_Video', 'singleLineText'),
      f('Video Link', 'url'),
      f('Views', 'number'),
      f('Likes', 'number'),
      f('Saves', 'number'),
      f('Date', 'date'),
      f('Comments', 'number'),
      f('Username', 'singleLineText'),
      f('Hook text', 'multipleLookupValues'),
    ],
  },
  {
    id: 'tblbEBIzsvsG0VtNo',
    name: 'Virales externos',
    primaryFieldId: 'x',
    views: [{ id: 'v3', name: 'Grid view', type: 'grid' }],
    fields: [
      f('ID_Video', 'singleLineText'),
      f('Video link', 'url'),
      f('username', 'singleLineText'),
      f('Platform', 'singleSelect', ['Tiktok', 'Instagram']),
      f('Views', 'number'),
      f('Post Date', 'date'),
      f('Likes', 'number'),
      f('Saves', 'number'),
    ],
  },
  {
    id: 'tblgPoG7IzrtBa0vn',
    name: 'Hooks virales',
    primaryFieldId: 'x',
    views: [{ id: 'v4', name: 'Grid view', type: 'grid' }],
    fields: [
      f('Hook final', 'multilineText'),
      f('Book', 'singleLineText'),
      f('Chapter', 'singleLineText'),
      f('Pages', 'singleLineText'),
      f('Passage', 'multilineText'),
      f('Phrase', 'multilineText'),
      f('Why this hook', 'multilineText'),
      f('Proof', 'url'),
      f('Proof account + views', 'singleLineText'),
      f('Source', 'singleSelect', ['Own', 'External']),
      f('Formato sugerido', 'multilineText'),
      f('Puntaje Gemini', 'number'),
      f('Created', 'createdTime'),
    ],
  },
];

const settings: VerifySettings = {
  ownView: 'viralia',
  externalTable: 'Virales externos',
  hooksTable: 'Hooks virales',
};

const mapping = () => loadMapping();
const table = (schema: AirtableTable[], name: string) => schema.find((t) => t.name === name)!;

test('el mapeo actual coincide con la base real sin errores ni avisos', () => {
  const r = verifyMapping(realSchema(), mapping(), settings);
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.tables.map((t) => [t.fuente, t.found]),
    [
      ['propia', true],
      ['externa', true],
      ['hooks', true],
    ],
  );
  // No hay campos de etiqueta ni descripción: el filtro por etiqueta queda oculto
  assert.equal(r.capabilities.etiqueta, false);
  assert.equal(r.capabilities.descripcion, false);
  // Campos de escritura del análisis sin configurar: no se escribe en Airtable
  assert.equal(r.capabilities.escrituraAnalisisPropia, false);
  assert.equal(r.capabilities.escrituraAnalisisExterna, false);
});

test('un campo renombrado se avisa con el nombre sugerido', () => {
  const schema = realSchema();
  table(schema, 'Hooks virales').fields.find((x) => x.name === 'Proof account + views')!.name = 'proof account + views';
  const r = verifyMapping(schema, mapping(), settings);
  assert.equal(r.problems.length, 1);
  assert.equal(r.problems[0].severity, 'aviso');
  assert.match(r.problems[0].message, /Falta el campo "Proof account \+ views".*¿Quisiste decir "proof account \+ views"\?/);
});

test('si falta un campo obligatorio (link) es error y ok=false', () => {
  const schema = realSchema();
  const ext = table(schema, 'Virales externos');
  ext.fields = ext.fields.filter((x) => x.name !== 'Video link');
  const r = verifyMapping(schema, mapping(), settings);
  assert.equal(r.ok, false);
  assert.equal(r.problems[0].severity, 'error');
  assert.match(r.problems[0].where, /Fuente externa/);
});

test('vista inexistente, tabla inexistente y variable faltante son errores claros', () => {
  const r = verifyMapping(realSchema(), mapping(), {
    ownView: 'Virales para análisis',
    externalTable: 'virales externos',
    hooksTable: undefined,
  });
  const msgs = r.problems.map((p) => p.message);
  assert.ok(msgs.some((m) => m.includes('No existe la vista "Virales para análisis"')));
  assert.ok(msgs.some((m) => m.includes('No existe la tabla "virales externos"') && m.includes('"Virales externos"')));
  assert.ok(msgs.includes('Falta la variable AIRTABLE_HOOKS_TABLE.'));
  assert.equal(r.ok, false);
});

test('si cambian las opciones de Source, es error', () => {
  const schema = realSchema();
  const source = table(schema, 'Hooks virales').fields.find((x) => x.name === 'Source')!;
  source.options = { choices: [{ id: 's1', name: 'Propia' }, { id: 's2', name: 'Externa' }] };
  const r = verifyMapping(schema, mapping(), settings);
  assert.equal(r.ok, false);
  assert.ok(r.problems.every((p) => p.message.includes('no tiene la opción')));
});

test('mapear un campo calculado para escritura es error', () => {
  const m = mapping();
  m.hooks.escritura.formatoSugerido = 'Created';
  const r = verifyMapping(realSchema(), m, settings);
  assert.ok(r.problems.some((p) => p.severity === 'error' && p.message.includes('es calculado')));
});

test('fila propia real: lee el hook conocido y deduplica por id', () => {
  const out = recordToVideo(
    {
      id: 'recJA38U7ly41nQdV',
      fields: {
        ID_Video: '7655648406311947533',
        'Video Link': 'https://www.tiktok.com/@thornsandtomes7/video/7655648406311947533',
        Views: 217243,
        Likes: 13827,
        Saves: 7815,
        Comments: 26,
        Date: '2026-06-26',
        Username: 'thornsandtomes7',
        'Hook text': ['Slide 1\nWhen your arranged husband is about to leave for three days...'],
      },
    },
    mapping().propia,
    'PROPIA',
  );
  assert.ok('video' in out);
  const v = out.video;
  assert.equal(v.dedupeKey, 'tiktok:7655648406311947533');
  assert.equal(v.platform, 'TIKTOK');
  assert.equal(v.views, 217243);
  assert.equal(v.caption, null);
  assert.equal(v.label, null);
  assert.match(v.knownHookText ?? '', /arranged husband/);
  assert.equal(v.publishedAt?.toISOString().slice(0, 10), '2026-06-26');
});

test('el mismo video en ambas fuentes produce la misma clave', () => {
  const link = 'https://www.tiktok.com/@cuenta/video/123456789?lang=es';
  const own = recordToVideo(
    { id: 'rec1', fields: { 'Video Link': link, Username: 'cuenta' } },
    mapping().propia,
    'PROPIA',
  );
  const ext = recordToVideo(
    { id: 'rec2', fields: { ID_Video: '123456789', 'Video link': link, username: '@cuenta', Platform: 'Tiktok' } },
    mapping().externa,
    'EXTERNA',
  );
  assert.ok('video' in own && 'video' in ext);
  assert.equal(own.video.dedupeKey, ext.video.dedupeKey);
  assert.equal(ext.video.account, 'cuenta');
});

test('Instagram sin views usa métrica alternativa; filas sin link se omiten', () => {
  const ig = recordToVideo(
    {
      id: 'rec3',
      fields: { 'Video link': 'https://www.instagram.com/reel/AbC123/', username: 'x', Platform: 'Instagram', Likes: 900 },
    },
    mapping().externa,
    'EXTERNA',
  );
  assert.ok('video' in ig);
  assert.equal(ig.video.platform, 'INSTAGRAM');
  assert.equal(ig.video.usesAltMetric, true);
  assert.equal(ig.video.dedupeKey, 'instagram:AbC123');

  const empty = recordToVideo({ id: 'rec4', fields: {} }, mapping().externa, 'EXTERNA');
  assert.ok('skipped' in empty);
});

test('fila para "Hooks virales": formato del proof, Source y puntaje vacío en mock', () => {
  const data = {
    hookFinal: 'POV: he hands you his phone',
    libro: 'Libro X',
    capitulo: '12',
    paginas: '140-142',
    pasaje: 'Pasaje completo…',
    frasePantalla: 'Delete away, love.',
    why: 'Curiosidad + green flag',
    proof: { cuenta: 'thornsandtomes7', views: 217243, url: 'https://www.tiktok.com/@t/video/1', fuente: 'PROPIA' as const },
    formatoSugerido: 'Carrusel con captura',
    puntajeGemini: 8,
  };
  const mock = buildHookFields(mapping().hooks, data, { mock: true });
  assert.equal(mock['Proof account + views'], '@thornsandtomes7 · 217,243 views');
  assert.equal(mock.Source, 'Own');
  assert.equal(mock['Puntaje Gemini'], undefined);
  assert.equal(mock.Created, undefined);

  const live = buildHookFields(mapping().hooks, { ...data, proof: { ...data.proof, fuente: 'EXTERNA' } }, { mock: false });
  assert.equal(live.Source, 'External');
  assert.equal(live['Puntaje Gemini'], 8);
  assert.equal(formatProofAccount('@a', null), '@a');
});
