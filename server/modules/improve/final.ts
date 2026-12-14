import type { AirtableSendState, AirtableSendStatus, FinalSummary } from '../../../shared/improve.js';

// Helpers puros del historial de versiones (sin base de datos): etiquetas y resumen de la versión FINAL.

export interface VersionRow {
  id: string;
  origin: 'GENERADO' | 'CHAT' | 'MANUAL';
  position: number | null;
  text: string;
  body: string | null;
  isFinal: boolean;
  createdAt: Date;
}

export interface HookAirtableRow {
  airtableRecordId: string | null;
  airtableStatus: string | null;
  airtableError: string | null;
  airtableSentAt: Date | null;
  airtableSkipped: string[];
}

/** "Hook", "Variación 2", "Chat 3" (las del chat se numeran por orden de creación). */
export function versionLabels(versions: VersionRow[]): Map<string, string> {
  const labels = new Map<string, string>();
  let chat = 0;
  for (const v of [...versions].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    if (v.origin === 'GENERADO') labels.set(v.id, v.position === 0 ? 'Hook' : `Variación ${v.position}`);
    else labels.set(v.id, `${v.origin === 'CHAT' ? 'Chat' : 'Manual'} ${++chat}`);
  }
  return labels;
}

/** Orden del panel: hook, variaciones y luego las del chat en orden de creación. */
export function sortVersions<T extends VersionRow>(versions: T[]): T[] {
  return [...versions].sort((a, b) => {
    const ga = a.origin === 'GENERADO' ? 0 : 1;
    const gb = b.origin === 'GENERADO' ? 0 : 1;
    if (ga !== gb) return ga - gb;
    if (ga === 0) return (a.position ?? 0) - (b.position ?? 0);
    return a.createdAt.getTime() - b.createdAt.getTime();
  });
}

export function airtableState(h: HookAirtableRow): AirtableSendState | null {
  if (!h.airtableStatus) return null;
  return {
    status: h.airtableStatus as AirtableSendStatus,
    recordId: h.airtableRecordId,
    error: h.airtableError,
    sentAt: h.airtableSentAt?.toISOString() ?? null,
    skipped: h.airtableSkipped,
  };
}

export function finalSummary(versions: VersionRow[], hook: HookAirtableRow, passageBody: string): FinalSummary | null {
  const final = versions.find((v) => v.isFinal);
  if (!final) return null;
  return {
    versionId: final.id,
    label: versionLabels(versions).get(final.id) ?? '',
    hook: final.text,
    body: final.body ?? passageBody,
    airtable: airtableState(hook),
  };
}
