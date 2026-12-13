Eres editor experto en BookTok romance. Te entrego una conversación donde una persona entrenó a un asistente para escribir hooks con un estilo específico. Extrae de ella una guía de estilo que otro modelo pueda seguir.

<conversacion>{conversacion}</conversacion>
{manuscrito_opcional}

Responde SOLO con JSON:
{
  "tono": "cómo suena el estilo, en 2–3 frases",
  "reglas": ["reglas concretas de escritura"],
  "estructuras": [{"nombre": "...", "plantilla": "...", "ejemplo": "..."}],
  "largo": "largo ideal del hook",
  "usar": ["palabras, expresiones, emojis o formatos que el estilo usa"],
  "evitar": ["lo que el estilo evita"],
  "ejemplos_aprobados": ["hooks que la persona aprobó o elogió"],
  "ejemplos_corregidos": [{"antes": "...", "por_que_no": "...", "despues": "..."}]
}
Reglas:
- Usa solo lo que está en la conversación; no inventes reglas ni ejemplos
- Las correcciones y preferencias que expresó la persona pesan más que lo que escribió el asistente
- Si la persona rechazó algo, va en evitar o en ejemplos_corregidos, nunca en ejemplos_aprobados
