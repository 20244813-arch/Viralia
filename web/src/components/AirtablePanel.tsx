import { useState } from 'react';
import type { CheckItem } from '../../../shared/airtable';
import { useAirtableStatus } from '../airtableStatus';

const FUENTE_LABEL = { propia: 'Fuente propia', externa: 'Fuente externa', hooks: 'Hooks' } as const;

const STATUS = {
  ok: { text: 'OK', badge: 'bg-emerald-100 text-emerald-800' },
  aviso: { text: 'Aviso', badge: 'bg-amber-100 text-amber-800' },
  error: { text: 'Error', badge: 'bg-red-100 text-red-800' },
} as const;

function groupChecks(checks: CheckItem[]) {
  const groups = new Map<string, CheckItem[]>();
  for (const c of checks) groups.set(c.where, [...(groups.get(c.where) ?? []), c]);
  return [...groups.entries()];
}

/** Detalle de "Verificar Airtable": cada comprobación con su resultado y qué corregir. */
export default function AirtablePanel() {
  const { report, loading, error, verify } = useAirtableStatus();
  const [showOk, setShowOk] = useState(false);
  const checks = report?.checks ?? [];
  const errors = checks.filter((c) => c.status === 'error').length;
  const warnings = checks.filter((c) => c.status === 'aviso').length;
  const oks = checks.length - errors - warnings;

  let summary: { text: string; tone: string };
  if (error) summary = { text: error, tone: 'text-red-700' };
  else if (!report) summary = { text: 'Verificando…', tone: 'text-stone-500' };
  else if (report.fatal) summary = { text: report.fatal, tone: 'text-red-700' };
  else if (errors) summary = { text: `${errors} error(es), ${warnings} aviso(s), ${oks} OK`, tone: 'text-red-700' };
  else if (warnings) summary = { text: `Todo correcto, con ${warnings} aviso(s) · ${oks} OK`, tone: 'text-amber-700' };
  else summary = { text: `Todo correcto · ${oks} comprobaciones OK`, tone: 'text-emerald-700' };

  const visible = showOk ? checks : checks.filter((c) => c.status !== 'ok');

  return (
    <section className="rounded-xl border border-stone-200 bg-white p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="font-semibold">Conexión con Airtable</h2>
        <span className={`text-sm font-medium ${summary.tone}`}>{summary.text}</span>
        <button
          onClick={() => void verify()}
          disabled={loading}
          className="ml-auto rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium hover:bg-stone-50 disabled:opacity-50"
        >
          {loading ? 'Verificando…' : 'Verificar Airtable'}
        </button>
      </div>

      {report && report.tables.length > 0 && (
        <ul className="mt-4 flex flex-wrap gap-2 text-sm">
          {report.tables.map((t) => (
            <li
              key={t.fuente}
              className={`rounded-full px-3 py-1 ${t.found ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}
            >
              {FUENTE_LABEL[t.fuente]}: {t.name ? `"${t.name}"` : 'sin configurar'} {t.found ? '✓' : '✗'}
            </li>
          ))}
        </ul>
      )}

      {checks.length > 0 && (
        <div className="mt-4">
          <label className="flex items-center gap-2 text-sm text-stone-600">
            <input type="checkbox" checked={showOk} onChange={(e) => setShowOk(e.target.checked)} />
            Mostrar también las {oks} comprobaciones OK
          </label>
          {visible.length === 0 && <p className="mt-3 text-sm text-emerald-700">Sin errores ni avisos.</p>}
          <div className="mt-3 space-y-4">
            {groupChecks(visible).map(([where, items]) => (
              <div key={where}>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-stone-500">{where}</h3>
                <ul className="mt-1 divide-y divide-stone-100 text-sm">
                  {items.map((c, i) => (
                    <li key={i} className="flex gap-3 py-1.5">
                      <span className={`h-fit w-14 shrink-0 rounded px-1.5 py-0.5 text-center text-xs font-semibold ${STATUS[c.status].badge}`}>
                        {STATUS[c.status].text}
                      </span>
                      <div>
                        <div className="font-medium">{c.label}</div>
                        {c.status !== 'ok' && <div className="text-stone-700">{c.message}</div>}
                        {c.status === 'ok' && c.message !== 'OK' && <div className="text-stone-500">{c.message}</div>}
                        {c.fix && <div className="text-stone-500">Qué corregir: {c.fix}</div>}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      )}

      {report && (
        <p className="mt-4 text-xs text-stone-400">
          Última verificación: {new Date(report.checkedAt).toLocaleString('es-PE')}. Solo lectura: no se escribe nada en
          Airtable. Los nombres de campo se editan en config/airtable-fields.json.
        </p>
      )}
    </section>
  );
}
