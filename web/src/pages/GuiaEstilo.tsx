import { useEffect, useMemo, useRef, useState } from "react";
import {
  ExportFormatError,
  parseChatgptExport,
  type ExportedConversation,
} from "../../../shared/chatgptExport";
import type {
  CreateStyleGuideRequest,
  StyleGuideOptions,
  StyleGuideState,
  StyleGuideSummary,
} from "../../../shared/styleGuide";
import {
  createStyleGuide,
  getStyleGuideOptions,
  getStyleGuideState,
} from "../api";
import StyleGuideView from "../components/StyleGuideView";

// Guía de estilo: la conversación de ChatGPT se sube UNA vez y Claude extrae la guía.
// Hay una sola guía; subir otra conversación la reemplaza cuando termina bien.

const KIND: Record<StyleGuideSummary["sourceKind"], string> = {
  texto: "Texto pegado",
  json: "conversations.json",
  html: "chat.html",
  pdf: "PDF",
};

type Tab = "texto" | "export" | "pdf";
const label =
  "mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500";
const input = "rounded-md border border-stone-300 px-2 py-1.5 text-sm";
const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** Archivo → base64 (sin el prefijo data:). */
const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",", 2)[1] ?? "");
    r.onerror = () => reject(new Error(`No se pudo leer ${file.name}`));
    r.readAsDataURL(file);
  });

/** De dónde salió la guía: archivos, título, páginas, manuscrito y fecha. */
function SourceLine({ g }: { g: StyleGuideSummary }) {
  const bits = [
    KIND[g.sourceKind],
    g.sourceTitle && `"${g.sourceTitle}"`,
    g.sourceFiles.length && g.sourceKind === "pdf" && g.sourceFiles.join(" → "),
    g.pages && `${g.pages} páginas`,
    g.parts > 1 && `${g.parts} partes combinadas`,
    g.book && `manuscrito: ${g.book.title}`,
    new Date(g.finishedAt ?? g.createdAt).toLocaleString("es"),
  ].filter(Boolean);
  return <span>{bits.join(" · ")}</span>;
}

export default function GuiaEstilo() {
  const [options, setOptions] = useState<StyleGuideOptions | null>(null);
  const [state, setState] = useState<StyleGuideState | null>(null);
  const [showUpload, setShowUpload] = useState(false);
  const [tab, setTab] = useState<Tab>("texto");
  const [bookId, setBookId] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(
    null,
  );

  // Texto pegado
  const [pasted, setPasted] = useState("");
  const [pastedTitle, setPastedTitle] = useState("");

  // Exportación de ChatGPT (se lee aquí, en el navegador: el archivo completo no se sube)
  const [exportName, setExportName] = useState<string | null>(null);
  const [conversations, setConversations] = useState<ExportedConversation[]>(
    [],
  );
  const [exportError, setExportError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState<number | null>(null);

  // PDF (en el orden elegido)
  const [pdfs, setPdfs] = useState<File[]>([]);
  const pdfInput = useRef<HTMLInputElement>(null);

  const load = () =>
    getStyleGuideState()
      .then(setState)
      .catch((e) => setMsg({ text: e.message, error: true }));

  useEffect(() => {
    getStyleGuideOptions()
      .then(setOptions)
      .catch((e) => setMsg({ text: e.message, error: true }));
    void load();
  }, []);

  // Mientras se genera, se actualiza sola
  const generating =
    state?.latest?.status === "PROCESANDO" ||
    state?.latest?.status === "PENDIENTE";
  useEffect(() => {
    if (!generating) return;
    const t = setInterval(() => void load(), 1500);
    return () => clearInterval(t);
  }, [generating]);

  // Al terminar bien, se cierra el formulario
  const currentId = state?.current?.id;
  useEffect(() => {
    if (currentId) setShowUpload(false);
  }, [currentId]);

  async function readExport(file: File) {
    setExportName(file.name);
    setConversations([]);
    setChosen(null);
    setExportError(null);
    try {
      const convs = parseChatgptExport(file.name, await file.text());
      setConversations(convs);
      if (convs.length === 1) setChosen(0);
    } catch (e) {
      setExportError(
        e instanceof ExportFormatError
          ? e.message
          : `No se pudo leer el archivo: ${e instanceof Error ? e.message : e}`,
      );
    }
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q
      ? conversations.filter((c) => c.title.toLowerCase().includes(q))
      : conversations;
  }, [conversations, search]);
  const chosenConv = chosen != null ? conversations[chosen] : null;

  const addPdfs = (files: FileList | null) => {
    if (!files) return;
    const list = [...files].filter(
      (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name),
    );
    // Orden inicial por nombre (parte 1, parte 2…); después se puede reordenar
    setPdfs((prev) => [
      ...prev,
      ...list.sort((a, b) =>
        a.name.localeCompare(b.name, "es", { numeric: true }),
      ),
    ]);
    if (pdfInput.current) pdfInput.current.value = "";
  };
  const movePdf = (i: number, d: number) =>
    setPdfs((p) => {
      const next = [...p];
      [next[i], next[i + d]] = [next[i + d], next[i]];
      return next;
    });
  const pdfBytes = pdfs.reduce((n, f) => n + f.size, 0);
  const maxUpload = (options?.limits.maxUploadMb ?? 100) * 1024 * 1024;

  const ready =
    !generating &&
    (tab === "texto"
      ? pasted.trim().length >= 50
      : tab === "export"
        ? !!chosenConv
        : pdfs.length > 0 && pdfBytes <= maxUpload);

  async function generate() {
    setBusy(true);
    setMsg(null);
    try {
      let req: CreateStyleGuideRequest;
      if (tab === "texto")
        req = {
          kind: "texto",
          text: pasted,
          title: pastedTitle.trim() || undefined,
        };
      else if (tab === "export") {
        req = {
          kind: /\.html?$/i.test(exportName ?? "") ? "html" : "json",
          text: chosenConv!.text,
          title: chosenConv!.title,
          fileName: exportName ?? undefined,
        };
      } else {
        setMsg({ text: "Leyendo los PDF…" });
        req = {
          kind: "pdf",
          files: await Promise.all(
            pdfs.map(async (f) => ({ name: f.name, data: await toBase64(f) })),
          ),
        };
      }
      await createStyleGuide({ ...req, bookId: bookId || null });
      setMsg(null);
      // La conversación no se guarda: se limpia también de la pantalla
      setPasted("");
      setPastedTitle("");
      setConversations([]);
      setChosen(null);
      setExportName(null);
      setPdfs([]);
      await load();
    } catch (e) {
      setMsg({ text: e instanceof Error ? e.message : String(e), error: true });
    } finally {
      setBusy(false);
    }
  }

  const tabBtn = (t: Tab, text: string) => (
    <button
      onClick={() => setTab(t)}
      className={`rounded-md px-3 py-1.5 text-sm font-medium ${tab === t ? "bg-stone-900 text-white" : "text-stone-600 hover:bg-stone-100"}`}
    >
      {text}
    </button>
  );

  const current = state?.current ?? null;
  const latest = state?.latest ?? null;

  return (
    <section className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold">Guía de estilo</h1>
        <p className="mt-1 text-stone-500">
          Se sube una sola vez la conversación de ChatGPT donde se entrenó el
          estilo; Claude Sonnet la estudia y saca la guía que seguirán los
          hooks, la revisión y el chat de mejora. La conversación y los PDF no
          se guardan: solo la guía.
        </p>
      </div>

      {latest && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm ${latest.status === "ERROR" ? "border-red-200 bg-red-50 text-red-800" : "border-indigo-200 bg-indigo-50 text-indigo-900"}`}
        >
          {latest.status === "ERROR" ? (
            <>
              <strong>La última subida falló:</strong> {latest.error}
              {current && " La guía actual sigue en uso."}
            </>
          ) : (
            <>
              <strong>Estudiando la conversación…</strong>{" "}
              <SourceLine g={latest} />
              {latest.error && <div className="mt-0.5">{latest.error}</div>}
              {current && (
                <div className="mt-0.5">
                  Cuando termine, reemplazará a la guía actual.
                </div>
              )}
            </>
          )}
        </div>
      )}

      {current && (
        <section className="flex flex-wrap items-center gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <span className="rounded bg-emerald-600 px-2 py-0.5 text-xs font-semibold text-white">
            Guía en uso
          </span>
          <SourceLine g={current} />
          {current.mock && (
            <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
              Simulada
            </span>
          )}
          {!showUpload && (
            <button
              onClick={() => setShowUpload(true)}
              className="ml-auto rounded-md border border-emerald-300 bg-white px-2.5 py-1 text-xs font-medium hover:bg-emerald-100"
            >
              Subir otra conversación
            </button>
          )}
        </section>
      )}

      {(!current || showUpload) && (
        <section className="rounded-xl border border-stone-200 bg-white p-5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-semibold">
              {current
                ? "Subir otra conversación"
                : "Subir la conversación de ChatGPT"}
            </h2>
            {options?.aiMode === "mock" ? (
              <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                Modo simulado: la guía sale de fixtures/guia, sin llamar a
                Claude ($0)
              </span>
            ) : options ? (
              <span className="rounded bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-900">
                Modo live: Claude Sonnet (tiene costo)
              </span>
            ) : null}
            {current && (
              <button
                onClick={() => setShowUpload(false)}
                className="ml-auto text-sm text-stone-500 hover:underline"
              >
                Cancelar
              </button>
            )}
          </div>
          {current && (
            <p className="mt-2 text-sm text-amber-800">
              La guía nueva reemplazará a la actual cuando termine bien; si
              falla, la actual sigue en uso.
            </p>
          )}

          <div className="mt-4 flex gap-1">
            {tabBtn("texto", "Texto pegado")}
            {tabBtn("export", "Exportación de ChatGPT")}
            {tabBtn("pdf", "PDF")}
          </div>

          <div className="mt-4">
            {tab === "texto" && (
              <div className="space-y-3">
                <label className="block text-sm">
                  <div className={label}>Título (opcional)</div>
                  <input
                    className={`${input} w-full max-w-md`}
                    value={pastedTitle}
                    onChange={(e) => setPastedTitle(e.target.value)}
                    placeholder="Ej.: Hooks mafia romance"
                  />
                </label>
                <label className="block text-sm">
                  <div className={label}>Conversación</div>
                  <textarea
                    className={`${input} h-64 w-full font-mono text-xs`}
                    value={pasted}
                    onChange={(e) => setPasted(e.target.value)}
                    placeholder="Pega aquí la conversación completa de ChatGPT…"
                  />
                </label>
                <p className="text-xs text-stone-500">
                  {pasted.length.toLocaleString("es")} caracteres
                </p>
              </div>
            )}

            {tab === "export" && (
              <div className="space-y-3">
                <p className="text-sm text-stone-600">
                  Sube el <strong>conversations.json</strong> o el{" "}
                  <strong>chat.html</strong> de la exportación de ChatGPT
                  (Configuración → Controles de datos → Exportar). El archivo se
                  lee aquí, en tu navegador: solo se envía la conversación que
                  elijas.
                </p>
                <input
                  type="file"
                  accept=".json,.html,.htm,application/json,text/html"
                  onChange={(e) =>
                    e.target.files?.[0] && void readExport(e.target.files[0])
                  }
                />
                {exportError && (
                  <p className="text-sm text-red-700">{exportError}</p>
                )}
                {conversations.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-3">
                      <span className="text-sm text-stone-600">
                        {conversations.length} conversaciones en {exportName}
                      </span>
                      {conversations.length > 5 && (
                        <input
                          className={`${input} w-64`}
                          placeholder="Buscar por título…"
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                        />
                      )}
                    </div>
                    <ul className="max-h-64 divide-y divide-stone-100 overflow-auto rounded-md border border-stone-200">
                      {filtered.map((c) => (
                        <li key={c.index}>
                          <label
                            className={`flex cursor-pointer items-center gap-3 px-3 py-2 text-sm hover:bg-stone-50 ${chosen === c.index ? "bg-rose-50" : ""}`}
                          >
                            <input
                              type="radio"
                              name="conv"
                              checked={chosen === c.index}
                              onChange={() => setChosen(c.index)}
                            />
                            <span className="flex-1 font-medium">
                              {c.title}
                            </span>
                            <span className="text-xs text-stone-500">
                              {c.date ?? ""} · {c.messages} mensajes
                            </span>
                          </label>
                        </li>
                      ))}
                      {!filtered.length && (
                        <li className="px-3 py-2 text-sm text-stone-400">
                          Ningún título coincide.
                        </li>
                      )}
                    </ul>
                    {chosenConv && (
                      <div>
                        <div className={label}>
                          Vista previa: {chosenConv.title}
                        </div>
                        <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-stone-50 p-3 text-xs text-stone-700">
                          {chosenConv.text.slice(0, 1500)}
                          {chosenConv.text.length > 1500 && "…"}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {tab === "pdf" && (
              <div className="space-y-3">
                <p className="text-sm text-stone-600">
                  Uno o varios PDF de la transcripción (con capturas). Si son
                  varios, son <strong>la misma conversación</strong>: ordénalos
                  como parte 1, parte 2… y se genera una sola guía. Claude
                  recibe el PDF completo, así que también lee las capturas. Si
                  pasan de {options?.limits.pagesPerPart ?? 100} páginas o{" "}
                  {options?.limits.mbPerPart ?? 24} MB por parte, se dividen
                  solos y los resultados se combinan.
                </p>
                <input
                  ref={pdfInput}
                  type="file"
                  accept="application/pdf,.pdf"
                  multiple
                  onChange={(e) => addPdfs(e.target.files)}
                />
                {pdfs.length > 0 && (
                  <ol className="divide-y divide-stone-100 rounded-md border border-stone-200">
                    {pdfs.map((f, i) => (
                      <li
                        key={`${f.name}-${i}`}
                        className="flex items-center gap-3 px-3 py-2 text-sm"
                      >
                        <span className="w-16 text-xs font-semibold text-stone-500">
                          Parte {i + 1}
                        </span>
                        <span className="flex-1">{f.name}</span>
                        <span className="text-xs text-stone-500">
                          {mb(f.size)}
                        </span>
                        <button
                          className="text-stone-500 hover:text-stone-900 disabled:opacity-30"
                          disabled={i === 0}
                          onClick={() => movePdf(i, -1)}
                          title="Subir"
                        >
                          ↑
                        </button>
                        <button
                          className="text-stone-500 hover:text-stone-900 disabled:opacity-30"
                          disabled={i === pdfs.length - 1}
                          onClick={() => movePdf(i, 1)}
                          title="Bajar"
                        >
                          ↓
                        </button>
                        <button
                          className="text-red-600 hover:text-red-800"
                          onClick={() =>
                            setPdfs((p) => p.filter((_, j) => j !== i))
                          }
                          title="Quitar"
                        >
                          ✕
                        </button>
                      </li>
                    ))}
                  </ol>
                )}
                {pdfs.length > 0 && (
                  <p
                    className={`text-xs ${pdfBytes > maxUpload ? "text-red-700" : "text-stone-500"}`}
                  >
                    Total {mb(pdfBytes)}
                    {pdfBytes > maxUpload &&
                      ` — pasa del máximo de ${options?.limits.maxUploadMb} MB por subida`}
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="mt-5 flex flex-wrap items-end gap-4 border-t border-stone-100 pt-4">
            <label className="text-sm">
              <div className={label}>Manuscrito como contexto (opcional)</div>
              {options?.books.length ? (
                <select
                  className={`${input} min-w-64`}
                  value={bookId}
                  onChange={(e) => setBookId(e.target.value)}
                >
                  <option value="">Ninguno</option>
                  {options.books.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.title}
                      {b.author ? ` — ${b.author}` : ""}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="text-sm text-stone-400">
                  Aún no hay manuscritos subidos (se suben en la fase 6).
                </p>
              )}
            </label>
            <button
              onClick={() => void generate()}
              disabled={busy || !ready}
              className="ml-auto rounded-md bg-stone-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-40"
            >
              {busy ? "Enviando…" : "Generar guía"}
            </button>
          </div>
          {msg && (
            <p
              className={`mt-2 text-sm ${msg.error ? "text-red-700" : "text-stone-600"}`}
            >
              {msg.text}
            </p>
          )}
        </section>
      )}

      {current?.data && <StyleGuideView data={current.data} />}
      {state && !current && !latest && (
        <p className="text-sm text-stone-500">Todavía no hay guía.</p>
      )}
    </section>
  );
}
