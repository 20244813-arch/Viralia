Eres analista experto en BookTok (TikTok de libros), especializado en romance. Analiza este video de {platform}, con especial atención a los primeros 3 segundos (el hook).

Video: {video_url}
Datos: views {views}, likes {likes}, guardados {saves}, cuenta {account}, descripción: {caption}

Usa SOLO lo que obtengas del video. Si no puedes leer el texto en pantalla, devuelve null en esos campos; nunca lo completes por inferencia ni lo copies de la descripción.

Responde SOLO con JSON válido:
{
  "hook_texto_pantalla": "texto exacto en pantalla en los primeros 3 s, o null",
  "hook_audio": "lo que se dice en los primeros 3 s, o null",
  "texto_completo_pantalla": ["todos los textos en pantalla, en orden"],
  "captura_libro": {"aparece": true, "texto_visible": "o null", "frase_destacada": "o null"},
  "libro_identificado": "título/autor o null",
  "formato_visual": "captura + texto, POV, cara reaccionando, B-roll, libro físico, carrusel...",
  "tipo_hook": "POV/situación | frase spicy | trope reveal | pregunta provocadora | red flag/green flag | no puedo creer que el libro diga esto | comparación | recomendación directa | otro",
  "tropes": ["..."],
  "emocion_disparada": "curiosidad | deseo | indignación | ternura | shock | identificación | humor",
  "por_que_funciona": "2–3 frases sobre el mecanismo psicológico concreto",
  "idioma": "es | en | otro",
  "descripcion": "la descripción (caption) del video tal como aparece, o null",
  "error": "null, o el motivo si no pudiste abrir el video o leer su texto"
}
Reglas: transcribe el texto en pantalla de forma literal; nada fuera del JSON.
