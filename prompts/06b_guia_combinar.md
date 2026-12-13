Eres editor experto en BookTok romance. Una conversación larga se dividió en {n_partes} partes consecutivas y de cada parte se extrajo una guía de estilo parcial. Combínalas en UNA sola guía con el mismo formato.

<guias_parciales>{json_guias}</guias_parciales>

Responde SOLO con JSON, con el mismo formato de las guías parciales:
{
  "tono": "...",
  "reglas": ["..."],
  "estructuras": [{"nombre": "...", "plantilla": "...", "ejemplo": "..."}],
  "largo": "...",
  "usar": ["..."],
  "evitar": ["..."],
  "ejemplos_aprobados": ["..."],
  "ejemplos_corregidos": [{"antes": "...", "por_que_no": "...", "despues": "..."}]
}
Reglas:
- Usa solo lo que está en las guías parciales; no inventes reglas ni ejemplos
- Une lo repetido en una sola entrada y conserva todo lo distinto
- Si dos partes se contradicen, manda la parte posterior (la persona corrigió más tarde en la conversación)
- Si algo aparece como aprobado en una parte y como rechazado en otra posterior, va en evitar o en ejemplos_corregidos, nunca en ejemplos_aprobados
- Copia los ejemplos tal cual, sin reescribirlos
