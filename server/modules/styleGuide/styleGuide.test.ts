import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ExportFormatError, parseChatgptExport, parseChatHtml, parseConversationsJson } from '../../../shared/chatgptExport.js';
import { TemporaryAnalysisError, ZERO_USAGE } from '../analysis/analyzer.js';
import { buildStyleGuide } from './build.js';
import { createMockStyleGuideGenerator, loadGuideFixtures, type StyleGuideGenerator, type StyleGuideRequest } from './generator.js';
import { PdfInputError, planPdfParts } from './pdf.js';
import { renderGuidePrompt, splitText, type ConversationPart } from './prompt.js';
import { mergeGuidesInCode, parseStyleGuide, StyleGuideSchema } from './schema.js';
import { chatHtml, exportedConversation, makePdf, pageWidths, sampleConversation } from './testHelpers.js';

// Guía de estilo sin base de datos: lectores de exportación, división de PDF, prompts y armado de la guía.

const fixture = () => parseStyleGuide(loadGuideFixtures()[0]);
const textPart = (text: string): ConversationPart => ({ kind: 'texto', text });

/** Generador que anota cada pedido y devuelve, en orden, las respuestas dadas (texto o error). */
function recording(responses?: (string | Error)[]) {
  const requests: StyleGuideRequest[] = [];
  const mock = createMockStyleGuideGenerator({ delayMs: 0 });
  let i = 0;
  const g: StyleGuideGenerator = {
    ...mock,
    async call(req, attempt) {
      requests.push(req);
      if (responses && i < responses.length) {
        const r = responses[i++];
        if (r instanceof Error) throw r;
        return { text: r, model: mock.model, usage: ZERO_USAGE };
      }
      return mock.call(req, attempt);
    },
  };
  return { g, requests };
}

// ---------- Fixture ----------

test('la guía real de fixtures/guia cumple el formato de prompts/06_guia_estilo.md y trae todas las secciones', () => {
  const g = fixture();
  assert.ok(g.tono.length > 50 && g.largo.length > 50);
  assert.equal(g.reglas.length, 25);
  assert.equal(g.estructuras.length, 13);
  assert.equal(g.ejemplos_corregidos.length, 10);
  assert.ok(g.usar.length && g.evitar.length && g.ejemplos_aprobados.length);
  assert.ok(StyleGuideSchema.safeParse(g).success);
});

// ---------- Exportación de ChatGPT ----------

test('conversations.json: lista las conversaciones por título y saca el hilo visible (rama editada, sin system ni tool)', () => {
  const other = exportedConversation('Otra conversación', [
    { role: 'user', text: 'Hola' },
    { role: 'assistant', text: 'Hola, ¿en qué te ayudo?' },
  ]);
  const convs = parseConversationsJson(JSON.stringify([sampleConversation(), other]));
  assert.deepEqual(
    convs.map((c) => c.title),
    ['Hooks mafia romance', 'Otra conversación'],
  );
  const c = convs[0];
  assert.equal(c.date, '2025-12-06');
  assert.match(c.text, /^PERSONA:\nEscríbeme hooks/);
  assert.match(c.text, /ASISTENTE:\nHIM: Ruthless Italian Mafia Don/);
  assert.match(c.text, /\[imagen adjunta\]/);
  assert.match(c.text, /Guárdalo como aprobado\.$/); // la rama editada (current_node), no la original
  assert.ok(!c.text.includes('instrucciones del sistema') && !c.text.includes('salida de herramienta'));
  assert.equal(c.messages, 5);
});

test('chat.html: lee los datos de "var jsonData", aunque los textos traigan corchetes, llaves y comillas', () => {
  const tricky = exportedConversation('Con símbolos', [
    { role: 'user', text: 'Usa [TROPE]? Worse. y "comillas" y {llaves} y ]; </script' },
    { role: 'assistant', text: 'Listo: NO BC WDYM ??? ]]] }}}' },
  ]);
  const convs = parseChatHtml(chatHtml([sampleConversation(), tricky]));
  assert.equal(convs.length, 2);
  assert.match(convs[1].text, /\{llaves\} y \]; <\/script/);
  assert.deepEqual(
    parseChatgptExport('chat.html', chatHtml([tricky])).map((c) => c.title),
    ['Con símbolos'],
  );
});

test('exportación inválida: mensajes claros', () => {
  assert.throws(() => parseConversationsJson('no es json'), ExportFormatError);
  assert.throws(() => parseConversationsJson('[{"title":"x"}]'), /No se encontraron conversaciones/);
  assert.throws(() => parseChatHtml('<html><body>hola</body></html>'), /jsonData/);
});

// ---------- PDF ----------

test('varios PDF: se respeta el orden elegido (parte 1, parte 2, parte 3) y caben en una sola parte', async () => {
  const files = [
    { name: 'parte1.pdf', bytes: await makePdf(3, 200) },
    { name: 'parte2.pdf', bytes: await makePdf(2, 300) },
    { name: 'parte3.pdf', bytes: await makePdf(4, 400) },
  ];
  const parts = await planPdfParts(files);
  assert.equal(parts.length, 1);
  assert.deepEqual(
    parts[0].segments.map((s) => s.name),
    ['parte1.pdf', 'parte2.pdf', 'parte3.pdf'],
  );
  // Cada archivo completo va tal cual (sin volver a generarlo)
  assert.equal(parts[0].segments[1].bytes, files[1].bytes);
  // El orden de las páginas es el elegido: 200,201,202 · 300,301 · 400…403
  const widths = (await Promise.all(parts[0].segments.map((s) => pageWidths(s.bytes)))).flat();
  assert.deepEqual(widths, [200, 201, 202, 300, 301, 400, 401, 402, 403]);
});

test('un PDF de 250 páginas se divide en partes de 100 páginas, en orden y sin perder ninguna', async () => {
  const parts = await planPdfParts([{ name: 'larga.pdf', bytes: await makePdf(250, 1000) }]);
  assert.deepEqual(
    parts.map((p) => p.pages),
    [100, 100, 50],
  );
  assert.deepEqual(
    parts.map((p) => [p.segments[0].fromPage, p.segments[0].toPage]),
    [
      [1, 100],
      [101, 200],
      [201, 250],
    ],
  );
  const widths = (await Promise.all(parts.map((p) => pageWidths(p.segments[0].bytes)))).flat();
  assert.deepEqual(
    widths,
    Array.from({ length: 250 }, (_, i) => 1000 + i),
  );
});

test('un PDF que pesa más que el máximo por parte se divide por tamaño; un archivo que no es PDF se rechaza', async () => {
  const bytes = await makePdf(12, 500);
  const parts = await planPdfParts([{ name: 'pesado.pdf', bytes }], { maxBytes: Math.floor(bytes.byteLength / 3) });
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.bytes <= Math.floor(bytes.byteLength / 3)));
  assert.equal(
    parts.reduce((n, p) => n + p.pages, 0),
    12,
  );
  const widths = (await Promise.all(parts.flatMap((p) => p.segments.map((s) => pageWidths(s.bytes))))).flat();
  assert.deepEqual(
    widths,
    Array.from({ length: 12 }, (_, i) => 500 + i),
  );
  await assert.rejects(planPdfParts([{ name: 'foto.pdf', bytes: new TextEncoder().encode('no soy un pdf') }]), PdfInputError);
});

// ---------- Prompt ----------

test('prompt: rellena la conversación y el manuscrito opcional; "$&" o "{conversacion}" en el texto quedan tal cual', () => {
  const tpl = 'A <c>{conversacion}</c>{manuscrito_opcional} B';
  const sinLibro = renderGuidePrompt(textPart('dijo $& y {conversacion} y $$'), { template: tpl });
  assert.equal(sinLibro, 'A <c>dijo $& y {conversacion} y $$</c> B');
  const conLibro = renderGuidePrompt(textPart('hola'), { template: tpl, manuscript: { title: 'Mi libro', text: 'Capítulo 1. Ella lo apuñaló.' } });
  assert.match(conLibro, /<manuscrito>Capítulo 1\. Ella lo apuñaló\.<\/manuscrito>/);
  assert.match(conLibro, /No saques reglas del manuscrito/);
  // El archivo real del prompt tiene los dos huecos
  const real = renderGuidePrompt(textPart('CONVERSACION_X'));
  assert.ok(real.includes('CONVERSACION_X') && !real.includes('{manuscrito_opcional}') && !real.includes('{conversacion}'));
});

test('texto muy largo: se divide en partes consecutivas cortando entre mensajes', () => {
  const msg = (i: number) => `PERSONA:\nmensaje ${i} ${'x'.repeat(80)}`;
  const text = Array.from({ length: 40 }, (_, i) => msg(i)).join('\n\n');
  const parts = splitText(text, 1000);
  assert.ok(parts.length > 3);
  assert.equal(parts.join('\n\n'), text);
  assert.ok(parts.every((p) => p.startsWith('PERSONA:')));
});

// ---------- Armado de la guía ----------

test('texto pegado → una guía LISTO (modo simulado, una sola llamada)', async () => {
  const { g, requests } = recording();
  const out = await buildStyleGuide([textPart('PERSONA:\nhola\n\nASISTENTE:\nhook')], g);
  assert.equal(out.status, 'LISTO');
  assert.equal(out.mergedBy, 'unica');
  assert.deepEqual(out.data, fixture());
  assert.equal(requests.length, 1);
  assert.equal(requests[0].documents.length, 0);
});

test('varias partes (PDF) → una sola guía: cada parte lleva sus PDF en orden y al final se combinan', async () => {
  const pdfs = await planPdfParts(
    [
      { name: 'p1.pdf', bytes: await makePdf(150, 200) },
      { name: 'p2.pdf', bytes: await makePdf(10, 600) },
    ],
  );
  const { g, requests } = recording();
  const out = await buildStyleGuide(
    pdfs.map((pdf) => ({ kind: 'pdf', pdf })),
    g,
  );
  assert.equal(out.status, 'LISTO');
  assert.equal(out.parts, 2);
  assert.equal(out.mergedBy, 'modelo');
  assert.deepEqual(
    requests.map((r) => r.kind),
    ['guia', 'guia', 'combinar'],
  );
  assert.deepEqual(
    requests[1].documents.map((d) => d.name),
    ['p1.pdf', 'p2.pdf'],
  );
  assert.match(requests[0].prompt, /parte 1 de 2/);
  assert.match(requests[1].prompt, /"p1\.pdf" \(páginas 101–150 de 150\), "p2\.pdf"/);
  assert.equal(requests[2].partials!.length, 2);
  assert.deepEqual(out.data, fixture()); // dos partes iguales → la unión no duplica nada
});

test('JSON inválido → se reintenta 2 veces y luego ERROR con el motivo', async () => {
  const { g, requests } = recording(['nada', '{"tono": ""}', '{"tono": "x"}']);
  const out = await buildStyleGuide([textPart('conversación')], g);
  assert.equal(out.status, 'ERROR');
  assert.equal(requests.length, 3);
  assert.match(out.error!, /3 intentos/);
});

test('si la combinación con el modelo falla, se usa la unión en código y la guía igual queda LISTO', async () => {
  const valid = loadGuideFixtures()[0];
  const { g } = recording([valid, valid, 'roto', 'roto', 'roto']);
  const out = await buildStyleGuide([textPart('parte uno'), textPart('parte dos')], g);
  assert.equal(out.status, 'LISTO');
  assert.equal(out.mergedBy, 'codigo');
  assert.deepEqual(out.data, fixture());
});

test('error temporal (límite de uso): se espera y se reintenta; los datos nunca pasan por la cola', async () => {
  const { g, requests } = recording([new TemporaryAnalysisError('429')]);
  const out = await buildStyleGuide([textPart('conversación')], g, { temporaryDelaysMs: [0] });
  assert.equal(out.status, 'LISTO');
  assert.equal(requests.length, 2);
  const { g: g2 } = recording([new TemporaryAnalysisError('429'), new TemporaryAnalysisError('429')]);
  await assert.rejects(buildStyleGuide([textPart('conversación')], g2, { temporaryDelaysMs: [0] }), TemporaryAnalysisError);
});

test('unión en código: sin repetidos; lo aprobado que después se corrigió sale de "aprobados"; tono de la última parte', () => {
  const base = fixture();
  const a = { ...base, tono: 'tono A', ejemplos_aprobados: ['hook 1', 'hook 2'], ejemplos_corregidos: [] };
  const b = {
    ...base,
    tono: 'tono B',
    reglas: [...base.reglas, 'regla nueva'],
    ejemplos_aprobados: ['hook 2', 'hook 3'],
    ejemplos_corregidos: [{ antes: 'hook 1', por_que_no: 'quema el payoff', despues: 'hook 1b' }],
  };
  const m = mergeGuidesInCode([a, b]);
  assert.equal(m.tono, 'tono B');
  assert.equal(m.reglas.length, base.reglas.length + 1);
  assert.deepEqual(m.ejemplos_aprobados, ['hook 2', 'hook 3']);
  assert.equal(m.ejemplos_corregidos.length, 1);
});
