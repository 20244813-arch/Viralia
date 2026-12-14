import type { AnalysisChecks, PassageChecks, ProofItem } from '../../../shared/books.js';
import { prisma, withDbRetry } from '../../db.js';
import { idFromUrl, normalizeUrl } from '../airtable/records.js';
import type { Candidate, RawHook, RawHooksResult, RawPassage, RawProof } from './schema.js';
import { normalizeText, type Matcher } from './textMatch.js';

// Validación automática del resultado de la pasada 2 (igual en mock y en live):
//  - pasaje_completo y frase_para_pantalla existen textualmente en el manuscrito (búsqueda normalizada)
//  - cada línea de diálogo del cuerpo existe en el manuscrito (también deshaciendo el algospeak)
//  - cada video del proof existe en la base
//  - exactamente 1 hook con 3 a 5 variaciones y un cuerpo no vacío
//  - sin spoilers del final si no están permitidos (esos pasajes se descartan)

export const MIN_VARIATIONS = 3;
export const MAX_VARIATIONS = 5;

export interface ValidatedHook {
  hook_id: string;
  angulo: string;
  tipo_hook: string;
  hook: string;
  variaciones: string[];
  why_this_hook: string;
  proof: ProofItem[];
  proofOk: boolean;
  formato_sugerido: string;
}

export interface ValidatedPassage {
  raw: RawPassage;
  es_spoiler_final: boolean;
  hooks: ValidatedHook[];
  checks: PassageChecks;
  ok: boolean;
}

/** Clave con la que se busca un video del proof: su id, o la misma clave de deduplicación que usa la sincronización. */
export function proofKey(p: Pick<RawProof, 'url' | 'video_id'>): { id: string | null; dedupeKey: string | null } {
  const url = p.url?.trim() ?? '';
  let dedupeKey: string | null = null;
  if (url) {
    const external = idFromUrl(url);
    const platform = /tiktok\.com/i.test(url) ? 'tiktok' : /instagram\.com/i.test(url) ? 'instagram' : null;
    dedupeKey = external && platform ? `${platform}:${external}` : `url:${normalizeUrl(url)}`;
  }
  return { id: p.video_id?.trim() || null, dedupeKey };
}

export type VideoLookup = (keys: { ids: string[]; dedupeKeys: string[] }) => Promise<{ id: string; dedupeKey: string }[]>;

export const dbVideoLookup: VideoLookup = ({ ids, dedupeKeys }) =>
  withDbRetry(() =>
    prisma.video.findMany({
      where: { OR: [{ id: { in: ids } }, { dedupeKey: { in: dedupeKeys } }] },
      select: { id: true, dedupeKey: true },
    }),
  );

function structureProblems(p: RawPassage): string[] {
  const problems: string[] = [];
  if (!p.cuerpo.trim()) problems.push('Sin cuerpo.');
  if (p.hooks.length !== 1) problems.push(`Tiene ${p.hooks.length} hooks; debe tener exactamente 1.`);
  const h = p.hooks[0];
  if (h) {
    if (!h.hook.trim()) problems.push('El hook no tiene texto principal.');
    const n = h.variaciones.length;
    if (n < MIN_VARIATIONS || n > MAX_VARIATIONS) problems.push(`El hook tiene ${n} variaciones; deben ser de ${MIN_VARIATIONS} a ${MAX_VARIATIONS}.`);
    if (!h.proof.length) problems.push('El hook no tiene proof.');
  }
  if (!p.frase_para_pantalla.trim()) problems.push('Sin frase para pantalla.');
  return problems;
}

export interface ValidationResult {
  passages: ValidatedPassage[];
  checks: AnalysisChecks;
}

export async function validateHooksResult(
  raw: RawHooksResult,
  matcher: Matcher,
  opts: { spoilers: boolean; maxPassages?: number; candidates?: Candidate[]; lookup?: VideoLookup },
): Promise<ValidationResult> {
  const lookup = opts.lookup ?? dbVideoLookup;

  // Spoiler del final: lo que diga la pasada 2 o, si no lo dice, el candidato de la pasada 1 con el mismo texto
  const spoilerCandidates = new Set(
    (opts.candidates ?? []).filter((c) => c.es_spoiler_final).map((c) => normalizeText(c.pasaje_completo).slice(0, 200)),
  );
  const isSpoiler = (p: RawPassage) => p.es_spoiler_final || spoilerCandidates.has(normalizeText(p.pasaje_completo).slice(0, 200));

  const sorted = [...raw.pasajes].sort((a, b) => a.rank - b.rank);
  const discarded = opts.spoilers ? [] : sorted.filter(isSpoiler);
  const allowed = opts.spoilers ? sorted : sorted.filter((p) => !isSpoiler(p));
  // Si el modelo devuelve más pasajes de los pedidos, se quedan los de mejor rank
  const kept = opts.maxPassages ? allowed.slice(0, opts.maxPassages) : allowed;

  // Todos los videos del proof en una sola consulta
  const allProof = kept.flatMap((p) => p.hooks.flatMap((h) => h.proof));
  const keys = allProof.map(proofKey);
  const found = allProof.length
    ? await lookup({
        ids: [...new Set(keys.map((k) => k.id).filter((x): x is string => !!x))],
        dedupeKeys: [...new Set(keys.map((k) => k.dedupeKey).filter((x): x is string => !!x))],
      })
    : [];
  const byId = new Map(found.map((v) => [v.id, v.id]));
  const byKey = new Map(found.map((v) => [v.dedupeKey, v.id]));

  const toProof = (r: RawProof): ProofItem => {
    const k = proofKey(r);
    const videoId = (k.id && byId.get(k.id)) || (k.dedupeKey && byKey.get(k.dedupeKey)) || null;
    return {
      patron: r.patron,
      cuenta: r.cuenta,
      fuente: r.fuente,
      plataforma: r.plataforma,
      views: r.views ?? null,
      url: r.url,
      hook_original: r.hook_original,
      conexion: r.conexion,
      video_id: videoId,
      valid: !!videoId,
    };
  };
  const toHook = (h: RawHook): ValidatedHook => {
    const proof = h.proof.map(toProof);
    return {
      hook_id: h.hook_id || 'H1',
      angulo: h.angulo,
      tipo_hook: h.tipo_hook,
      hook: h.hook,
      variaciones: h.variaciones,
      why_this_hook: h.why_this_hook,
      proof,
      proofOk: proof.length > 0 && proof.every((x) => x.valid),
      formato_sugerido: h.formato_sugerido,
    };
  };

  const passages = kept.map((p): ValidatedPassage => {
    const hooks = p.hooks.map(toHook);
    const checks: PassageChecks = {
      pasaje: matcher.checkQuote(p.pasaje_completo),
      frase: p.frase_para_pantalla.trim()
        ? matcher.checkQuote(p.frase_para_pantalla)
        : { ok: false, note: 'Sin frase para pantalla.', closest: null, chapter: null, page: null },
      cuerpo: matcher.checkBody(p.cuerpo),
      estructura: structureProblems(p),
      proofInvalidos: hooks.reduce((n, h) => n + h.proof.filter((x) => !x.valid).length, 0),
    };
    const ok =
      checks.pasaje.ok &&
      checks.frase.ok &&
      checks.cuerpo.every((l) => l.ok) &&
      !checks.estructura.length &&
      hooks.every((h) => h.proofOk);
    return { raw: p, es_spoiler_final: isSpoiler(p), hooks, checks, ok };
  });

  const count = (pred: (p: ValidatedPassage) => [number, number]): [number, number] =>
    passages.reduce<[number, number]>((acc, p) => {
      const [a, b] = pred(p);
      return [acc[0] + a, acc[1] + b];
    }, [0, 0]);

  return {
    passages,
    checks: {
      pasajes: passages.length,
      pasajesOk: passages.filter((p) => p.ok).length,
      citas: {
        pasaje: count((p) => [p.checks.pasaje.ok ? 1 : 0, 1]),
        frase: count((p) => [p.checks.frase.ok ? 1 : 0, 1]),
        cuerpo: count((p) => [p.checks.cuerpo.filter((l) => l.ok).length, p.checks.cuerpo.length]),
      },
      proof: count((p) => {
        const items = p.hooks.flatMap((h) => h.proof);
        return [items.filter((x) => x.valid).length, items.length];
      }),
      estructuraConProblemas: passages.filter((p) => p.checks.estructura.length > 0).length,
      spoilersDescartados: discarded.map((p) => ({ rank: p.rank, titulo: p.titulo })),
      sobrantes: allowed.length - kept.length,
    },
  };
}
