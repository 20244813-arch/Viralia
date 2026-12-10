import { useCallback, useEffect, useState } from 'react';
import type { SyncReport, VideoListResponse } from '../../../shared/airtable';
import AirtablePanel from '../components/AirtablePanel';
import { getVideos, syncAirtable, type VideoFilters } from '../api';

const fmt = (n: number | null) => (n == null ? '—' : n.toLocaleString('es-PE'));
const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString('es-PE', { timeZone: 'UTC', day: '2-digit', month: 'short', year: 'numeric' }) : '—';

const INITIAL: VideoFilters = { fuente: 'todas', plataforma: 'todas', minViews: '', maxViews: '', orden: 'views', page: 1 };

function SyncSummary({ report }: { report: SyncReport }) {
  return (
    <div className="mt-3 space-y-2 text-sm">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-stone-700">
        <span>Nuevos: <strong>{report.created}</strong></span>
        <span>Actualizados: <strong>{report.updated}</strong></span>
        <span>Sin cambios: <strong>{report.unchanged}</strong></span>
        <span>Fusionados entre fuentes: <strong>{report.mergedAcrossSources}</strong></span>
        <span>Total en la base: <strong>{report.totalVideos}</strong></span>
      </div>
      <ul className="space-y-1">
        {report.sources.map((s) => (
          <li key={s.kind}>
            <span className="font-medium">{s.kind === 'PROPIA' ? 'Fuente propia' : 'Fuente externa'}</span>{' '}
            <span className="text-stone-500">
              "{s.table}"{s.view ? ` / vista "${s.view}"` : ''}
            </span>
            : {s.read} leídos ({s.pages} pág.), {s.valid} válidos, {s.skipped.length} descartados, {s.storedVideos} en la base
            {s.skipped.length > 0 && (
              <details className="ml-4 text-stone-600">
                <summary className="cursor-pointer">Ver descartados</summary>
                <ul className="list-disc pl-5">
                  {s.skipped.map((x) => (
                    <li key={x.recordId}>
                      <code>{x.recordId}</code>: {x.reason}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {s.warnings.length > 0 && (
              <details className="ml-4 text-amber-700">
                <summary className="cursor-pointer">{s.warnings.length} guardados con datos vacíos o inválidos</summary>
                <ul className="list-disc pl-5">
                  {s.warnings.map((x, i) => (
                    <li key={i}>
                      <code>{x.recordId}</code>: {x.reason}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-stone-400">Sincronizado: {new Date(report.finishedAt).toLocaleString('es-PE')}</p>
    </div>
  );
}

export default function Virales() {
  const [filters, setFilters] = useState<VideoFilters>(INITIAL);
  const [data, setData] = useState<VideoListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncReport, setSyncReport] = useState<SyncReport | null>(null);

  const load = useCallback(async (f: VideoFilters) => {
    setLoading(true);
    setError(null);
    try {
      setData(await getVideos(f));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cargar la lista');
    } finally {
      setLoading(false);
    }
  }, []);

  // Recarga al cambiar filtros (con una pequeña espera para los campos de views)
  useEffect(() => {
    const t = setTimeout(() => void load(filters), 300);
    return () => clearTimeout(t);
  }, [filters, load]);

  const set = (patch: Partial<VideoFilters>) => setFilters((f) => ({ ...f, page: 1, ...patch }));

  const sync = async () => {
    setSyncing(true);
    setSyncError(null);
    try {
      setSyncReport(await syncAirtable());
      await load(filters);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Falló la sincronización');
    } finally {
      setSyncing(false);
    }
  };

  const report = syncReport ?? data?.lastSync ?? null;
  const counts = data?.counts;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const tabs: [VideoFilters['fuente'], string, number | undefined][] = [
    ['todas', 'Todas', counts?.all],
    ['propia', 'Propia', counts?.propia],
    ['externa', 'Externa', counts?.externa],
    ['ambas', 'En ambas', counts?.ambas],
  ];

  return (
    <section className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Virales</h1>
        <p className="mt-1 text-stone-500">
          Videos de referencia de ambas fuentes de Airtable: propios (vista de "Video Tracking") y externos ("Virales
          externos"). Un video que está en las dos fuentes aparece una sola vez.
        </p>
      </div>

      <AirtablePanel />

      <section className="rounded-xl border border-stone-200 bg-white p-5">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="font-semibold">Sincronización</h2>
          <span className="text-sm text-stone-500">Lee Airtable (sin escribir nada allí) y actualiza la base de Viralia.</span>
          <button
            onClick={() => void sync()}
            disabled={syncing}
            className="ml-auto rounded-md bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-50"
          >
            {syncing ? 'Sincronizando…' : 'Sincronizar ahora'}
          </button>
        </div>
        {syncError && <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{syncError}</p>}
        {report ? (
          <SyncSummary report={report} />
        ) : (
          <p className="mt-3 text-sm text-stone-500">Aún no se ha sincronizado desde que arrancó el servidor.</p>
        )}
      </section>

      <section className="rounded-xl border border-stone-200 bg-white p-5">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">Fuente</div>
            <div className="inline-flex overflow-hidden rounded-md border border-stone-300 text-sm">
              {tabs.map(([value, label, n]) => (
                <button
                  key={value}
                  onClick={() => set({ fuente: value })}
                  className={`px-3 py-1.5 ${filters.fuente === value ? 'bg-stone-900 text-white' : 'hover:bg-stone-50'}`}
                >
                  {label}
                  {n != null && <span className="ml-1 opacity-70">({n})</span>}
                </button>
              ))}
            </div>
          </div>
          <label className="text-sm">
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">Plataforma</div>
            <select
              value={filters.plataforma}
              onChange={(e) => set({ plataforma: e.target.value as VideoFilters['plataforma'] })}
              className="rounded-md border border-stone-300 px-2 py-1.5"
            >
              <option value="todas">Todas</option>
              <option value="TIKTOK">TikTok</option>
              <option value="INSTAGRAM">Instagram</option>
            </select>
          </label>
          <label className="text-sm">
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">Views mín.</div>
            <input
              inputMode="numeric"
              value={filters.minViews}
              onChange={(e) => set({ minViews: e.target.value.replace(/\D/g, '') })}
              placeholder="0"
              className="w-28 rounded-md border border-stone-300 px-2 py-1.5"
            />
          </label>
          <label className="text-sm">
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">Views máx.</div>
            <input
              inputMode="numeric"
              value={filters.maxViews}
              onChange={(e) => set({ maxViews: e.target.value.replace(/\D/g, '') })}
              placeholder="sin límite"
              className="w-28 rounded-md border border-stone-300 px-2 py-1.5"
            />
          </label>
          <label className="text-sm">
            <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500">Ordenar por</div>
            <select
              value={filters.orden}
              onChange={(e) => set({ orden: e.target.value as VideoFilters['orden'] })}
              className="rounded-md border border-stone-300 px-2 py-1.5"
            >
              <option value="views">Views</option>
              <option value="likes">Likes</option>
              <option value="saves">Guardados</option>
              <option value="fecha">Fecha</option>
            </select>
          </label>
          <button onClick={() => setFilters(INITIAL)} className="text-sm text-stone-500 underline">
            Limpiar filtros
          </button>
        </div>

        {error && <p className="mt-4 text-sm text-red-700">{error}</p>}

        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-stone-200 text-left text-xs uppercase tracking-wide text-stone-500">
                <th className="py-2 pr-3">Cuenta</th>
                <th className="py-2 pr-3">Plataforma</th>
                <th className="py-2 pr-3 text-right">Views</th>
                <th className="py-2 pr-3 text-right">Likes</th>
                <th className="py-2 pr-3 text-right">Guardados</th>
                <th className="py-2 pr-3">Fecha</th>
                <th className="py-2 pr-3">Fuente</th>
                <th className="py-2">Video</th>
              </tr>
            </thead>
            <tbody className={loading ? 'opacity-50' : ''}>
              {data?.items.map((v) => (
                <tr key={v.id} className="border-b border-stone-100">
                  <td className="py-2 pr-3 font-medium">@{v.account}</td>
                  <td className="py-2 pr-3">{v.platform === 'TIKTOK' ? 'TikTok' : 'Instagram'}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">
                    {fmt(v.views)}
                    {v.usesAltMetric && <span className="ml-1 text-xs text-stone-400" title="Sin views: se usan likes">*</span>}
                  </td>
                  <td className="py-2 pr-3 text-right tabular-nums">{fmt(v.likes)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{fmt(v.saves)}</td>
                  <td className="py-2 pr-3 whitespace-nowrap">{fmtDate(v.publishedAt)}</td>
                  <td className="py-2 pr-3">
                    <div className="flex gap-1">
                      {v.sources.map((s) => (
                        <span
                          key={s}
                          className={`rounded px-1.5 py-0.5 text-xs font-medium ${s === 'PROPIA' ? 'bg-sky-100 text-sky-800' : 'bg-violet-100 text-violet-800'}`}
                        >
                          {s === 'PROPIA' ? 'Propia' : 'Externa'}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td className="py-2">
                    <a href={v.url} target="_blank" rel="noreferrer" className="text-sky-700 underline">
                      Abrir
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && data.items.length === 0 && (
            <p className="py-8 text-center text-sm text-stone-500">
              {data.counts.all === 0 ? 'Aún no hay videos. Pulsa "Sincronizar ahora".' : 'Ningún video coincide con los filtros.'}
            </p>
          )}
        </div>

        {data && data.total > 0 && (
          <div className="mt-4 flex items-center gap-3 text-sm text-stone-600">
            <span>
              {data.total.toLocaleString('es-PE')} video(s) · página {data.page} de {pages}
            </span>
            <button
              disabled={filters.page <= 1}
              onClick={() => setFilters((f) => ({ ...f, page: f.page - 1 }))}
              className="rounded border border-stone-300 px-2 py-1 disabled:opacity-40"
            >
              Anterior
            </button>
            <button
              disabled={filters.page >= pages}
              onClick={() => setFilters((f) => ({ ...f, page: f.page + 1 }))}
              className="rounded border border-stone-300 px-2 py-1 disabled:opacity-40"
            >
              Siguiente
            </button>
          </div>
        )}
      </section>
    </section>
  );
}
