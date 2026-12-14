import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { BookSummary, NewAnalysisOptions } from '../../../shared/books';
import type { PatternFilterOptions, ReferenceFiltersInput, SelectionPreview } from '../../../shared/patterns';
import { createAnalysis, getAnalysisOptions, getPatternOptions, previewPatterns, uploadBook } from '../api';
import ReferenceFilters, { INITIAL_FILTERS, input, label } from '../components/ReferenceFilters';
import { mb, toBase64 } from '../files';

const NEW_LIBRARY = '__nueva__';
const fmt = (n: number) => n.toLocaleString('es');

function BookLine({ b }: { b: BookSummary }) {
  return (
    <span className="text-sm text-stone-600">
      {b.format.toUpperCase()} · {fmt(b.words)} palabras · {b.chapters} capítulos · {fmt(b.pages)} páginas
      {b.pagesEstimated && ' (estimadas)'}
    </span>
  );
}

export default function NuevoAnalisis() {
  const navigate = useNavigate();
  const [options, setOptions] = useState<NewAnalysisOptions | null>(null);
  const [filterOptions, setFilterOptions] = useState<PatternFilterOptions | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  // Manuscrito
  const [bookId, setBookId] = useState('');
  const [uploading, setUploading] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');

  // Biblioteca
  const [library, setLibrary] = useState('');
  const [filters, setFilters] = useState<ReferenceFiltersInput>(INITIAL_FILTERS);
  const [preview, setPreview] = useState<SelectionPreview | null>(null);

  // Parámetros
  const [nPasajes, setNPasajes] = useState('');
  const [nVariaciones, setNVariaciones] = useState(4);
  const [idioma, setIdioma] = useState('inglés');
  const [spoilers, setSpoilers] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = () =>
    getAnalysisOptions()
      .then((o) => {
        setOptions(o);
        setBookId((cur) => cur || o.books[0]?.id || '');
        setLibrary((cur) => cur || o.libraries[0]?.id || NEW_LIBRARY);
      })
      .catch((e) => setMsg(e.message));

  useEffect(() => {
    void load();
    getPatternOptions().then(setFilterOptions).catch(() => {});
  }, []);

  const newLibrary = library === NEW_LIBRARY;
  useEffect(() => {
    if (!newLibrary) return;
    let stale = false;
    setPreview(null);
    const t = setTimeout(() => {
      previewPatterns(filters)
        .then((p) => !stale && setPreview(p))
        .catch((e) => !stale && setMsg(e.message));
    }, 350);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [filters, newLibrary]);

  async function onFile(file: File | undefined) {
    if (!file || !options) return;
    setMsg(null);
    if (file.size > options.limits.maxUploadMb * 1024 * 1024) {
      setMsg(`"${file.name}" pesa ${mb(file.size)}; el máximo es ${options.limits.maxUploadMb} MB.`);
      return;
    }
    setUploading(file.name);
    try {
      const book = await uploadBook({
        fileName: file.name,
        dataBase64: await toBase64(file),
        title: title.trim() || undefined,
        author: author.trim() || undefined,
      });
      await load();
      setBookId(book.id);
      setTitle('');
      setAuthor('');
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setUploading(null);
    }
  }

  const pasajesValue = nPasajes.trim() === '' ? null : Number(nPasajes);
  const pasajesValid =
    pasajesValue == null ||
    (Number.isInteger(pasajesValue) && pasajesValue >= (options?.limits.minPasajes ?? 1) && pasajesValue <= (options?.limits.maxPasajes ?? 15));
  const canRun = !!bookId && !busy && !uploading && pasajesValid && idioma.trim() && (!newLibrary || preview?.enough);

  async function run() {
    setBusy(true);
    setMsg(null);
    try {
      const a = await createAnalysis({
        bookId,
        libraryId: newLibrary ? null : library,
        newLibraryFilters: newLibrary ? filters : null,
        nPasajes: pasajesValue,
        nVariaciones,
        idioma: idioma.trim(),
        spoilers,
      });
      navigate(`/libros/${a.id}`);
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  const book = options?.books.find((b) => b.id === bookId);

  return (
    <section className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Nuevo análisis</h1>
        <p className="mt-1 text-stone-500">
          Del manuscrito a los hooks: Claude Haiku busca pasajes candidatos capítulo por capítulo, Claude Sonnet elige los mejores y
          escribe un hook con sus variaciones y el cuerpo, y luego se comprueba que cada cita exista textualmente en el libro.
        </p>
        {options?.aiMode === 'mock' ? (
          <p className="mt-2 inline-block rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
            Modo simulado: los hooks salen de fixtures/hooks (Mafia King), sin llamar a Claude ($0). La validación es real.
          </p>
        ) : options ? (
          <p className="mt-2 inline-block rounded bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-900">
            Modo live: Claude Haiku + Claude Sonnet (tiene costo)
          </p>
        ) : null}
      </div>

      <section className="rounded-xl border border-stone-200 bg-white p-5">
        <h2 className="font-semibold">1. Manuscrito</h2>
        {options?.books.length ? (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <select value={bookId} onChange={(e) => setBookId(e.target.value)} className={`${input} min-w-72`}>
              {options.books.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.title}
                  {b.author ? ` — ${b.author}` : ''}
                </option>
              ))}
            </select>
            {book && <BookLine b={book} />}
          </div>
        ) : (
          options && <p className="mt-2 text-sm text-stone-500">Todavía no hay manuscritos. Sube el primero.</p>
        )}
        <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-stone-100 pt-4">
          <label className="text-sm">
            <div className={label}>Título (opcional)</div>
            <input className={`${input} w-56`} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Se toma del archivo" />
          </label>
          <label className="text-sm">
            <div className={label}>Autor (opcional)</div>
            <input className={`${input} w-44`} value={author} onChange={(e) => setAuthor(e.target.value)} />
          </label>
          <label className="cursor-pointer rounded-md border border-stone-300 bg-stone-50 px-3 py-1.5 text-sm font-medium hover:bg-stone-100">
            {uploading ? `Extrayendo texto de ${uploading}…` : 'Subir manuscrito (PDF, DOCX o DOC)'}
            <input
              type="file"
              accept=".pdf,.docx,.doc,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              className="hidden"
              disabled={!!uploading}
              onChange={(e) => {
                void onFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </label>
        </div>
        <p className="mt-2 text-xs text-stone-500">
          Se guarda solo el texto, con sus capítulos y páginas; el archivo se descarta. En Word no hay páginas: se estiman (300 palabras
          por página).
        </p>
      </section>

      <section className="rounded-xl border border-stone-200 bg-white p-5">
        <h2 className="font-semibold">2. Videos de referencia y biblioteca de patrones</h2>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <select value={library} onChange={(e) => setLibrary(e.target.value)} className={`${input} min-w-80`}>
            {options?.libraries.map((l, i) => (
              <option key={l.id} value={l.id}>
                {i === 0 ? 'Última: ' : ''}v{l.version} · {l.videos} videos · {l.patrones ?? '—'} patrones ·{' '}
                {new Date(l.createdAt).toLocaleDateString('es')}
                {l.mock ? ' (simulada)' : ''}
              </option>
            ))}
            <option value={NEW_LIBRARY}>Nueva versión con otros filtros…</option>
          </select>
          {!newLibrary && <span className="text-sm text-stone-500">La biblioteca decide qué ángulos usar y de dónde sale el proof.</span>}
        </div>
        {newLibrary && (
          <div className="mt-4 border-t border-stone-100 pt-4">
            <ReferenceFilters options={filterOptions} filters={filters} onChange={setFilters} />
            <p className="mt-3 text-sm text-stone-700">
              {preview ? (
                <>
                  Se generará una versión nueva con <strong>{fmt(preview.videos)}</strong> videos ({fmt(preview.propios)} propios,{' '}
                  {fmt(preview.externos)} externos), ligada a este análisis.
                  {!preview.enough && <span className="text-amber-800"> Se necesitan al menos {preview.minVideos}: amplía los filtros.</span>}
                </>
              ) : (
                <span className="text-stone-400">Calculando…</span>
              )}
            </p>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-stone-200 bg-white p-5">
        <h2 className="font-semibold">3. Hooks</h2>
        <div className="mt-3 flex flex-wrap items-end gap-4">
          <label className="text-sm">
            <div className={label}>Pasajes</div>
            <input
              type="number"
              min={options?.limits.minPasajes ?? 1}
              max={options?.limits.maxPasajes ?? 15}
              className={`${input} w-24 ${pasajesValid ? '' : 'border-red-400'}`}
              value={nPasajes}
              onChange={(e) => setNPasajes(e.target.value)}
              placeholder="auto"
            />
          </label>
          <label className="text-sm">
            <div className={label}>Variaciones por hook</div>
            <select value={nVariaciones} onChange={(e) => setNVariaciones(Number(e.target.value))} className={input}>
              {[3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm">
            <div className={label}>Idioma</div>
            <input className={`${input} w-32`} value={idioma} onChange={(e) => setIdioma(e.target.value)} />
          </label>
          <label className="flex items-center gap-2 pb-1.5 text-sm">
            <input type="checkbox" checked={spoilers} onChange={(e) => setSpoilers(e.target.checked)} />
            Permitir spoilers del final
          </label>
        </div>
        <p className="mt-2 text-xs text-stone-500">
          Siempre 1 hook por pasaje. Pasajes vacío = "auto": Claude decide entre 5 y 15 según cuántos valgan la pena.
        </p>
        {options && !options.styleGuide && (
          <p className="mt-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
            No hay guía de estilo en uso: los hooks se escribirán sin ella. Súbela en "Guía de estilo" antes de analizar.
          </p>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={() => void run()}
          disabled={!canRun}
          className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-40"
        >
          {busy ? 'Creando…' : 'Analizar manuscrito'}
        </button>
        {msg && <p className="text-sm text-red-700">{msg}</p>}
      </div>
    </section>
  );
}
