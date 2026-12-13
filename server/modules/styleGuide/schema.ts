import { z } from 'zod';
import type { StyleGuideData } from '../../../shared/styleGuide.js';

// JSON de prompts/06_guia_estilo.md, validado con Zod.

const text = z.string().trim().min(1, 'no puede quedar vacío');
const list = z.array(z.string()).transform((xs) => xs.map((x) => x.trim()).filter(Boolean));

export const StyleGuideSchema = z.object({
  tono: text,
  reglas: list.refine((xs) => xs.length > 0, 'debe tener al menos una regla'),
  estructuras: z
    .array(
      z.object({
        nombre: text,
        plantilla: z.string().trim().default(''),
        ejemplo: z.string().trim().default(''),
      }),
    )
    .default([]),
  largo: z.string().trim().default(''),
  usar: list.default([]),
  evitar: list.default([]),
  ejemplos_aprobados: list.default([]),
  ejemplos_corregidos: z
    .array(
      z.object({
        antes: z.string().trim().default(''),
        por_que_no: z.string().trim().default(''),
        despues: z.string().trim().default(''),
      }),
    )
    .default([]),
}) satisfies z.ZodType<StyleGuideData, any>;

export class InvalidStyleGuideJson extends Error {}

const describe = (err: z.ZodError) =>
  err.issues
    .slice(0, 5)
    .map((i) => `${i.path.join('.') || '(raíz)'}: ${i.message}`)
    .join('; ');

/** Saca el JSON de la respuesta (tolera ```json … ``` o texto alrededor) y lo valida. */
export function parseStyleGuide(raw: string): StyleGuideData {
  let body = raw.trim();
  const fenced = body.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) body = fenced[1].trim();
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) throw new InvalidStyleGuideJson('La respuesta no contiene un objeto JSON.');
  let json: unknown;
  try {
    json = JSON.parse(body.slice(start, end + 1));
  } catch (err) {
    throw new InvalidStyleGuideJson(`JSON mal formado: ${err instanceof Error ? err.message : err}`);
  }
  const parsed = StyleGuideSchema.safeParse(json);
  if (!parsed.success) {
    throw new InvalidStyleGuideJson(`El JSON no cumple el formato de prompts/06_guia_estilo.md: ${describe(parsed.error)}`);
  }
  return parsed.data;
}


const key = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
function uniqueBy<T>(items: T[], k: (t: T) => string): T[] {
  const seen = new Set<string>();
  return items.filter((t) => {
    const id = k(t);
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * Une guías parciales (partes consecutivas de una conversación) sin modelo:
 * listas sin repetidos en orden de aparición; tono y largo de la última parte que los trae
 * (la persona corrige más tarde). Un ejemplo aprobado que después se corrigió sale de "aprobados".
 * La usa el modo simulado y, en modo live, es el respaldo si la combinación con Claude falla.
 */
export function mergeGuidesInCode(guides: StyleGuideData[]): StyleGuideData {
  if (guides.length === 1) return guides[0];
  const last = <K extends 'tono' | 'largo'>(k: K) => [...guides].reverse().find((g) => g[k].trim())?.[k] ?? '';
  const corregidos = uniqueBy(guides.flatMap((g) => g.ejemplos_corregidos), (c) => key(c.antes + '|' + c.despues));
  const rechazados = new Set(corregidos.map((c) => key(c.antes)));
  return {
    tono: last('tono'),
    reglas: uniqueBy(guides.flatMap((g) => g.reglas), key),
    estructuras: uniqueBy(guides.flatMap((g) => g.estructuras), (e) => key(e.nombre)),
    largo: last('largo'),
    usar: uniqueBy(guides.flatMap((g) => g.usar), key),
    evitar: uniqueBy(guides.flatMap((g) => g.evitar), key),
    ejemplos_aprobados: uniqueBy(guides.flatMap((g) => g.ejemplos_aprobados), key).filter((e) => !rechazados.has(key(e))),
    ejemplos_corregidos: corregidos,
  };
}
