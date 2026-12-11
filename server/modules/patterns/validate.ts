import { platformLabel } from './prompt.js';
import { InvalidPatternsJson, type Evidence, type Pattern, type PatternLibraryData, type RawLibrary } from './schema.js';
import type { ReferenceVideo } from './selection.js';

// Reglas de prompts/02_patrones.md aplicadas en código, para no depender de que el modelo las cumpla:
// - La evidencia solo puede citar videos enviados; lo que no existe se descarta ("nunca inventes videos").
// - Cuenta, fuente, plataforma, views, URL y hook se toman de la base, no del modelo ("ni cuentas ni cifras").
// - Un patrón con 1 video de evidencia queda con fuerza "media"; sin evidencia, se descarta.
// - Entre 5 y 10 patrones: con menos, la respuesta se considera inválida y se reintenta; con más, se recortan.

export const MIN_PATTERNS = 5;
export const MAX_PATTERNS = 10;

export type { LibraryChecks } from '../../../shared/patterns.js';
import type { LibraryChecks } from '../../../shared/patterns.js';

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const str = (v: unknown) => (v == null ? '' : String(v).trim());
const normAccount = (s: string) => s.toLowerCase().replace(/^@/, '').trim();
const normUrl = (s: string) => s.toLowerCase().replace(/^https?:\/\/(www\.|m\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
const toNumber = (v: unknown) => {
  if (typeof v === 'number') return v;
  const n = Number(str(v).replace(/[,\s]/g, ''));
  return Number.isFinite(n) && str(v) !== '' ? n : null;
};

export function verifyLibrary(raw: RawLibrary, videos: ReferenceVideo[]): { data: PatternLibraryData; checks: LibraryChecks } {
  const byId = new Map(videos.map((v) => [v.id, v]));
  const byUrl = new Map(videos.map((v) => [normUrl(v.url), v]));

  const checks: LibraryChecks = {
    videosEnviados: videos.length,
    patrones: 0,
    evidencias: 0,
    evidenciaDescartada: [],
    datosCorregidos: [],
    fuerzaAjustada: [],
    patronesDescartados: [],
    videosCitados: 0,
  };

  let patterns: Pattern[] = [];
  for (const p of raw.patrones) {
    const seen = new Set<string>();
    const evidencia: Evidence[] = [];
    for (const e of p.evidencia) {
      const video = byId.get(str(e.video_id)) ?? (str(e.url) ? byUrl.get(normUrl(str(e.url))) : undefined);
      if (!video) {
        checks.evidenciaDescartada.push({
          patron: p.id,
          video: str(e.video_id) || str(e.url) || '(sin id ni url)',
          motivo: 'no está entre los videos enviados',
        });
        continue;
      }
      if (seen.has(video.id)) continue;
      seen.add(video.id);

      const truth: Evidence = {
        video_id: video.id,
        cuenta: `@${video.account}`,
        fuente: video.source,
        plataforma: platformLabel(video.platform),
        views: video.views,
        url: video.url,
        hook: video.analysis.hook_texto_pantalla ?? '',
      };
      const campos: string[] = [];
      if (str(e.video_id) !== video.id) campos.push('video_id');
      if (str(e.cuenta) && normAccount(str(e.cuenta)) !== normAccount(truth.cuenta)) campos.push('cuenta');
      if (str(e.fuente) && str(e.fuente).toLowerCase() !== truth.fuente) campos.push('fuente');
      if (str(e.plataforma) && str(e.plataforma).toLowerCase() !== truth.plataforma.toLowerCase()) campos.push('plataforma');
      if (e.views != null && toNumber(e.views) !== truth.views) campos.push('views');
      if (str(e.url) && normUrl(str(e.url)) !== normUrl(truth.url)) campos.push('url');
      // Un hook recortado se acepta; uno distinto, no. En ambos casos se guarda el texto real completo.
      if (str(e.hook) && !squash(truth.hook).includes(squash(str(e.hook)))) campos.push('hook');
      if (campos.length) checks.datosCorregidos.push({ patron: p.id, video_id: video.id, campos });
      evidencia.push(truth);
    }

    if (!evidencia.length) {
      checks.patronesDescartados.push({ id: p.id, nombre: p.nombre, motivo: 'sin evidencia real' });
      continue;
    }
    let fuerza = p.fuerza as Pattern['fuerza'];
    if (evidencia.length < 2 && fuerza === 'alta') {
      fuerza = 'media';
      checks.fuerzaAjustada.push(p.id);
    }
    patterns.push({ ...p, fuerza, evidencia });
  }

  if (patterns.length < MIN_PATTERNS) {
    throw new InvalidPatternsJson(
      `Quedaron ${patterns.length} patrones con evidencia real; se piden entre ${MIN_PATTERNS} y ${MAX_PATTERNS}.` +
        (checks.patronesDescartados.length ? ` Descartados: ${checks.patronesDescartados.map((d) => d.id).join(', ')}.` : ''),
    );
  }
  if (patterns.length > MAX_PATTERNS) {
    // Se quedan los de fuerza alta y más evidencia
    const keep = [...patterns]
      .sort((a, b) => Number(b.fuerza === 'alta') - Number(a.fuerza === 'alta') || b.evidencia.length - a.evidencia.length)
      .slice(0, MAX_PATTERNS);
    for (const p of patterns.filter((x) => !keep.includes(x))) {
      checks.patronesDescartados.push({ id: p.id, nombre: p.nombre, motivo: `sobra: máximo ${MAX_PATTERNS} patrones` });
    }
    patterns = patterns.filter((p) => keep.includes(p));
  }

  // IDs únicos (P1, P2…): se renumeran solo si el modelo repitió o dejó alguno vacío
  const ids = patterns.map((p) => p.id);
  if (new Set(ids).size !== ids.length) patterns = patterns.map((p, i) => ({ ...p, id: `P${i + 1}` }));

  checks.patrones = patterns.length;
  checks.evidencias = patterns.reduce((n, p) => n + p.evidencia.length, 0);
  checks.videosCitados = new Set(patterns.flatMap((p) => p.evidencia.map((e) => e.video_id))).size;

  return {
    data: { patrones: patterns, observaciones_generales: raw.observaciones_generales, que_evitar: raw.que_evitar },
    checks,
  };
}
