# Viralia

App interna de MayaBloom: recibe el manuscrito de una novela romance y entrega los pasajes con más potencial viral para TikTok, con hooks, variaciones, por qué funciona cada hook y la prueba de videos virales reales (propios y externos) leídos desde Airtable.

- **Stack:** TypeScript · React + Vite + Tailwind · Node.js + Express · PostgreSQL (Neon) con Prisma · Zod
- **Despliegue:** un solo servicio en Railway (web + cola de trabajos), deploy automático al hacer push a `main`
- **Modo simulado:** con `AI_MODE=mock` (por defecto) Claude y Gemini no se llaman; las respuestas salen de `/fixtures` y el costo es $0

## Carpetas

| Carpeta | Qué contiene |
|---|---|
| `prompts/` | Los prompts de cada módulo (`.md`). Se pueden editar sin tocar código; las `{variables}` las rellena el servidor |
| `fixtures/` | Respuestas de ejemplo para el modo simulado, una por prompt |
| `config/` | Mapeo de nombres de campos de Airtable |
| `prisma/` | Modelo de datos y migraciones |
| `server/` | API Express, cola de trabajos y módulos |
| `shared/` | Tipos y esquemas Zod compartidos por servidor y web |
| `web/` | Interfaz React |
| `scripts/` | Utilidades (Postgres local para pruebas) |

## 1. Correr en local

Requisitos: Node.js 22.9 o superior.

```bash
npm install
cp .env.example .env          # y completa APP_PASSWORD (mínimo 8 caracteres)
```

**Base de datos local de pruebas** (no hace falta instalar Postgres): en una terminal aparte,

```bash
npm run db:local
```

La primera vez descarga Postgres 17 dentro de `node_modules` y crea los datos en `.pg-local/`. Déjala abierta mientras trabajas. Para verla con **Antares** (u otro cliente SQL) crea una conexión PostgreSQL con:

| Campo | Valor |
|---|---|
| Host | `localhost` |
| Puerto | `5432` |
| Usuario | `viralia` |
| Contraseña | `viralia` |
| Base | `viralia` |

Luego crea las tablas y arranca la app:

```bash
npm run db:migrate            # aplica las migraciones a la base local
npm run dev                   # servidor (3000) + web (5173)
```

Abre <http://localhost:5173> y entra con tu `APP_PASSWORD`.

Para probar la versión compilada, como en Railway: `npm run build` y luego `npm start` (abre <http://localhost:3000>).

## 2. Crear la base en Neon

1. Entra a <https://console.neon.tech> y crea un proyecto (región cercana a la de Railway, por ejemplo AWS US East).
2. En **Connect**, elige la rama `main`, la base `neondb` y **desactiva "Connection pooling"** (Prisma aplica las migraciones mejor con la conexión directa).
3. Copia la cadena de conexión y agrégale `&connect_timeout=15` al final. Queda así:
   `postgresql://usuario:clave@ep-xxxx.us-east-1.aws.neon.tech/neondb?sslmode=require&connect_timeout=15`
4. Esa cadena es tu `DATABASE_URL` en Railway. No hace falta crear tablas a mano: el servidor aplica las migraciones al arrancar (`prisma migrate deploy`).

Neon suspende la base tras 5 minutos sin uso. Viralia reintenta la conexión mientras despierta, y la cola no consulta la base en bucle cuando no hay trabajo, para que Neon pueda suspenderse y no consuma horas de cómputo.

## 3. Conectar GitHub con Railway

1. Entra a <https://railway.com>, plan Hobby, y elige **New Project → Deploy from GitHub repo**.
2. Autoriza a Railway en GitHub y elige el repo privado de Viralia.
3. En el servicio, pestaña **Settings**:
   - **Branch:** `main` (cada push a `main` despliega solo).
   - Railway lee `railway.json`: compila con `npm run build`, arranca con `npm start` y revisa la salud en `/healthz`.
   - En **Networking → Generate Domain** obtienes la URL pública.
4. Pestaña **Variables**: carga las de la sección 4.

## 4. Variables de entorno

Van en `.env` (local) y en el panel de Railway. **Nunca en el código ni en los logs.**

| Variable | Obligatoria | Para qué |
|---|---|---|
| `DATABASE_URL` | Sí | Conexión a Postgres (local o Neon) |
| `APP_PASSWORD` | Sí | Contraseña compartida del equipo para entrar |
| `AI_MODE` | No (`mock`) | `mock` o `live` |
| `AIRTABLE_TOKEN` | Desde la fase 2 | Token personal de Airtable (ver abajo) |
| `AIRTABLE_BASE_ID` | Desde la fase 2 | ID de la base (empieza con `app`) |
| `AIRTABLE_VIEW` | Desde la fase 2 | Vista de videos propios, p. ej. `viralia` |
| `AIRTABLE_EXTERNAL_TABLE` | Desde la fase 2 | Tabla de virales externos, p. ej. `Virales externos` |
| `ANTHROPIC_API_KEY` | Solo `live` | API de Claude |
| `GEMINI_API_KEY` | Solo `live` | API de Gemini |
| `QUEUE_CONCURRENCY` | No (3) | Trabajos de la cola en paralelo |

**Token de Airtable:** en <https://airtable.com/create/tokens> crea un token con los permisos `data.records:read`, `data.records:write` y `schema.bases:read`, con acceso solo a la base de MayaBloom.

Si falta una variable obligatoria, el servidor no arranca y el log dice cuál falta (nunca muestra valores).

## Comprobar que todo funciona

- `GET /healthz` → `{"ok":true,"db":"ok","aiMode":"mock"}`
- Con sesión iniciada, `POST /api/queue/ping` encola un trabajo de prueba y `GET /api/queue/jobs/<id>` muestra su estado.
