import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { cleanText, detectChapters, detectFormat, estimatePages, extractManuscript, ManuscriptError, WORDS_PER_PAGE } from './extract.js';
import { createMatcher, dialogueLines, normalizeText } from './textMatch.js';
import { chunkManuscript, chunkText, pickCandidates, renderHooksPrompt, WORDS_PER_CHUNK } from './prompt.js';
import { HooksSchema, parseModelJson, type RawHooksResult } from './schema.js';
import { proofKey, validateHooksResult, type VideoLookup } from './validate.js';
import { loadHooksFixtures, mockCandidates } from './generator.js';
import type { BookStructure } from '../../../shared/books.js';

// Pruebas sin base de datos: extracción, búsqueda normalizada, algospeak y validación del resultado.

const filler = (n: number, seed = 'lorem') => Array.from({ length: n }, (_, i) => `${seed}${i % 50}`).join(' ');

const MANUSCRIPT = cleanText(
  [
    'Contents',
    'Chapter 1',
    'Chapter 2',
    '',
    '1',
    filler(200, 'intro'),
    'He looks at me. “Don’t you dare touch her,” he growls — and the room goes silent.',
    '"You’re pregnant?" he whispers. "Then I’m not letting you go… ever."',
    'She coughs once. The gun is still in his hand.',
    '',
    '2',
    filler(200, 'middle'),
    'At the end, she kills the king and takes the crown for herself.',
  ].join('\n'),
);
const STRUCTURE: BookStructure = {
  chapters: detectChapters(MANUSCRIPT),
  pages: estimatePages(MANUSCRIPT),
  pagesEstimated: true,
  words: 0,
};
const matcher = createMatcher(MANUSCRIPT, STRUCTURE);

// ---------- Extracción ----------

test('capítulos: las entradas del índice no cuentan; los capítulos reales sí', () => {
  assert.deepEqual(
    STRUCTURE.chapters.map((c) => c.title),
    ['1', '2'],
  );
  assert.ok(MANUSCRIPT.slice(STRUCTURE.chapters[1].start).startsWith('2\n'));
});

test('páginas estimadas: una cada WORDS_PER_PAGE palabras', () => {
  const text = filler(WORDS_PER_PAGE * 2 + 10);
  const pages = estimatePages(text);
  assert.equal(pages.length, 3);
  assert.equal(text.slice(0, pages[1].start).match(/\S+/g)!.length, WORDS_PER_PAGE);
});

test('formato: se reconoce por el contenido, no por la extensión', () => {
  assert.equal(detectFormat('libro.docx', new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])), 'pdf');
  assert.equal(detectFormat('x', new Uint8Array([0x50, 0x4b, 3, 4])), 'docx');
  assert.equal(detectFormat('x', new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])), 'doc');
  assert.throws(() => detectFormat('notas.txt', new Uint8Array([1, 2, 3])), ManuscriptError);
});

test('PDF: conserva el número real de página y los capítulos', async () => {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const pageTexts = [
    ['1', ...Array.from({ length: 30 }, (_, i) => filler(14, `uno${i}x`))],
    [...Array.from({ length: 30 }, (_, i) => filler(14, `dos${i}x`)), 'He said the secret line on page two.'],
    ['2', ...Array.from({ length: 30 }, (_, i) => filler(14, `tres${i}x`))],
  ];
  for (const lines of pageTexts) {
    const page = pdf.addPage([800, 1000]);
    lines.forEach((l, i) => page.drawText(l, { x: 20, y: 970 - i * 30, size: 8, font }));
  }
  const m = await extractManuscript('libro.pdf', await pdf.save());
  assert.equal(m.format, 'pdf');
  assert.equal(m.structure.pagesEstimated, false);
  assert.deepEqual(m.structure.pages.map((p) => p.n), [1, 2, 3]);
  assert.deepEqual(m.structure.chapters.map((c) => c.title), ['1', '2']);
  const check = createMatcher(m.text, m.structure).checkQuote('He said the secret line on page two.');
  assert.equal(check.ok, true);
  assert.equal(check.page, 2);
  assert.equal(check.chapter, '1');
});

// ---------- Citas textuales ----------

test('una cita textual exacta pasa; con una palabra cambiada queda en rojo y muestra la más parecida', () => {
  const exact = matcher.checkQuote('She coughs once. The gun is still in his hand.');
  assert.equal(exact.ok, true);
  assert.equal(exact.chapter, '1');

  const changed = matcher.checkQuote('She coughs once. The knife is still in his hand.');
  assert.equal(changed.ok, false);
  assert.ok(changed.closest, 'debe sugerir el fragmento más parecido');
  assert.match(changed.closest!.text, /The gun is still in his hand/);
  assert.ok(changed.closest!.similarity > 0.7);
});

test('comillas, guiones, puntos suspensivos, espacios y saltos de línea no cuentan como error', () => {
  const variants = [
    '"Don\'t you dare touch her," he growls - and the room goes silent.',
    '“Don’t you dare touch her,” he growls—and the room goes   silent.',
    '"Don\'t you dare touch her,"\nhe growls – and the room goes silent.',
    '"Then I\'m not letting you go... ever."',
    'THE GUN IS STILL IN HIS HAND.',
  ];
  for (const v of variants) assert.equal(matcher.checkQuote(v).ok, true, v);
  // Las marcas de página que se le envían al modelo tampoco cuentan
  assert.equal(matcher.checkQuote('She coughs [p. 3] once.').ok, true);
});

test('pasaje que une párrafos separados: se explica que no están seguidos', () => {
  const joined = 'She coughs once. The gun is still in his hand.\nAt the end, she kills the king and takes the crown for herself.';
  const r = matcher.checkQuote(joined);
  assert.equal(r.ok, false);
  assert.match(r.note!, /no están seguidos/);
});

// ---------- Cuerpo y algospeak ----------

test('cuerpo: una línea con algospeak pasa si la versión sin algospeak está en el manuscrito', () => {
  const body = [
    'HIM: “Don’t you dare t0vch her,”',
    'HER: "You’re pr3.gnant?"',
    'She c0vghs once.',
    '"Then I’m not letting you go… ever."',
  ].join('\n');
  const lines = matcher.checkBody(body);
  assert.deepEqual(lines.map((l) => l.ok), [true, true, true]);
  assert.equal(lines[1].plain, 'You’re pregnant?');
});

test('cuerpo: una línea de diálogo inventada queda en rojo; la narración fuera de comillas no se valida', () => {
  const lines = matcher.checkBody('He pulls away.\nHIM: "I will burn the whole city for you."');
  assert.equal(lines.length, 1);
  assert.equal(lines[0].ok, false);
});

test('líneas de diálogo: comillas rectas y tipográficas', () => {
  assert.deepEqual(dialogueLines('HIM: "Uno." y “Dos,” dijo.\nHER: “Tres”'), ['Uno.', 'Dos,', 'Tres']);
});

// ---------- Validación del resultado ----------

const hook = (over: Record<string, unknown> = {}) => ({
  hook_id: 'H1',
  angulo: 'a',
  tipo_hook: 't',
  hook: 'NO BC WDYM',
  variaciones: ['v1', 'v2', 'v3', 'v4'],
  why_this_hook: 'w',
  proof: [{ patron: 'P1', cuenta: '@c', fuente: 'propia', plataforma: 'TikTok', views: 1, url: 'https://www.tiktok.com/@c/video/111', hook_original: 'h', conexion: 'c' }],
  formato_sugerido: 'f',
  ...over,
});
const passage = (rank: number, over: Record<string, unknown> = {}) => ({
  rank,
  titulo: `P${rank}`,
  capitulo: '1',
  paginas: '1',
  pasaje_completo: 'She coughs once. The gun is still in his hand.',
  frase_para_pantalla: 'The gun is still in his hand.',
  cuerpo: 'HIM: "Don’t you dare touch her,"',
  resumen_escena: 'r',
  tropes: [],
  riesgo: 'ninguno',
  hooks: [hook()],
  ...over,
});
const parse = (pasajes: unknown[]): RawHooksResult => parseModelJson(JSON.stringify({ pasajes }), HooksSchema, 'test');
const lookupKnown: VideoLookup = async ({ dedupeKeys }) =>
  dedupeKeys.filter((k) => k === 'tiktok:111').map((k) => ({ id: 'video-111', dedupeKey: k }));

test('un pasaje correcto queda en OK con su proof encontrado en la base', async () => {
  const { passages, checks } = await validateHooksResult(parse([passage(1)]), matcher, { spoilers: true, lookup: lookupKnown });
  assert.equal(passages[0].ok, true);
  assert.equal(passages[0].hooks[0].proof[0].video_id, 'video-111');
  assert.deepEqual(checks.proof, [1, 1]);
  assert.equal(checks.pasajesOk, 1);
});

test('un proof con un video inexistente queda marcado', async () => {
  const p = passage(1, { hooks: [hook({ proof: [{ ...hook().proof[0], url: 'https://www.tiktok.com/@x/video/999' }] })] });
  const { passages, checks } = await validateHooksResult(parse([p]), matcher, { spoilers: true, lookup: lookupKnown });
  assert.equal(passages[0].hooks[0].proof[0].valid, false);
  assert.equal(passages[0].hooks[0].proofOk, false);
  assert.equal(passages[0].checks.proofInvalidos, 1);
  assert.equal(passages[0].ok, false);
  assert.deepEqual(checks.proof, [0, 1]);
});

test('un pasaje con 0 o con 2 hooks, sin cuerpo o con variaciones fuera de 3–5 queda marcado', async () => {
  const result = parse([
    passage(1, { hooks: [] }),
    passage(2, { hooks: [hook(), hook({ hook_id: 'H2' })] }),
    passage(3, { cuerpo: '' }),
    passage(4, { hooks: [hook({ variaciones: ['solo una'] })] }),
    passage(5),
  ]);
  const { passages, checks } = await validateHooksResult(result, matcher, { spoilers: true, lookup: lookupKnown });
  assert.match(passages[0].checks.estructura.join(' '), /0 hooks/);
  assert.match(passages[1].checks.estructura.join(' '), /2 hooks/);
  assert.equal(passages[1].hooks.length, 2, 'los dos hooks se conservan para verlos');
  assert.match(passages[2].checks.estructura.join(' '), /Sin cuerpo/);
  assert.match(passages[3].checks.estructura.join(' '), /1 variaciones/);
  assert.deepEqual(passages.map((p) => p.ok), [false, false, false, false, true]);
  assert.equal(checks.estructuraConProblemas, 4);
});

test('con spoilers desactivados, los pasajes de spoiler del final no aparecen', async () => {
  const result = parse([passage(1), passage(2, { es_spoiler_final: true }), passage(3)]);
  const off = await validateHooksResult(result, matcher, { spoilers: false, lookup: lookupKnown });
  assert.deepEqual(off.passages.map((p) => p.raw.rank), [1, 3]);
  assert.deepEqual(off.checks.spoilersDescartados.map((s) => s.rank), [2]);

  const on = await validateHooksResult(result, matcher, { spoilers: true, lookup: lookupKnown });
  assert.equal(on.passages.length, 3);

  // Si la pasada 2 no lo marca, vale la marca del candidato de la pasada 1 con el mismo texto
  const fromCandidate = await validateHooksResult(parse([passage(1)]), matcher, {
    spoilers: false,
    lookup: lookupKnown,
    candidates: [
      {
        capitulo: '1', pagina_inicio: '', pagina_fin: '', pasaje_completo: passage(1).pasaje_completo, frase_clave: '',
        resumen_escena: '', tropes: [], es_spoiler_final: true, potencial_preliminar: 5,
      },
    ],
  });
  assert.equal(fromCandidate.passages.length, 0);
});

test('si llegan más pasajes de los pedidos, se quedan los de mejor rank', async () => {
  const result = parse([passage(3), passage(1), passage(2)]);
  const { passages, checks } = await validateHooksResult(result, matcher, { spoilers: true, maxPassages: 2, lookup: lookupKnown });
  assert.deepEqual(passages.map((p) => p.raw.rank), [1, 2]);
  assert.equal(checks.sobrantes, 1);
});

test('proofKey: la misma clave que usa la sincronización', () => {
  assert.deepEqual(proofKey({ url: 'https://www.tiktok.com/@a/video/123?lang=es', video_id: '' }), { id: null, dedupeKey: 'tiktok:123' });
  assert.equal(proofKey({ url: 'https://www.instagram.com/reel/AbC/', video_id: 'v1' }).id, 'v1');
});

// ---------- Prompts y simulado ----------

test('bloques de capítulos: no pasan del límite y conservan las marcas de página', () => {
  const big = cleanText(['1', filler(WORDS_PER_CHUNK - 100), '2', filler(300), '3', filler(WORDS_PER_CHUNK * 2 + 50)].join('\n'));
  const structure: BookStructure = { chapters: detectChapters(big), pages: estimatePages(big), pagesEstimated: true, words: 0 };
  const chunks = chunkManuscript(big, structure);
  assert.deepEqual(chunks.map((c) => c.range), ['1', '2', '3 (parte 1/3)', '3 (parte 2/3)', '3 (parte 3/3)']);
  const body = chunkText(big, structure, chunks[1]);
  assert.match(body, /^\[p\. \d+\] 2\n/);
});

test('el prompt de hooks pide 1 hook por pasaje y rellena todas las variables', () => {
  const prompt = renderHooksPrompt({
    candidates: pickCandidates([]),
    library: null,
    styleGuide: 'GUIA $& {texto}',
    nPasajes: null,
    nVariaciones: 4,
    idioma: 'inglés',
    spoilers: false,
  });
  assert.doesNotMatch(prompt, /\{(json_biblioteca|guia_estilo|json_candidatos|n_pasajes|n_variaciones|idioma|spoilers_permitidos)\}/);
  assert.match(prompt, /GUIA \$& \{texto\}/);
  assert.match(prompt, /entre 5 y 15/);
  assert.match(prompt, /exactamente 1 elemento/);
  assert.match(prompt, /Spoilers del final permitidos: no/);
});

test('candidatos: sin repetidos y los de más potencial primero', () => {
  const c = (texto: string, potencial: number) => ({
    capitulo: '1', pagina_inicio: '', pagina_fin: '', pasaje_completo: texto, frase_clave: '', resumen_escena: '',
    tropes: [], es_spoiler_final: false, potencial_preliminar: potencial,
  });
  const picked = pickCandidates([c('uno', 3), c('dos', 9), c('“uno”'.slice(1, -1), 5), c('tres', 9)]);
  assert.deepEqual(picked.map((p) => [p.id, p.pasaje_completo]), [['C1', 'dos'], ['C2', 'tres'], ['C3', 'uno']]);
});

test('simulado: la pasada 1 saca del fixture los pasajes que están en el bloque', () => {
  const fixture = loadHooksFixtures()[0];
  const first = (JSON.parse(fixture).pasajes as { pasaje_completo: string }[])[0];
  const withPassage = JSON.parse(mockCandidates(fixture, `[p. 4] bla bla\n${first.pasaje_completo}\nfin`, '30–32'));
  // El fixture tiene otro pasaje que empieza igual (rank 6): pueden salir los dos
  assert.ok(withPassage.candidatos.length >= 1);
  assert.equal(normalizeText(withPassage.candidatos[0].pasaje_completo), normalizeText(first.pasaje_completo));
  // Otro libro: propone un trozo real del bloque para que el flujo siga
  const other = JSON.parse(mockCandidates(fixture, `[p. 9] ${filler(40)}\n${filler(30)}`, '1–3'));
  assert.equal(other.candidatos.length, 1);
  assert.equal(other.candidatos[0].pagina_inicio, '9');
  assert.doesNotMatch(other.candidatos[0].pasaje_completo, /\[p\./);
});

test('el fixture de hooks cumple el formato de prompts/04_hooks.md', () => {
  const parsed = parseModelJson(loadHooksFixtures()[0], HooksSchema, 'fixture');
  assert.ok(parsed.pasajes.length >= 5);
  for (const p of parsed.pasajes) {
    assert.equal(p.hooks.length, 1);
    assert.ok(p.cuerpo.length > 0);
  }
});
