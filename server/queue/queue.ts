import type { Job, Prisma } from '@prisma/client';
import { prisma, withDbRetry } from '../db.js';
import { env } from '../env.js';

// Cola de trabajos en Postgres (tabla Job), sin Redis.
// Corre en el mismo proceso que la web. Para que Neon pueda suspenderse,
// el worker NO consulta la base en bucle: se despierta al encolar un trabajo,
// al arrancar y cuando llega la hora de un reintento programado.

export type JobHandler = (payload: any, job: Job) => Promise<unknown>;

/** Lanzarlo desde un handler marca el trabajo como ERROR sin reintentar (el fallo no es temporal). */
export class PermanentJobError extends Error {}

const handlers = new Map<string, JobHandler>();
const STALE_LOCK_MS = 15 * 60 * 1000;
const BASE_BACKOFF_MS = 5_000;

export function registerJob(type: string, handler: JobHandler) {
  handlers.set(type, handler);
}

export async function enqueue(
  type: string,
  payload: Prisma.InputJsonValue,
  opts: { maxAttempts?: number; runAfter?: Date } = {},
): Promise<Job> {
  if (!handlers.has(type)) throw new Error(`Tipo de trabajo desconocido: ${type}`);
  const job = await withDbRetry(() =>
    prisma.job.create({ data: { type, payload, maxAttempts: opts.maxAttempts, runAfter: opts.runAfter } }),
  );
  kick();
  return job;
}

/**
 * Toma el siguiente trabajo pendiente; SKIP LOCKED evita que dos workers tomen el mismo.
 * Prisma guarda las fechas en UTC sin zona horaria, así que se compara con la hora UTC
 * (now() a secas usaría la zona de la sesión de Postgres).
 */
async function claimNext(): Promise<Job | null> {
  const rows = await withDbRetry(() =>
    prisma.$queryRaw<Job[]>`
      UPDATE "Job"
         SET status = 'PROCESANDO'::"JobStatus",
             "lockedAt" = (now() AT TIME ZONE 'UTC'),
             attempts = attempts + 1,
             "updatedAt" = (now() AT TIME ZONE 'UTC')
       WHERE id = (
         SELECT id FROM "Job"
          WHERE status = 'PENDIENTE'::"JobStatus" AND "runAfter" <= (now() AT TIME ZONE 'UTC')
          ORDER BY "createdAt"
          LIMIT 1
          FOR UPDATE SKIP LOCKED)
      RETURNING *`,
  );
  return rows[0] ?? null;
}

async function runJob(job: Job) {
  const handler = handlers.get(job.type);
  try {
    if (!handler) throw new Error(`Sin handler para "${job.type}"`);
    const result = await handler(job.payload, job);
    await withDbRetry(() =>
      prisma.job.update({
        where: { id: job.id },
        data: { status: 'LISTO', lockedAt: null, error: null, result: (result ?? null) as Prisma.InputJsonValue },
      }),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const retry = job.attempts < job.maxAttempts && !(err instanceof PermanentJobError);
    const delay = BASE_BACKOFF_MS * 2 ** (job.attempts - 1);
    console.warn(`[cola] ${job.type} ${job.id} falló (intento ${job.attempts}/${job.maxAttempts}): ${message}`);
    await withDbRetry(() =>
      prisma.job.update({
        where: { id: job.id },
        data: retry
          ? { status: 'PENDIENTE', lockedAt: null, error: message, runAfter: new Date(Date.now() + delay) }
          : { status: 'ERROR', lockedAt: null, error: message },
      }),
    );
  }
}

let running = 0;
let wakeTimer: NodeJS.Timeout | null = null;
let started = false;

async function lane() {
  running++;
  try {
    for (;;) {
      const job = await claimNext();
      if (!job) break;
      await runJob(job);
    }
  } catch (err) {
    console.error('[cola] error del worker:', err instanceof Error ? err.message : err);
  } finally {
    running--;
    if (running === 0) void scheduleNextWake();
  }
}

/** Programa un despertar para el próximo reintento pendiente, si lo hay. */
async function scheduleNextWake() {
  try {
    const next = await prisma.job.findFirst({
      where: { status: 'PENDIENTE' },
      orderBy: { runAfter: 'asc' },
      select: { runAfter: true },
    });
    if (!next) return;
    const ms = Math.max(0, next.runAfter.getTime() - Date.now()) + 100;
    if (wakeTimer) clearTimeout(wakeTimer);
    wakeTimer = setTimeout(kick, ms);
  } catch {
    /* si la base no responde, el próximo enqueue despierta al worker */
  }
}

/** Despierta al worker hasta QUEUE_CONCURRENCY carriles en paralelo. */
export function kick() {
  if (!started) return;
  while (running < env.QUEUE_CONCURRENCY) void lane();
}

/** Trabajos que quedaron "procesando" por un reinicio vuelven a la cola. */
async function releaseStaleLocks() {
  const { count } = await withDbRetry(() =>
    prisma.job.updateMany({
      where: { status: 'PROCESANDO', lockedAt: { lt: new Date(Date.now() - STALE_LOCK_MS) } },
      data: { status: 'PENDIENTE', lockedAt: null },
    }),
  );
  if (count) {
    console.log(`[cola] ${count} trabajo(s) bloqueados vuelven a la cola`);
    kick();
  }
}

export async function startWorker() {
  // Al arrancar, todo lo que estaba "procesando" quedó huérfano (un solo proceso)
  await withDbRetry(() =>
    prisma.job.updateMany({ where: { status: 'PROCESANDO' }, data: { status: 'PENDIENTE', lockedAt: null } }),
  );
  started = true;
  setInterval(() => void releaseStaleLocks().catch(() => {}), 5 * 60 * 1000).unref();
  console.log(`[cola] worker activo (paralelismo ${env.QUEUE_CONCURRENCY})`);
  kick();
}
