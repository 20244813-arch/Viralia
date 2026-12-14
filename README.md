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

**Base de datos local de pruebas** (no hace falta instalar Postgres):

```bash
npm run db:local        # la enciende; deja esa terminal abierta (Ctrl+C la apaga)
npm run db:local:stop   # solo si quedó encendida o bloqueada tras un corte
```

Los datos quedan en `.pg-local/` y se conservan entre encendidos. La base se crea en UTF8, como Neon. Si tu `.pg-local/` es anterior al 2026-12-10 y una sincronización falla con un error de `WIN1252`, apaga la base, borra la carpeta `.pg-local/`, enciéndela de nuevo y ejecuta `npm run db:migrate`. Para verla con **Antares** (u otro cliente SQL) crea una conexión PostgreSQL con:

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
2. En **Connect**, elige la rama `main` y la base `neondb`, y copia **dos** cadenas:
   - Con **Connection pooling** activado (el host tiene `-pooler`): es `DATABASE_URL`, la que usa la app.
   - Con **Connection pooling** desactivado: es `DIRECT_URL`, la que usa Prisma para las migraciones (por el pooler pueden fallar).
3. Ponlas en `.env` (local) y en las variables de Railway:
   ```
   DATABASE_URL=postgresql://usuario:clave@ep-xxxx-pooler.us-east-1.aws.neon.tech/neondb?sslmode=require
   DIRECT_URL=postgresql://usuario:clave@ep-xxxx.us-east-1.aws.neon.tech/neondb?sslmode=require
   ```
4. No hace falta crear tablas a mano: el servidor aplica las migraciones al arrancar (`prisma migrate deploy`). Para la base local, `DIRECT_URL` es igual a `DATABASE_URL`.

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
| `DATABASE_URL` | Sí | Conexión a Postgres (local, o la cadena pooled de Neon) |
| `DIRECT_URL` | Sí | Conexión directa para migraciones (Neon sin `-pooler`; en local, igual a `DATABASE_URL`) |
| `APP_PASSWORD` | Sí | Contraseña compartida del equipo para entrar |
| `AI_MODE` | No (`mock`) | `mock` o `live` |
| `AIRTABLE_TOKEN` | Desde la fase 2 | Token personal de Airtable (ver abajo). También se acepta con el nombre `AIRTABLE_API_KEY` |
| `AIRTABLE_BASE_ID` | Desde la fase 2 | ID de la base (empieza con `app`) |
| `AIRTABLE_OWN_TABLE` | Recomendada | Tabla de videos propios (la que contiene la vista): `Video Tracking`. Sin ella se usa `propia.tabla` del mapeo |
| `AIRTABLE_VIEW` | Desde la fase 2 | Vista de videos propios dentro de `AIRTABLE_OWN_TABLE`, p. ej. `viralia` |
| `AIRTABLE_EXTERNAL_TABLE` | Desde la fase 2 | Tabla de virales externos: `Virales externos` |
| `AIRTABLE_HOOKS_TABLE` | Desde la fase 2 | Tabla donde se guardan los hooks marcados como FINAL: `Hooks virales` |
| `ANTHROPIC_API_KEY` | Solo `live` | API de Claude |
| `GEMINI_API_KEY` | Solo `live` | API de Gemini |
| `QUEUE_CONCURRENCY` | No (3) | Trabajos de la cola en paralelo |

Si falta una variable obligatoria, el servidor no arranca y el log dice cuál falta (nunca muestra valores).

## 5. Airtable

### Token

En <https://airtable.com/create/tokens> crea un token personal con acceso **solo a la base de MayaBloom** y estos tres permisos:

| Permiso | Para qué |
|---|---|
| `data.records:read` | Leer los videos de las dos fuentes |
| `data.records:write` | Guardar los hooks finales en "Hooks virales" (y el análisis de video, si se configura) |
| `schema.bases:read` | **Obligatorio también:** Viralia lee el esquema de la base para comprobar que cada campo configurado existe. Sin este permiso la verificación falla con un aviso |

### Tablas que usa Viralia

| Tabla | Uso |
|---|---|
| `Video Tracking` (vista `AIRTABLE_VIEW`) | Fuente A: videos propios (lectura) |
| `Virales externos` (`AIRTABLE_EXTERNAL_TABLE`) | Fuente B: virales de cuentas externas (lectura) |
| `Hooks virales` (`AIRTABLE_HOOKS_TABLE`) | Hooks marcados como FINAL (escritura) |

La tabla `Cuentas externas` la usa solo el script de Python de tracking: Viralia no la lee ni la escribe.

### Mapeo de campos

Los nombres de campo se configuran en [`config/airtable-fields.json`](config/airtable-fields.json), sin tocar código:

- Cada dato de Viralia apunta al nombre **exacto** del campo en Airtable (mayúsculas y espacios incluidos).
- `null` significa que el campo no existe o no se usa. Por ejemplo, `descripcion` y `etiqueta` están en `null`: los prompts y la interfaz funcionan sin ellos, y el filtro por etiqueta se oculta hasta que el campo exista y se mapee.
- `escrituraAnalisis`: campos donde escribir el resultado del análisis de video. Están en `null`, así que el análisis se guarda solo en la base de datos de Viralia. Si creas esos campos en Airtable y los pones aquí, Viralia empezará a escribirlos.
- `hooks.valoresFuente`: opciones del campo `Source` en "Hooks virales" (`Own` para propia, `External` para externa).
- El campo `Created` de "Hooks virales" es automático y no se escribe. En modo simulado, `Puntaje Gemini` queda vacío (el puntaje simulado no es real).
- `hooks.escritura.cuerpo` (`Body`) es **opcional**: si la tabla no tiene ese campo, el cuerpo no se escribe, el resto del registro se envía igual y "Verificar Airtable" lo avisa.

### Verificación

Al arrancar, y cada vez que pulses **Verificar Airtable** (pantalla Virales), Viralia lee el esquema de la base y comprueba que existan las tablas, la vista y cada campo configurado con su nombre exacto, y que las opciones de `Platform` y `Source` coincidan.

- Si falta algo o cambió de nombre, aparece un aviso rojo en todas las pantallas con el detalle (y una sugerencia si el nombre solo difiere en mayúsculas). También queda en el log del servidor.
- Los datos obligatorios (id, link y cuenta de cada fuente, y el hook final) cuentan como **error**; los opcionales, como **aviso**: ese dato quedará vacío o no se escribirá.
- También revisa los permisos del token (leer el esquema y leer registros de cada tabla) y los tipos: views, likes y saves numéricos; fecha de tipo fecha; link de tipo URL o texto. Un tipo distinto es **aviso**.
- El panel muestra cada comprobación con su resultado (OK, aviso o error) y qué corregir.
- `npm run verify:airtable` hace lo mismo desde la terminal contra la base real, **solo lectura**. Sale con código 1 si hay errores.

### Sincronización

**Sincronizar ahora** (pantalla Virales) o `npm run sync:airtable` leen **todos** los registros de las dos fuentes (Airtable entrega de 100 en 100; se siguen todas las páginas) y los guardan en la base de `DATABASE_URL`. En Airtable no se escribe nada.

- Primero se verifica el esquema: si falta un campo obligatorio, no se sincroniza y se explica qué falta.
- Se descartan, con su motivo, las filas sin link, con un link que no es URL o sin cuenta. Los datos opcionales vacíos o inválidos (likes, saves, descripción, fecha o número mal escrito) quedan en `null` y se reportan como aviso.
- Un mismo video (mismo ID, o el mismo link si no hay ID) queda una sola vez aunque esté en ambas fuentes. Las métricas de la fuente propia mandan y lo que falte se completa con la externa.
- Es idempotente: una segunda sincronización sin cambios en Airtable no crea ni modifica nada. Si cambian las views de un video, se actualiza ese mismo registro.
- Si la base está dormida (Neon) o no responde, cada paso reintenta con espera creciente.
- Las filas que se borren de Airtable **no** se borran de Viralia (todavía).
- Al terminar, los videos nuevos (sin análisis) se encolan para analizar. Los procesa el servidor (`npm run dev`); si sincronizas con `npm run sync:airtable` con el servidor apagado, quedan pendientes hasta que arranque.

## 6. Análisis de videos

`analyzeVideo(video)` devuelve el JSON de `prompts/01_video.md` validado con Zod. Código en `server/modules/analysis/`.

- **Modo simulado** (`AI_MODE=mock`, el actual): las respuestas salen de `fixtures/video/*.json`, asignadas de forma rotativa (hash del video + intento, así un reintento recibe otro fixture). `zz-simulado-incompleto.json` es **sintético** (hook en `null`) para poder ver los estados "Incompleto" y "Reintentar"; bórralo si no lo quieres.
- **Modo real** (`AI_MODE=live` + `ANTHROPIC_API_KEY`): Claude Haiku 5.5 con web fetch, recibe el link y las métricas. Al activarlo, los análisis hechos en simulado se vuelven a encolar. Todavía no se ha ejecutado (se prueba en la fase 10).
- Cola en la tabla `Job`; estados del análisis: pendiente, procesando, listo, incompleto, error. Paralelismo con `QUEUE_CONCURRENCY` (por defecto 3). Errores temporales (límite de uso, red, 5xx) se reintentan con espera creciente.
- Cada video se analiza una sola vez: si ya está "listo" no se vuelve a encolar.
- **Incompleto**: `hook_texto_pantalla` vacío, `null` o idéntico a la descripción del video. No se usa en la biblioteca de patrones.
- JSON inválido: se reintenta hasta 2 veces; luego queda en **error** con el mensaje guardado.
- El resultado se guarda en la base (`VideoAnalysis`). En Airtable solo se escribe si hay campos de análisis en el mapeo (hoy no hay: no se escribe).
- Cada llamada al modelo (o al simulador) queda en `ApiCall` con tokens y costo.

## 7. Biblioteca de patrones

Pantalla **Biblioteca**. Claude Sonnet 5.5 recibe `prompts/02_patrones.md` con los videos elegidos y devuelve de 5 a 10 patrones con su evidencia. Código en `server/modules/patterns/`.

- **Videos**: solo los de análisis **listo** (nunca incompletos ni con error), filtrados por fuente (propia / externa / ambas), cuenta, etiqueta, plataforma, views, fecha, tropes y tipo de hook. Se envían como máximo `maxVideos` (por defecto 150, los de más views) para controlar el costo; la pantalla muestra los tokens y el costo estimados antes de generar. Mínimo 10 videos.
- **Versiones**: cada generación (y cada "Regenerar") es una versión nueva; las anteriores no se tocan. Las de esta pantalla no tienen libro; un análisis de libro puede usar una de ellas o generar la suya con otros filtros (ver sección 9).
- **Evidencia verificada en código**: un video citado que no estaba entre los enviados se descarta; cuenta, fuente (propia/externa), plataforma, views, URL y hook se toman de la base, no del modelo; un patrón con 1 video queda con fuerza "media" y uno sin evidencia real se descarta. Con menos de 5 patrones válidos la respuesta cuenta como inválida.
- JSON inválido: se reintenta hasta 2 veces; luego la versión queda en **error** con el motivo.
- **Modo simulado**: el texto sale de `fixtures/patrones/*.json` y su evidencia se ancla a videos reales de la selección (mismo tipo de hook). Si un fixture cita un `video_id` o una URL de la selección, se respeta: puedes descargar el **Prompt** de una versión, pasárselo a Claude a mano y guardar la respuesta como fixture.
- **Modo live** (fase 10, no ejecutado): Claude Sonnet 5.5 con streaming y `fallbacks: "default"` (si el modelo rechaza por política, el servidor reintenta con el modelo de respaldo).

## 8. Guía de estilo

Pantalla **Guía de estilo**. La conversación de ChatGPT donde se entrenó el estilo se sube **una sola vez**: Claude Sonnet 5.5 la estudia y extrae la guía con `prompts/06_guia_estilo.md`. Código en `server/modules/styleGuide/`.

- **Entradas**: texto pegado; la exportación de ChatGPT (`conversations.json` o `chat.html`), que se lee **en el navegador** (el archivo completo no se sube: solo la conversación elegida por título); o uno o varios **PDF** de la transcripción con capturas. Varios PDF son la misma conversación: se ordenan (parte 1, parte 2…) y salen en una sola guía.
- **PDF como documento**: Claude recibe el PDF completo (no solo el texto), así que también lee las capturas. Límites de la API: 128 MB y 600 páginas por petición, pero cada página cuesta ~1.500–3.000 tokens de texto + ~1.568 de imagen, así que se usan partes de **100 páginas y 24 MB** como máximo (caben con holgura en el contexto de 1M). Si se pasan, se dividen sin cambiar el orden, cada parte da una guía parcial y se combinan en una sola (`prompts/06b_guia_combinar.md`; si eso falla, unión en código). Máximo 100 MB por subida.
- **Manuscrito opcional**: un libro ya subido en "Nuevo análisis" se puede asociar como contexto (`{manuscrito_opcional}`), para que Claude entienda a qué escenas y personajes se refiere la conversación.
- **Una sola guía**, sin versiones ni edición. La pantalla la muestra por secciones con su origen (archivos, páginas, manuscrito, fecha). Subir otra conversación la **reemplaza** cuando termina bien; si falla, la anterior sigue en uso y se muestra el error. La base impide dos guías en uso (índice único parcial). Se estudia una conversación a la vez: mientras una está en curso, otra subida se rechaza con un aviso.
- **`getActiveStyleGuide()`** (`server/modules/styleGuide/service.ts`): la guía en uso y su texto listo para `{guia_estilo}` en las fases 6, 7 y 8.
- **La conversación no se guarda**: se procesa en memoria (no pasa por la cola ni por disco) y se descarta al terminar. Si el servidor se reinicia a mitad, esa subida queda en error y hay que volver a subirla.
- **Modo simulado**: la guía sale de `fixtures/guia/` (una guía real). **Modo live** (fase 10, no ejecutado): Claude Sonnet 5.5 con streaming y `fallbacks: "default"`.

## 9. Análisis de libro (manuscrito → pasajes → hooks)

Pantallas **Nuevo análisis** y **Resultados**. Código en `server/modules/books/`.

- **Manuscrito**: PDF, DOCX o DOC (Word 97–2003), hasta 60 MB. Se extrae el texto en memoria y se guarda solo el texto con sus **capítulos y páginas**; el archivo se descarta. Los capítulos son las líneas que solo tienen un encabezado ("Chapter 3", "3", "Prologue"…); las del índice se ignoran (no tienen texto debajo). En PDF las páginas son las reales; Word no tiene páginas, así que se **estiman** (300 palabras por página) y se marca así. Un libro subido se reutiliza en otros análisis.
- **Parámetros**: biblioteca de patrones (por defecto la última lista, o una **nueva** con otros filtros de videos, que se genera dentro del análisis y queda ligada a él), número de pasajes (vacío = "auto": Claude decide entre 5 y 15), variaciones por hook (3 a 5, por defecto 4), idioma y si se permiten spoilers del final. Siempre **1 hook por pasaje**.
- **Pasada 1** (Claude Haiku 5.5, `prompts/03_pasajes.md`): bloques de capítulos enteros de hasta 12.000 palabras (un capítulo más largo se parte entre párrafos), con marcas `[p. N]` para que diga las páginas. Un bloque con respuesta inválida se anota y se sigue con los demás.
- **Pasada 2** (Claude Sonnet 5.5, `prompts/04_hooks.md`): con los 60 mejores candidatos, la biblioteca y la guía de estilo en uso (`getActiveStyleGuide()`), elige los pasajes y escribe hook + variaciones + **cuerpo** (la microescena que va en pantalla después del hook), why, proof, formato y riesgo. Si devuelve más pasajes de los pedidos, se quedan los de mejor rank.
- **Validación** (igual en simulado y en live): `pasaje_completo` y `frase_para_pantalla` deben estar **textuales** en el manuscrito (búsqueda normalizada: no cuentan comillas rectas o tipográficas, guiones, "…" o "...", espacios, saltos de línea ni mayúsculas); si no, se marcan en rojo con el **fragmento más parecido** del libro. Cada diálogo entre comillas del cuerpo se busca igual, también **deshaciendo el algospeak** (pr3.gnant → pregnant, f.v.k → fuck). Cada video del proof debe existir en la base (por id o por el link, con la misma clave que la sincronización). Cada pasaje debe tener exactamente 1 hook con 3 a 5 variaciones y un cuerpo. Con spoilers desactivados, los pasajes con `es_spoiler_final` se descartan.
- **Cola y reintentos**: el trabajo `book_analysis` guarda su avance (extracción → biblioteca → pasada 1 → pasada 2 → validación → revisión de Gemini). Si se corta (error temporal o reinicio), retoma donde iba: los bloques de la pasada 1 ya hechos no se repiten, y si la validación ya terminó solo se repite la revisión. Cada llamada queda en el panel de costos (`pasada1` y `hooks`).
- **Resultados**: tarjetas por pasaje ordenadas por rank, con botón copiar en cada variación y en el cuerpo, y **"Copiar hook + cuerpo"** (la opción marcada seguida del cuerpo). Todo queda guardado para volver a verlo.
- **Modo simulado**: la pasada 2 devuelve `fixtures/hooks/mafia_king.json` y la pasada 1 saca sus candidatos de ese fixture (los pasajes que encuentra en cada bloque; con otro libro propone un trozo real del bloque para que el flujo siga, pero las citas serán de Mafia King y saldrán en rojo). **Modo live** (fase 10, no ejecutado): Haiku y Sonnet con streaming; Sonnet con `fallbacks: "default"`.

## 10. Revisión de Gemini (supervisor)

Última etapa del análisis de libro. Código en `server/modules/review/`.

- **Qué recibe**: `prompts/05_supervisor.md` con la biblioteca usada en el análisis, la guía de estilo en uso y el resultado (pasajes, cuerpo, hook, variaciones, proof, formato). **No** recibe el razonamiento de Claude (`why_this_hook`).
- **Qué devuelve** por hook: puntaje 1–10, proof válido, fiel al pasaje (hook y cuerpo, y que el hook no queme el remate), respeta la guía, observaciones y la mejor variación; y un comentario general.
- **Validación de la respuesta**: una revisión con un `hook_id` o `pasaje_rank` que no existe, repetida o con puntaje fuera de 1–10 se **ignora** y se anota; una `mejor_variacion` que no existe se ignora (la revisión se conserva). Un hook sin revisión se muestra como "Sin revisar".
- **Nunca bloquea**: si Gemini falla, responde un JSON inválido 3 veces o en modo live falta `GEMINI_API_KEY`, el análisis termina igual y muestra **"Sin revisión de Gemini"** con el motivo.
- **En pantalla**: puntaje junto al hook (8–10 verde, 6–7 amarillo, menos de 6 rojo), ✓/✗ de los tres indicadores, alerta si el puntaje es menor a 6 o hay algún ✗, observaciones plegables, etiqueta **"Mejor según Gemini"** en la variación elegida, el comentario general arriba y orden por rank de Claude o por puntaje de Gemini.
- **Guardado**: cada revisión queda en la tabla `Review` (ligada al hook) y el resumen en el análisis. El puntaje es el que se escribirá en "Puntaje Gemini" de Airtable cuando el hook se marque como final (fase 8). Cada llamada queda en el panel de costos (`supervisor`, proveedor `gemini`).
- **Modo simulado**: devuelve `fixtures/supervisor/mafia_king.json`. **Modo live** (fase 10, no ejecutado): Gemini 3.8 Flash con salida JSON estructurada (`responseJsonSchema`).

## 11. Chat de mejora y hooks finales (→ Airtable)

En **Resultados**, cada opción de hook (el principal y sus variaciones) tiene el botón **Mejorar**. Código en `server/modules/improve/`.

- **Chat** (`prompts/07_mejora.md`): ligado al hook. Recibe el pasaje completo, el cuerpo, el hook y sus variaciones, el why, el proof, la revisión de Gemini, los patrones de la biblioteca que tienen que ver (los citados en el proof y los de los mismos tropes) y la guía de estilo en uso. Cada mensaje lleva la **versión de trabajo** (hook + cuerpo); se pueden pedir cambios en el hook, en el cuerpo o en ambos. Responde en JSON (`mensaje` + `versiones` con `hook`, `cuerpo` o null y `que_cambio`). Un JSON inválido se reintenta 2 veces; si sigue mal, se muestra el error y el mensaje del usuario queda guardado para **Reintentar**.
- **Historial**: panel lateral con el hook, sus variaciones y cada versión del chat, cada una con su hook y su cuerpo. Todo (mensajes y versiones) queda en la base.
- **FINAL**: una sola versión FINAL por pasaje (la base lo garantiza). Marcar otra pide confirmación y reemplaza la anterior. La FINAL se puede copiar con **Copiar hook + cuerpo** y se filtra con **Solo finales**.
- **Pedir revisión a Gemini**: revisa solo esa versión (reutiliza la revisión de la fase 7). Si la versión es la FINAL, el puntaje nuevo se actualiza en Airtable.
- **Envío a "Hooks virales"** (`AIRTABLE_HOOKS_TABLE`, **escribe en Airtable de verdad, también en modo simulado**): al marcar FINAL se crea el registro con el mapeo de `hooks.escritura`. El id del registro se guarda: si se cambia la versión final, se **actualiza el mismo registro** (si alguien lo borró a mano, se crea otro). El proof que va es el primero verificado en la base. `Puntaje Gemini` es el de la versión (el de la fase 7 para el hook y sus variaciones) o vacío si no tiene revisión.
- **Si Airtable falla**: la versión queda FINAL en la base con el envío **pendiente** (429, 5xx o sin red) o en **error** (token sin permiso `data.records:write`, datos rechazados, sin configurar), con el botón **Reintentar envío**.
- **Modo simulado**: el chat responde desde `fixtures/mejora/mafia_king.json` (una respuesta por línea, en orden) cuando el hook es el de ese fixture; para otros hooks propone como ejemplo las variaciones que ya existen. **Modo live** (fase 10, no ejecutado): Claude Sonnet 5.5 con el contexto fijo en el system y prompt caching, salida estructurada y `fallbacks: "default"`. Cada llamada queda en el panel de costos (`mejora`).

## 12. Comprobar que todo funciona

- `GET /healthz` → `{"ok":true,"db":"ok","aiMode":"mock"}`
- `npm test` corre las pruebas (incluye el mapeo de Airtable contra el esquema real de la base).
- Con sesión iniciada, `POST /api/queue/ping` encola un trabajo de prueba y `GET /api/queue/jobs/<id>` muestra su estado.
- `npm run test:db` corre las pruebas de la cola de análisis contra una base aparte (`viralia_test`, se crea sola en el Postgres de `DATABASE_URL`; no toca los datos reales).
