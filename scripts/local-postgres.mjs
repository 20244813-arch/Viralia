// Postgres local para pruebas, sin instalar nada en Windows.
// Descarga los binarios de Postgres 17 (vía npm) y los corre desde ./.pg-local.
// Conéctate con Antares a: host localhost, puerto 5432, usuario viralia,
// contraseña viralia, base viralia.
// Uso: npm run db:local   (déjalo abierto; Ctrl+C para detenerlo)
import EmbeddedPostgres from 'embedded-postgres';
import { existsSync } from 'node:fs';

const dataDir = './.pg-local/data';
const isNew = !existsSync(dataDir);

const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user: 'viralia',
  password: 'viralia',
  port: 5432,
  persistent: true,
});

if (isNew) await pg.initialise();
await pg.start();
if (isNew) await pg.createDatabase('viralia');

console.log('Postgres local listo en postgresql://viralia:viralia@localhost:5432/viralia');
console.log('Ctrl+C para detenerlo.');

const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
