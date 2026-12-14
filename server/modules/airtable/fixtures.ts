import type { AirtableTable } from './client.js';
import type { VerifySettings } from './verify.js';

// Esquema real de la base "Project Tiktok" (solo las tablas que usa Viralia), leído el 2026-12-10.
// Lo usan las pruebas: así no se llama a la API real.

const f = (name: string, type: string, choices?: string[]) => ({
  id: `fld${name.replace(/\W/g, '').slice(0, 14).padEnd(14, 'x')}`,
  name,
  type,
  ...(choices ? { options: { choices: choices.map((c) => ({ id: `sel${c}`, name: c })) } } : {}),
});

export const realSchema = (): AirtableTable[] => [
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
      f('Shares', 'number'),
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
      f('Platform', 'singleSelect', ['Tiktok', 'Instagram', 'TikTok']),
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
      // Agregado en la base el 2026-12-14 (fase 8)
      f('Body', 'multilineText'),
    ],
  },
];

export const settings: VerifySettings = {
  ownView: 'viralia',
  externalTable: 'Virales externos',
  hooksTable: 'Hooks virales',
};
