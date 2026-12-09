import { Prisma, PrismaClient } from '@prisma/client';

export const prisma = new PrismaClient({
  log: [{ emit: 'stdout', level: 'warn' }, { emit: 'stdout', level: 'error' }],
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Errores típicos de una base que está despertando (Neon suspendido) o sin conexión. */
export function isConnectionError(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientInitializationError) return true;
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    // P1001 no se alcanza el servidor, P1002 timeout, P1017 el servidor cerró la conexión, P2024 pool agotado
    return ['P1001', 'P1002', 'P1017', 'P2024'].includes(err.code);
  }
  return false;
}

/**
 * Ejecuta una operación de base de datos reintentando si la base está despertando.
 * Neon se suspende tras 5 min sin uso y tarda unos segundos en volver.
 */
export async function withDbRetry<T>(fn: () => Promise<T>, attempts = 6): Promise<T> {
  let delay = 500;
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!isConnectionError(err) || i >= attempts) throw err;
      console.warn(`[db] base no disponible (intento ${i}/${attempts}); reintento en ${delay} ms`);
      await sleep(delay);
      delay = Math.min(delay * 2, 8000);
    }
  }
}

/** Al arrancar: espera a que la base responda (hasta ~1 min). */
export async function connectWithRetry(): Promise<void> {
  await withDbRetry(() => prisma.$queryRaw`SELECT 1`, 10);
  console.log('[db] conectado');
}
