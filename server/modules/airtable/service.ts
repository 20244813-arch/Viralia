import type { SyncReport } from '../../../shared/airtable.js';
import { enqueuePendingAnalyses } from '../analysis/service.js';
import { loadMapping } from './mapping.js';
import { prismaVideoStore } from './prismaStore.js';
import { airtableSettings, getAirtableClient } from './status.js';
import { syncAirtable } from './sync.js';

// Sincronización desde la app y desde npm run sync:airtable. Una sola a la vez.

let lastSync: SyncReport | null = null;
let running: Promise<SyncReport> | null = null;

export function runAirtableSync(): Promise<SyncReport> {
  running ??= (async () => {
    const client = getAirtableClient();
    if (!client) throw new Error('Airtable no está configurado: faltan AIRTABLE_TOKEN o AIRTABLE_BASE_ID.');
    const report = await syncAirtable({
      client,
      mapping: loadMapping(),
      settings: airtableSettings(),
      store: prismaVideoStore,
    });
    // Los videos nuevos (sin análisis) se encolan para analizar. Los ya analizados no se tocan.
    try {
      report.analysisEnqueued = (await enqueuePendingAnalyses()).enqueued;
    } catch (err) {
      console.warn(`[análisis] no se pudieron encolar los videos nuevos: ${err instanceof Error ? err.message : err}`);
    }
    lastSync = report;
    console.log(
      `[airtable] sincronizado: ${report.sources.map((s) => `${s.kind} ${s.read} leídos/${s.valid} válidos/${s.skipped.length} descartados`).join(', ')}; ` +
        `${report.created} nuevos, ${report.updated} actualizados, ${report.unchanged} sin cambios, ${report.mergedAcrossSources} fusionados; ` +
        `${report.analysisEnqueued ?? 0} encolados para análisis`,
    );
    return report;
  })().finally(() => {
    running = null;
  });
  return running;
}

export const getLastSync = () => lastSync;
export const isSyncRunning = () => running != null;
