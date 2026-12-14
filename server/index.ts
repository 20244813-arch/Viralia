import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import { env, isMock } from './env.js';
import { connectWithRetry, prisma, withDbRetry } from './db.js';
import { authRouter, isAuthenticated, requireAuth } from './auth.js';
import { enqueue, startWorker } from './queue/queue.js';
import './queue/jobs.js';
import { getLastAirtableCheck, runAirtableCheck } from './modules/airtable/status.js';
import { runAirtableSync } from './modules/airtable/service.js';
import { getVideoDetail, listVideos, VideoListQuery } from './modules/videos/list.js';
import { enqueuePendingAnalyses, retryAnalyses } from './modules/analysis/service.js';
import { recoverInterruptedAnalyses } from './modules/analysis/job.js';
import {
  createLibrary,
  getLibrary,
  getLibraryPrompt,
  listLibraries,
  PatternRequestError,
  previewSelection,
  recoverInterruptedLibraries,
  regenerateLibrary,
} from './modules/patterns/service.js';
import { filterOptions, MAX_VIDEOS_LIMIT, MIN_VIDEOS, ReferenceFilters } from './modules/patterns/selection.js';
import {
  createStyleGuide,
  getStyleGuide,
  getStyleGuideState,
  MAX_UPLOAD_MB,
  recoverInterruptedStyleGuides,
  styleGuideOptions,
  StyleGuideRequestError,
} from './modules/styleGuide/service.js';
import {
  BookRequestError,
  createAnalysis,
  getAnalysis,
  listAnalyses,
  listBooks,
  MAX_MANUSCRIPT_MB,
  newAnalysisOptions,
  recoverInterruptedBookAnalyses,
  uploadBook,
} from './modules/books/service.js';
import { getWorkspace, ImproveRequestError, markFinal, retryAirtable, reviewVersion, sendChat } from './modules/improve/service.js';
import { z } from 'zod';
import type { MeResponse } from '../shared/api.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// En desarrollo: server/ → ../web/dist. Compilado: dist/server/ → ../../web/dist
const webDist = [path.resolve(here, '../web/dist'), path.resolve(here, '../../web/dist')].find(existsSync);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Railway está detrás de un proxy
app.use(cookieParser());
// Cuerpo JSON: 2 MB en general; las subidas de archivos en base64 (conversación de la guía de estilo y manuscrito)
// admiten más, pero solo con sesión iniciada (sin sesión, una subida enorme no se llega a leer)
const STYLE_GUIDE_UPLOAD = '/api/style-guides';
const BOOK_UPLOAD = '/api/books';
const UPLOADS = new Set([STYLE_GUIDE_UPLOAD, BOOK_UPLOAD]);
const bigJson = express.json({ limit: `${Math.ceil(Math.max(MAX_UPLOAD_MB, MAX_MANUSCRIPT_MB) * 1.4)}mb` });
const smallJson = express.json({ limit: '2mb' });
app.use((req, res, next) =>
  (req.method === 'POST' && UPLOADS.has(req.path) && isAuthenticated(req) ? bigJson : smallJson)(req, res, next),
);

// Salud: Railway la usa para saber si el servicio arrancó. También despierta a Neon.
app.get('/healthz', async (_req, res) => {
  try {
    await withDbRetry(() => prisma.$queryRaw`SELECT 1`, 3);
    res.json({ ok: true, db: 'ok', aiMode: env.AI_MODE });
  } catch {
    res.status(503).json({ ok: false, db: 'sin conexión', aiMode: env.AI_MODE });
  }
});

// Rutas públicas
app.use('/api', authRouter);
app.get('/api/me', (req, res) => {
  const body: MeResponse = { authenticated: isAuthenticated(req), aiMode: env.AI_MODE };
  res.json(body);
});

// A partir de aquí, todo /api requiere sesión
app.use('/api', requireAuth);

// Prueba de la cola (fase 1): encola un "ping" y devuelve su id
app.post('/api/queue/ping', async (req, res) => {
  const failTimes = Number(req.body?.failTimes ?? 0);
  const job = await enqueue('ping', { failTimes }, { maxAttempts: 4 });
  res.json({ jobId: job.id });
});
app.get('/api/queue/jobs/:id', async (req, res) => {
  const job = await withDbRetry(() => prisma.job.findUnique({ where: { id: req.params.id } }));
  if (!job) {
    res.status(404).json({ error: 'No existe' });
    return;
  }
  res.json(job);
});

// Airtable: estado del mapeo de campos (último chequeo) y botón "Verificar Airtable"
app.get('/api/airtable/status', async (_req, res) => {
  res.json(getLastAirtableCheck() ?? (await runAirtableCheck()));
});
app.post('/api/airtable/verify', async (_req, res) => {
  res.json(await runAirtableCheck());
});

// Sincronización de las dos fuentes (solo lee Airtable; escribe en la base de Viralia)
app.post('/api/airtable/sync', async (_req, res) => {
  try {
    res.json(await runAirtableSync());
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[airtable] sincronización fallida: ${message}`);
    res.status(502).json({ error: message });
  }
});

// Videos (pantalla Virales)
app.get('/api/videos', async (req, res) => {
  const parsed = VideoListQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Filtros inválidos' });
    return;
  }
  res.json(await listVideos(parsed.data));
});
app.get('/api/videos/:id', async (req, res) => {
  const detail = await getVideoDetail(req.params.id);
  if (!detail) {
    res.status(404).json({ error: 'No existe' });
    return;
  }
  res.json(detail);
});

// Análisis de videos (cola "analyze_video")
app.post('/api/analysis/pending', async (_req, res) => {
  res.json(await enqueuePendingAnalyses());
});
app.post('/api/analysis/retry', async (req, res) => {
  const parsed = z.object({ videoIds: z.array(z.string().min(1)).max(1000).optional() }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'videoIds inválido' });
    return;
  }
  res.json(await retryAnalyses(parsed.data.videoIds));
});

// Biblioteca de patrones (cola "build_pattern_library")
app.get('/api/patterns/options', async (_req, res) => {
  res.json({ ...(await filterOptions()), minVideos: MIN_VIDEOS, maxVideosLimit: MAX_VIDEOS_LIMIT, aiMode: env.AI_MODE });
});
app.post('/api/patterns/preview', async (req, res) => {
  const parsed = ReferenceFilters.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: `Filtros inválidos: ${parsed.error.issues[0]?.message ?? ''}` });
    return;
  }
  res.json(await previewSelection(parsed.data));
});
app.get('/api/patterns', async (_req, res) => {
  res.json(await listLibraries());
});
app.post('/api/patterns', async (req, res) => {
  const parsed = ReferenceFilters.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: `Filtros inválidos: ${parsed.error.issues[0]?.message ?? ''}` });
    return;
  }
  res.status(201).json(await createLibrary({ filters: parsed.data }));
});
app.get('/api/patterns/:id', async (req, res) => {
  const lib = await getLibrary(req.params.id);
  if (!lib) {
    res.status(404).json({ error: 'No existe' });
    return;
  }
  res.json(lib);
});
app.post('/api/patterns/:id/regenerate', async (req, res) => {
  res.status(201).json(await regenerateLibrary(req.params.id));
});
app.get('/api/patterns/:id/prompt', async (req, res) => {
  const prompt = await getLibraryPrompt(req.params.id);
  if (prompt == null) {
    res.status(404).json({ error: 'No existe' });
    return;
  }
  res.type('text/markdown; charset=utf-8').attachment(`prompt-patrones-${req.params.id}.md`).send(prompt);
});

// Guía de estilo: una sola; la conversación se procesa en memoria y no se guarda
app.get('/api/style-guides/options', async (_req, res) => {
  res.json(await styleGuideOptions());
});
app.get('/api/style-guides', async (_req, res) => {
  res.json(await getStyleGuideState());
});
app.post(STYLE_GUIDE_UPLOAD, async (req, res) => {
  const { guide } = await createStyleGuide(req.body ?? {});
  res.status(202).json(guide);
});
app.get('/api/style-guides/:id', async (req, res) => {
  const guide = await getStyleGuide(req.params.id);
  if (!guide) {
    res.status(404).json({ error: 'No existe' });
    return;
  }
  res.json(guide);
});

// Libros y análisis de libro (cola "book_analysis")
app.get('/api/books', async (_req, res) => {
  res.json(await listBooks());
});
app.post(BOOK_UPLOAD, async (req, res) => {
  res.status(201).json(await uploadBook(req.body ?? {}));
});
app.get('/api/book-analyses/options', async (_req, res) => {
  res.json(await newAnalysisOptions());
});
app.get('/api/book-analyses', async (_req, res) => {
  res.json(await listAnalyses());
});
app.post('/api/book-analyses', async (req, res) => {
  res.status(201).json(await createAnalysis(req.body ?? {}));
});
app.get('/api/book-analyses/:id', async (req, res) => {
  const a = await getAnalysis(req.params.id);
  if (!a) {
    res.status(404).json({ error: 'No existe' });
    return;
  }
  res.json(a);
});

// Chat de mejora, versiones, FINAL → Airtable ("Hooks virales") y revisión de una versión
app.get('/api/hooks/:id/workspace', async (req, res) => {
  res.json(await getWorkspace(req.params.id));
});
app.post('/api/hooks/:id/chat', async (req, res) => {
  res.json(await sendChat(req.params.id, req.body ?? {}));
});
app.post('/api/hooks/:id/airtable/retry', async (req, res) => {
  res.json(await retryAirtable(req.params.id));
});
app.post('/api/hook-versions/:id/final', async (req, res) => {
  res.json(await markFinal(req.params.id, req.body ?? {}));
});
app.post('/api/hook-versions/:id/review', async (req, res) => {
  res.json(await reviewVersion(req.params.id));
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Ruta no encontrada' });
});

// Web (React compilado) con fallback para el router del lado del cliente
if (webDist) {
  app.use(express.static(webDist, { index: false, maxAge: '1h' }));
  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.sendFile(path.join(webDist, 'index.html'));
  });
}

// Errores: mensaje genérico al cliente, detalle (sin secretos) en el log
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ImproveRequestError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err instanceof PatternRequestError || err instanceof StyleGuideRequestError || err instanceof BookRequestError) {
    res.status(400).json({ error: err.message });
    return;
  }
  if ((err as { type?: string } | null)?.type === 'entity.too.large') {
    if (!isAuthenticated(_req)) {
      res.status(401).json({ error: 'Inicia sesión' });
      return;
    }
    const max = _req.path === BOOK_UPLOAD ? MAX_MANUSCRIPT_MB : MAX_UPLOAD_MB;
    res.status(413).json({ error: `El archivo es demasiado grande (máximo ${max} MB por subida).` });
    return;
  }
  console.error('[http] error:', err instanceof Error ? err.message : err);
  res.status(500).json({ error: 'Error interno' });
});

async function main() {
  console.log(`Viralia arrancando (AI_MODE=${env.AI_MODE}${isMock ? ', modo simulado' : ''})`);
  await connectWithRetry();
  await recoverInterruptedAnalyses();
  await recoverInterruptedLibraries();
  await recoverInterruptedStyleGuides();
  await recoverInterruptedBookAnalyses();
  await startWorker();
  app.listen(env.PORT, () => {
    console.log(`Servidor en http://localhost:${env.PORT}`);
    if (!webDist) console.log('Web no compilada: en desarrollo ábrela en http://localhost:5173');
  });
  // Verifica el mapeo de Airtable al arrancar; si falla, se avisa en el log y en la UI (no detiene la app)
  void runAirtableCheck();
}

main().catch((err) => {
  console.error('No se pudo arrancar:', err instanceof Error ? err.message : err);
  process.exit(1);
});
