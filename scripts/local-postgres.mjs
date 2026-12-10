// Postgres local para pruebas, sin instalar nada en Windows.
// Descarga los binarios de Postgres 17 (vía npm) y los corre desde ./.pg-local.
// Conéctate con Antares a: host localhost, puerto 5432, usuario viralia,
// contraseña viralia, base viralia.
//
// Uso:
//   npm run db:local        enciende la base. Deja esa terminal abierta: al cerrarla
//                           (o con Ctrl+C) la base se apaga.
//   npm run db:local:stop   apaga una base que quedó encendida (por ejemplo, tras un corte)
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const dataDir = path.resolve('./.pg-local/data');
const pidFile = path.join(dataDir, 'postmaster.pid');
const PORT = 5432;
const URL = `postgresql://viralia:viralia@localhost:${PORT}/viralia`;

/** true si algo acepta conexiones en localhost:5432 */
function portInUse() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port: PORT });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

async function pgCtl() {
  const os = process.platform === 'win32' ? 'windows' : process.platform;
  const mod = await import(`@embedded-postgres/${os}-${process.arch}`);
  return mod.pg_ctl;
}

async function stop() {
  if (!existsSync(pidFile)) {
    console.log('Postgres local no está encendido.');
    return;
  }
  try {
    execFileSync(await pgCtl(), ['-D', dataDir, 'stop', '-m', 'fast'], { stdio: 'inherit' });
    console.log('Postgres local apagado.');
  } catch {
    // pg_ctl no encontró el proceso: el archivo de bloqueo quedó de un cierre brusco
    rmSync(pidFile, { force: true });
    console.log('No había un Postgres corriendo; se borró el archivo de bloqueo viejo.');
  }
}

async function start() {
  if (await portInUse()) {
    console.log(`El puerto ${PORT} ya está en uso: Postgres local probablemente ya está encendido en otra terminal.`);
    console.log(`Conexión: ${URL}`);
    console.log('Si no es así, ejecuta: npm run db:local:stop');
    process.exit(0);
  }

  // Nada escucha en el puerto: un postmaster.pid que exista es de un cierre brusco
  if (existsSync(pidFile)) {
    rmSync(pidFile, { force: true });
    console.log('Se borró un archivo de bloqueo viejo (postmaster.pid) de un cierre anterior.');
  }

  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const isNew = !existsSync(dataDir);
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: 'viralia',
    password: 'viralia',
    port: PORT,
    persistent: true,
    // UTF8 como Neon: con la codificación de Windows (WIN1252) fallan emojis y otros caracteres de Airtable
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
  });

  if (isNew) await pg.initialise();
  await pg.start();
  if (isNew) {
    const client = pg.getPgClient('postgres');
    await client.connect();
    await client.query("CREATE DATABASE viralia ENCODING 'UTF8' TEMPLATE template0");
    await client.end();
  }

  console.log(`\nPostgres local listo en ${URL}`);
  console.log('Deja esta terminal abierta mientras trabajas. Ctrl+C para apagarlo.');

  const shutdown = async () => {
    await pg.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const action = process.argv[2] === 'stop' ? stop : start;
action().catch((err) => {
  console.error('Error con Postgres local:', err?.message ?? err);
  process.exit(1);
});
