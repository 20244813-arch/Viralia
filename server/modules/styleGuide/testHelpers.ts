import { PDFDocument } from 'pdf-lib';

// Material de prueba para la guía de estilo: exportaciones de ChatGPT y PDF generados al vuelo (sin archivos reales).

/** PDF de `pages` páginas; el ancho de cada página es base + i, para comprobar el orden después de dividir. */
export async function makePdf(pages: number, widthBase = 200): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([widthBase + i, 400]);
    page.drawText(`pagina ${i + 1}`, { x: 10, y: 380, size: 10 });
  }
  return doc.save();
}

/** Anchos de las páginas de un PDF (en orden). */
export async function pageWidths(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => Math.round(p.getWidth()));
}

type Msg = { role: 'user' | 'assistant' | 'system' | 'tool'; text: string | unknown[]; hidden?: boolean; type?: string };

/** Una conversación con el formato de conversations.json (árbol "mapping"); `branch` agrega una rama editada. */
export function exportedConversation(title: string, msgs: Msg[], opts: { branch?: Msg; createTime?: number } = {}) {
  const mapping: Record<string, unknown> = {
    root: { id: 'root', message: null, parent: null, children: ['m0'] },
  };
  msgs.forEach((m, i) => {
    mapping[`m${i}`] = {
      id: `m${i}`,
      message: {
        author: { role: m.role },
        content: { content_type: m.type ?? (Array.isArray(m.text) ? 'multimodal_text' : 'text'), parts: Array.isArray(m.text) ? m.text : [m.text] },
        metadata: m.hidden ? { is_visually_hidden_from_conversation: true } : {},
      },
      parent: i === 0 ? 'root' : `m${i - 1}`,
      children: i + 1 < msgs.length ? [`m${i + 1}`] : [],
    };
  });
  let current = `m${msgs.length - 1}`;
  if (opts.branch) {
    // Rama editada que sale del penúltimo mensaje: es la que se ve en ChatGPT (current_node)
    const parent = `m${msgs.length - 2}`;
    mapping.edit = {
      id: 'edit',
      message: { author: { role: opts.branch.role }, content: { content_type: 'text', parts: [opts.branch.text] }, metadata: {} },
      parent,
      children: [],
    };
    (mapping[parent] as { children: string[] }).children.push('edit');
    current = 'edit';
  }
  return { title, create_time: opts.createTime ?? 1_765_000_000, update_time: 1_765_000_100, mapping, current_node: current };
}

export const sampleConversation = () =>
  exportedConversation(
    'Hooks mafia romance',
    [
      { role: 'system', text: 'instrucciones del sistema', hidden: true },
      { role: 'user', text: 'Escríbeme hooks para la escena del helicóptero. Que no suelten el payoff.' },
      { role: 'assistant', text: 'NO BECAUSE WDYM his pr3.gnant wife c0vghs ONCE and he calls his helicopter???' },
      { role: 'user', text: ['Mira esta captura de un viral:', { content_type: 'image_asset_pointer', asset_pointer: 'file-1' }] },
      { role: 'tool', text: 'salida de herramienta' },
      { role: 'assistant', text: 'HIM: Ruthless Italian Mafia Don… ALSO HIM: The SECOND his PREGNANT wife starts feeling unwell...' },
      { role: 'user', text: 'Ese sí, me encanta.' },
    ],
    { branch: { role: 'user', text: 'Ese sí, me encanta. Guárdalo como aprobado.' } },
  );

/** chat.html como lo genera la exportación: los datos van en "var jsonData = [...]" con más script alrededor. */
export function chatHtml(conversations: unknown[]): string {
  return `<!DOCTYPE html><html><head><title>ChatGPT Data Export</title></head><body><div id="root"></div>
<script>
var jsonData = ${JSON.stringify(conversations)};
function getConversationMessages(conversation) { var messages = []; return messages; }
</script></body></html>`;
}
