import { useAirtableStatus } from '../airtableStatus';

const FUENTE_LABEL = { propia: 'Fuente propia', externa: 'Fuente externa', hooks: 'Hooks' } as const;

/** Detalle de la verificación de Airtable con el botón "Verificar Airtable". */
export default function AirtablePanel() {
  const { report, loading, error, verify } = useAirtableStatus();
  const errors = report?.problems.filter((p) => p.severity === 'error') ?? [];
  const warnings = report?.problems.filter((p) => p.severity === 'aviso') ?? [];

  let summary: { text: string; tone: string };
  if (error) summary = { text: error, tone: 'text-red-700' };
  else if (!report) summary = { text: 'Verificando…', tone: 'text-stone-500' };
  else if (report.fatal) summary = { text: report.fatal, tone: 'text-red-700' };
  else if (errors.length) summary = { text: `${errors.length} error(es) en el mapeo`, tone: 'text-red-700' };
  else if (warnings.length) summary = { text: `Mapeo correcto, con ${warnings.length} aviso(s)`, tone: 'text-amber-700' };
  else summary = { text: 'Mapeo correcto: todos los campos existen', tone: 'text-emerald-700' };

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

      {report && report.problems.length > 0 && (
        <ul className="mt-4 space-y-2 text-sm">
          {[...errors, ...warnings].map((p, i) => (
            <li
              key={i}
              className={`rounded-md border-l-4 px-3 py-2 ${
                p.severity === 'error' ? 'border-red-600 bg-red-50' : 'border-amber-500 bg-amber-50'
              }`}
            >
              <span className="font-semibold">{p.severity === 'error' ? 'Error' : 'Aviso'}</span>
              <span className="text-stone-500"> · {p.where}</span>
              <div>{p.message}</div>
            </li>
          ))}
        </ul>
      )}

      {report && (
        <p className="mt-4 text-xs text-stone-400">
          Última verificación: {new Date(report.checkedAt).toLocaleString('es-PE')}. Los nombres de campo se editan en
          config/airtable-fields.json.
        </p>
      )}
    </section>
  );
}
