// npm run sync:airtable: lee ambas fuentes de Airtable (solo lectura) y las guarda en la base de DATABASE_URL.
// Con --json imprime el reporte completo.
import { connectWithRetry, prisma } from '../db.js';
import '../queue/jobs.js';
import { runAirtableSync } from '../modules/airtable/service.js';

try {
  await connectWithRetry();
  const r = await runAirtableSync();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(r, null, 2));
  } else {
    for (const s of r.sources) {
      console.log(
        `\n${s.kind} · "${s.table}"${s.view ? ` / vista "${s.view}"` : ''}\n` +
          `  leídos: ${s.read} (${s.pages} página(s))  válidos: ${s.valid}  descartados: ${s.skipped.length}  con avisos: ${s.warnings.length}\n` +
          `  videos con esta fuente en la base: ${s.storedVideos}`,
      );
      for (const x of s.skipped.slice(0, 10)) console.log(`  - descartado ${x.recordId}: ${x.reason}`);
      for (const x of s.warnings.slice(0, 10)) console.log(`  - aviso ${x.recordId}: ${x.reason}`);
    }
    console.log(
      `\nNuevos: ${r.created}  Actualizados: ${r.updated}  Sin cambios: ${r.unchanged}\n` +
        `Fusionados entre fuentes: ${r.mergedAcrossSources}  Repetidos dentro de una fuente: ${r.duplicatesWithinSource}\n` +
        `Total de videos en la base: ${r.totalVideos}\n` +
        `Encolados para análisis: ${r.analysisEnqueued ?? 0}` +
        (r.analysisEnqueued ? ' (los procesa el servidor: npm run dev)' : ''),
    );
    for (const w of r.schemaWarnings) console.log(`Aviso de esquema: ${w}`);
  }
} catch (err) {
  console.error('Sincronización fallida:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
