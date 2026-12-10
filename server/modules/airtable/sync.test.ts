import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AirtableClient, type AirtableRecord, type AirtableTable } from './client.js';
import { realSchema, settings } from './fixtures.js';
import { loadMapping } from './mapping.js';
import { MemoryVideoStore, syncAirtable } from './sync.js';

// Pruebas de la sincronización con respuestas de Airtable SIMULADAS: no se llama a la API real.

const OWN = 'Video Tracking';
const EXT = 'Virales externos';

/** Airtable falso: esquema + registros por tabla, paginados de 100 en 100 como la API real. */
function fakeAirtable(opts: {
  schema?: AirtableTable[];
  tables: Record<string, AirtableRecord[]>;
  status?: (url: URL) => number | undefined;
}) {
  const calls: URL[] = [];
  const fetchFn = async (raw: string) => {
    const url = new URL(raw);
    calls.push(url);
    const forced = opts.status?.(url);
    if (forced) return new Response(JSON.stringify({ error: { type: 'X' } }), { status: forced });
    if (url.pathname.startsWith('/v0/meta/bases/')) {
      return Response.json({ tables: opts.schema ?? realSchema() });
    }
    const table = decodeURIComponent(url.pathname.split('/')[3]);
    const all = opts.tables[table];
    if (!all) return new Response(JSON.stringify({ error: { type: 'TABLE_NOT_FOUND' } }), { status: 404 });
    const size = Math.min(Number(url.searchParams.get('pageSize') ?? 100), 100);
    const limit = Number(url.searchParams.get('maxRecords') ?? Infinity);
    const start = Number(url.searchParams.get('offset') ?? 0);
    const end = Math.min(start + size, all.length, limit);
    const body: { records: AirtableRecord[]; offset?: string } = { records: all.slice(start, end) };
    if (end < Math.min(all.length, limit)) body.offset = String(end);
    return Response.json(body);
  };
  return { client: new AirtableClient('tok', 'appTEST', fetchFn, 1), calls };
}

const own = (n: number, extra: Record<string, unknown> = {}): AirtableRecord => ({
  id: `recOwn${n}`,
  fields: {
    ID_Video: `7000${n}`,
    'Video Link': `https://www.tiktok.com/@propia/video/7000${n}`,
    Username: 'propia',
    Views: 1000 + n,
    Likes: 10,
    Saves: 5,
    Comments: 1,
    Shares: 2,
    Date: '2026-11-01',
    ...extra,
  },
});

const ext = (n: number, extra: Record<string, unknown> = {}): AirtableRecord => ({
  id: `recExt${n}`,
  fields: {
    ID_Video: `9000${n}`,
    'Video link': `https://www.tiktok.com/@externa/video/9000${n}`,
    username: 'externa',
    Platform: 'Tiktok',
    Views: 50000 + n,
    Likes: 900,
    Saves: 300,
    'Post Date': '2026-10-15',
    ...extra,
  },
});

const run = (client: AirtableClient, store: MemoryVideoStore) =>
  syncAirtable({ client, mapping: loadMapping(), settings, store });

test('paginación: lee los 250 registros (3 páginas de 100) y los guarda todos', async () => {
  const records = Array.from({ length: 250 }, (_, i) => own(i));
  const { client, calls } = fakeAirtable({ tables: { [OWN]: records, [EXT]: [] } });
  const store = new MemoryVideoStore();
  const r = await run(client, store);

  const ownReport = r.sources.find((s) => s.kind === 'PROPIA')!;
  assert.equal(ownReport.read, 250);
  assert.equal(ownReport.pages, 3);
  assert.equal(ownReport.valid, 250);
  assert.equal(store.videos.size, 250);
  // Se pidió la vista y se siguió el offset de cada página
  const ownCalls = calls.filter((u) => u.pathname.endsWith(encodeURIComponent(OWN)));
  assert.deepEqual(
    ownCalls.map((u) => u.searchParams.get('offset')),
    [null, '100', '200'],
  );
  assert.ok(ownCalls.every((u) => u.searchParams.get('view') === settings.ownView));
});

test('campo obligatorio renombrado: no sincroniza y explica qué falta, sin tocar la base', async () => {
  const schema = realSchema();
  schema.find((t) => t.name === EXT)!.fields.find((f) => f.name === 'Video link')!.name = 'Video Link';
  const { client } = fakeAirtable({ schema, tables: { [OWN]: [own(1)], [EXT]: [ext(1)] } });
  const store = new MemoryVideoStore();
  await assert.rejects(run(client, store), (err: Error) => {
    assert.match(err.message, /No se sincronizó/);
    assert.match(err.message, /Falta el campo "Video link".*¿Quisiste decir "Video Link"\?/);
    return true;
  });
  assert.equal(store.videos.size, 0);
});

test('campo opcional renombrado: sincroniza, avisa y deja ese dato vacío', async () => {
  const schema = realSchema();
  schema.find((t) => t.name === EXT)!.fields.find((f) => f.name === 'Saves')!.name = 'saves';
  const { client } = fakeAirtable({ schema, tables: { [OWN]: [], [EXT]: [ext(1, { Saves: undefined, saves: 7 })] } });
  const store = new MemoryVideoStore();
  const r = await run(client, store);
  assert.ok(r.schemaWarnings.some((w) => w.includes('Falta el campo "Saves"') && w.includes('¿Quisiste decir "saves"?')));
  assert.equal([...store.videos.values()][0].saves, null);
});

test('registros incompletos o mal formados: descarta sin link/cuenta y guarda los opcionales en null', async () => {
  const { client } = fakeAirtable({
    tables: {
      [OWN]: [
        own(1, { 'Video Link': undefined }), // sin link → descartado
        own(2, { 'Video Link': 'no es un link' }), // link inválido → descartado
        own(3, { Username: '  ' }), // sin cuenta → descartado
        own(4, { Likes: undefined, Saves: undefined, Comments: undefined, Shares: undefined }), // opcionales vacíos
        own(5, { Views: 'mucho', Date: '32/13/2026' }), // número y fecha inválidos → null + aviso
        own(6, { ID_Video: undefined }), // sin ID: se saca del link
        own(7, { ID_Video: undefined, 'Video Link': 'https://example.com/v/1' }), // sin ID ni ID en el link
      ],
      [EXT]: [],
    },
  });
  const store = new MemoryVideoStore();
  const r = await run(client, store);
  const s = r.sources.find((x) => x.kind === 'PROPIA')!;

  assert.equal(s.read, 7);
  assert.equal(s.valid, 4);
  assert.deepEqual(
    s.skipped.map((x) => [x.recordId, x.reason.split(' (')[0]]),
    [
      ['recOwn1', 'sin link'],
      ['recOwn2', 'link inválido'],
      ['recOwn3', 'sin cuenta'],
    ],
  );
  const v4 = store.videos.get('tiktok:70004')!;
  assert.deepEqual([v4.likes, v4.saves, v4.comments, v4.shares, v4.caption], [null, null, null, null, null]);
  const v5 = store.videos.get('tiktok:70005')!;
  assert.equal(v5.views, null);
  assert.equal(v5.publishedAt, null);
  assert.ok(s.warnings.some((w) => w.recordId === 'recOwn5' && w.reason.startsWith('views no numérico')));
  assert.ok(s.warnings.some((w) => w.recordId === 'recOwn5' && w.reason.startsWith('fecha inválida')));
  assert.ok(store.videos.has('tiktok:70006'), 'el ID se saca del link de TikTok');
  assert.ok(store.videos.has('url:https://example.com/v/1'));
  assert.ok(s.warnings.some((w) => w.recordId === 'recOwn7' && w.reason.startsWith('sin ID')));
});

test('el mismo video en ambas fuentes queda una sola vez, con las dos fuentes', async () => {
  const shared = own(1, { Likes: null, Saves: null });
  const sameInExt = ext(1, {
    ID_Video: '70001',
    'Video link': 'https://www.tiktok.com/@propia/video/70001?is_from_webapp=1',
    username: '@propia',
    Views: 999999,
    Likes: 900,
    Saves: 300,
  });
  const { client } = fakeAirtable({ tables: { [OWN]: [shared, own(2)], [EXT]: [sameInExt, ext(2)] } });
  const store = new MemoryVideoStore();
  const r = await run(client, store);

  assert.equal(r.mergedAcrossSources, 1);
  assert.equal(store.videos.size, 3);
  assert.equal(r.totalVideos, 3);
  const v = store.videos.get('tiktok:70001')!;
  assert.equal(v.views, 1001, 'las métricas de la fuente propia mandan');
  assert.equal(v.likes, 900, 'lo que falta se completa con la fuente externa');
  assert.equal(v.saves, 300);
  const links = [...store.sources.values()].filter((s) => s.dedupeKey === 'tiktok:70001');
  assert.deepEqual(links.map((l) => l.kind).sort(), ['EXTERNA', 'PROPIA']);
  assert.equal(r.sources.find((s) => s.kind === 'PROPIA')!.storedVideos, 2);
  assert.equal(r.sources.find((s) => s.kind === 'EXTERNA')!.storedVideos, 2);
});

test('dos sincronizaciones seguidas: la segunda no crea nada; un cambio de views se actualiza sin duplicar', async () => {
  const tables = { [OWN]: [own(1), own(2)], [EXT]: [ext(1)] };
  const { client } = fakeAirtable({ tables });
  const store = new MemoryVideoStore();

  const first = await run(client, store);
  assert.equal(first.created, 3);
  const second = await run(client, store);
  assert.deepEqual([second.created, second.updated, second.unchanged, second.totalVideos], [0, 0, 3, 3]);
  assert.equal(store.sources.size, 3);

  tables[OWN][0] = own(1, { Views: 123456 });
  const third = await run(client, store);
  assert.deepEqual([third.created, third.updated, third.unchanged, third.totalVideos], [0, 1, 2, 3]);
  assert.equal(store.videos.get('tiktok:70001')!.views, 123456);
});

test('Airtable con límite de velocidad (429): reintenta y termina', async () => {
  let n = 0;
  const { client } = fakeAirtable({
    tables: { [OWN]: [own(1)], [EXT]: [] },
    status: (u) => (u.pathname.includes('Video') && n++ < 2 ? 429 : undefined),
  });
  const r = await run(client, new MemoryVideoStore());
  assert.equal(r.sources[0].read, 1);
});

test('sin permiso de lectura de registros: error claro que nombra el permiso', async () => {
  const { client } = fakeAirtable({
    tables: { [OWN]: [own(1)], [EXT]: [] },
    status: (u) => (u.pathname.startsWith('/v0/meta') ? undefined : 403),
  });
  await assert.rejects(run(client, new MemoryVideoStore()), /data\.records:read/);
});
