// Lector de la exportación de ChatGPT (conversations.json o chat.html).
// Corre en el navegador: el archivo completo, que puede traer muchas conversaciones privadas,
// nunca se sube; solo se envía al servidor el texto de la conversación elegida.
//
// Formato: una lista de conversaciones { title, create_time, mapping, current_node }. "mapping" es un árbol
// de mensajes (cada edición crea una rama); el hilo que se ve en ChatGPT va de current_node hacia la raíz.
// chat.html trae la misma lista dentro de un <script> como "var jsonData = [...]".

export interface ExportedConversation {
  index: number;
  title: string;
  /** AAAA-MM-DD, si la exportación trae la fecha */
  date: string | null;
  messages: number;
  /** El hilo como texto: "PERSONA:" / "ASISTENTE:" */
  text: string;
}

export class ExportFormatError extends Error {}

type Node = {
  message?: {
    author?: { role?: string };
    content?: { content_type?: string; parts?: unknown[]; text?: unknown };
    metadata?: Record<string, unknown>;
  } | null;
  parent?: string | null;
  children?: string[];
};
type RawConversation = { title?: unknown; create_time?: unknown; mapping?: Record<string, Node>; current_node?: unknown };

const ROLE: Record<string, string> = { user: 'PERSONA', assistant: 'ASISTENTE' };

function partText(part: unknown): string {
  if (typeof part === 'string') return part;
  if (part && typeof part === 'object') {
    const p = part as Record<string, unknown>;
    if (typeof p.text === 'string') return p.text;
    if (String(p.content_type ?? '').includes('image')) return '[imagen adjunta]';
  }
  return '';
}

function messageText(node: Node): { role: string; text: string } | null {
  const m = node.message;
  if (!m) return null;
  const role = ROLE[m.author?.role ?? ''];
  if (!role) return null; // system, tool: no son parte de la conversación visible
  if (m.metadata?.is_visually_hidden_from_conversation) return null;
  const type = m.content?.content_type ?? 'text';
  if (type !== 'text' && type !== 'multimodal_text') return null; // razonamiento, código ejecutado, navegación…
  const text = (m.content?.parts ?? []).map(partText).filter(Boolean).join('\n').trim();
  return text ? { role, text } : null;
}

/** El hilo visible: desde current_node hacia arriba (o, si falta, la primera rama desde la raíz). */
function thread(c: RawConversation): Node[] {
  const mapping = c.mapping ?? {};
  let id = typeof c.current_node === 'string' && mapping[c.current_node] ? c.current_node : null;
  if (!id) {
    // Sin current_node: baja por el primer hijo desde la raíz
    const root = Object.entries(mapping).find(([, n]) => !n.parent || !mapping[n.parent])?.[0];
    const path: Node[] = [];
    for (let cur = root; cur && mapping[cur] && path.length < 100_000; cur = mapping[cur].children?.at(-1)) {
      path.push(mapping[cur]);
    }
    return path;
  }
  const path: Node[] = [];
  const seen = new Set<string>();
  for (let cur: string | null | undefined = id; cur && mapping[cur] && !seen.has(cur); cur = mapping[cur].parent) {
    seen.add(cur);
    path.push(mapping[cur]);
  }
  return path.reverse();
}

function toConversation(c: RawConversation, index: number): ExportedConversation {
  const msgs = thread(c)
    .map(messageText)
    .filter((m): m is { role: string; text: string } => !!m);
  const created = typeof c.create_time === 'number' ? new Date(c.create_time * 1000) : null;
  return {
    index,
    title: typeof c.title === 'string' && c.title.trim() ? c.title.trim() : `Conversación ${index + 1}`,
    date: created && !Number.isNaN(created.getTime()) ? created.toISOString().slice(0, 10) : null,
    messages: msgs.length,
    text: msgs.map((m) => `${m.role}:\n${m.text}`).join('\n\n'),
  };
}

/** Extrae el arreglo JSON que empieza en `start` (respeta comillas y escapes). */
function sliceJsonArray(src: string, start: number): string {
  let depth = 0;
  let inString = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (inString) {
      if (ch === '\\') i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new ExportFormatError('El archivo HTML está incompleto: no se encontró el final de los datos de la conversación.');
}

function fromJsonValue(value: unknown): ExportedConversation[] {
  const list: unknown[] = Array.isArray(value)
    ? value
    : value && typeof value === 'object' && Array.isArray((value as { conversations?: unknown }).conversations)
      ? (value as { conversations: unknown[] }).conversations
      : value && typeof value === 'object' && (value as RawConversation).mapping
        ? [value]
        : [];
  const convs = list
    .filter((c): c is RawConversation => !!c && typeof c === 'object' && !!(c as RawConversation).mapping)
    .map(toConversation)
    .filter((c) => c.messages > 0)
    .map((c, i) => ({ ...c, index: i }));
  if (!convs.length) {
    throw new ExportFormatError('No se encontraron conversaciones en el archivo. ¿Es el conversations.json o chat.html de la exportación de ChatGPT?');
  }
  return convs;
}

/** conversations.json (o una sola conversación en JSON). */
export function parseConversationsJson(text: string): ExportedConversation[] {
  let value: unknown;
  try {
    value = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new ExportFormatError('El archivo no es un JSON válido.');
  }
  return fromJsonValue(value);
}

/** chat.html de la exportación: los datos van en "var jsonData = [...]". */
export function parseChatHtml(html: string): ExportedConversation[] {
  const marker = html.search(/jsonData\s*=\s*\[/);
  if (marker === -1) {
    throw new ExportFormatError('Este HTML no tiene el formato de chat.html de la exportación de ChatGPT (falta "jsonData").');
  }
  const start = html.indexOf('[', marker);
  let value: unknown;
  try {
    value = JSON.parse(sliceJsonArray(html, start));
  } catch (err) {
    if (err instanceof ExportFormatError) throw err;
    throw new ExportFormatError('Los datos de la conversación dentro del HTML no son JSON válido.');
  }
  return fromJsonValue(value);
}

/** Elige el lector según la extensión del archivo. */
export function parseChatgptExport(fileName: string, content: string): ExportedConversation[] {
  return /\.html?$/i.test(fileName) ? parseChatHtml(content) : parseConversationsJson(content);
}
