import { registerJob } from './queue.js';

// Registro de tipos de trabajo. Cada fase agrega los suyos aquí.

/** Trabajo de prueba: confirma que la cola funciona de punta a punta. */
registerJob('ping', async (payload: { failTimes?: number }, job) => {
  if (payload?.failTimes && job.attempts <= payload.failTimes) {
    throw new Error(`fallo simulado ${job.attempts}/${payload.failTimes}`);
  }
  return { pong: true, attempts: job.attempts, at: new Date().toISOString() };
});
