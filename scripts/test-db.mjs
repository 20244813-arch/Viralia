// npm run test:db: pruebas que usan Postgres real (cola, estados del análisis, encolado tras sincronizar).
// Usan una base APARTE (viralia_test en el Postgres local), nunca la de DATABASE_URL.
// Requiere la base local encendida: npm run db:local
import { execFileSync } from 'node:child_process';
import pg from 'pg';

const url = process.env.TEST_DATABASE_URL ?? 'postgresql://viralia:viralia@localhost:5432/viralia_test';
const name = new URL(url).pathname.slice(1);
if (!name.endsWith('_test')) {
  console.error(`Por seguridad, la base de pruebas debe terminar en "_test" (es "${name}").`);
  process.exit(1);
}

// Crea la base si no existe (UTF8, como Neon)
const admin = new pg.Client({ connectionString: url.replace(/\/[^/?]+(\?|$)/, '/postgres$1') });
try {
  await admin.connect();
} catch (err) {
  console.error(`No se pudo conectar a Postgres (${err.message}). ¿Está encendida la base local? npm run db:local`);
  process.exit(1);
}
const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
if (!exists.rowCount) {
  await admin.query(`CREATE DATABASE "${name}" ENCODING 'UTF8' TEMPLATE template0`);
  console.log(`Base de pruebas "${name}" creada.`);
}
await admin.end();

const env = { ...process.env, DATABASE_URL: url, DIRECT_URL: url, TEST_DATABASE_URL: url };
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', env, shell: process.platform === 'win32' });

run('npx', ['prisma', 'migrate', 'deploy']);
run('node', ['--import', 'tsx', '--test', '--test-concurrency=1', 'server/**/*.db.test.ts']);
