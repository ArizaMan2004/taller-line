# Guía de entrega — Twilio Voice AI Hackathon

Fecha límite: **25 de enero de 2027, 5:00 pm hora del Pacífico** (8:00 pm en Venezuela).
Categoría: **Track 1 — The Voice AI Agent**.

Lee y entiende el código antes de entregar: el proyecto va a tu nombre y los jueces pueden preguntarte.

## 1. Cuentas (tú)

1. Regístrate en el hackatón: https://twilio.devpost.com (botón *Join hackathon*).
2. Crea la cuenta de Twilio: https://www.twilio.com/try-twilio (no pide tarjeta).
3. **Pide el código promocional de $25** con el formulario del hackatón (antes del 22 de enero; **no atienden del 23 de dic al 4 de ene**, así que pídelo ya). ConversationRelay **no funciona en cuentas de prueba**: necesitas el código para activar la cuenta (Billing → Add Funds → Promo Code).
4. Compra un número de Twilio con capacidad de voz (sale del crédito promocional).
5. Crea una clave gratuita de LLM en Groq: https://console.groq.com/keys. Si Groq no te deja desde Venezuela, usa Gemini (https://aistudio.google.com/apikey) con:
   - `LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai`
   - `LLM_MODEL=gemini-2.5-flash`

## 2. Publicar el servidor (gratis)

1. Sube este proyecto a un repo **público** de GitHub (con el archivo LICENSE, que ya está).
2. En https://render.com → *New → Blueprint* → elige el repo (usa `render.yaml`).
3. Llena las variables: `PUBLIC_URL` (la URL que te da Render), `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `LLM_API_KEY`, `STAFF_NUMBERS` (tu número), `HUMAN_PHONE`.
4. El plan gratis de Render "se duerme" tras 15 minutos sin uso y la primera llamada fallaría. Para mantenerlo despierto hasta que termine la evaluación (16 de febrero), crea un monitor gratis en https://cron-job.org que visite `https://TU-URL/health` cada 10 minutos.
5. En la consola de Twilio, en tu número → *Voice Configuration* → "A call comes in": **Webhook**, `https://TU-URL/voice`, **HTTP POST**.

## 3. Probar

1. Abre `https://TU-URL/` (tablero en vivo).
2. Llama desde un teléfono que **no** esté en `STAFF_NUMBERS`: pide precio de un pendón de 1×2 m, haz un pedido, pregunta por tu orden, di "quiero hablar con alguien".
3. Llama desde tu número (personal del taller): "¿qué tengo pendiente?", "la orden mil cuarenta ya está lista".
4. Prueba en inglés a mitad de la llamada.
5. Si la llamada se corta al conectar con un error 64101, cambia `MULTILINGUAL=false` y `LANGUAGE=es-US` (español solo) y vuelve a probar.

## 4. Video (menos de 3 minutos, público en YouTube)

Graba la pantalla con el tablero a un lado y el teléfono en altavoz. Guion sugerido:

1. **0:00–0:20 — El problema.** "En las imprentas pequeñas de Venezuela los pedidos llegan por teléfono, el dueño contesta las mismas preguntas todo el día y quien sabe si un trabajo está listo está en el taller, lejos de la computadora."
2. **0:20–1:20 — Llamada de cliente (en vivo).** Cotización de un pendón, confirmación del pedido, la orden aparece en el tablero. Interrúmpelo a mitad de una frase para mostrar que reacciona. Cambia a inglés.
3. **1:20–2:00 — Llamada del taller.** "La orden … ya está lista": la tarjeta pasa a *Listas* y llega el SMS al cliente.
4. **2:00–2:30 — Transferencia.** "Quiero hablar con alguien" → te pasa con una persona.
5. **2:30–2:55 — Cómo funciona.** Diagrama del README: Twilio ConversationRelay ↔ WebSocket ↔ LLM con herramientas, verificación de firmas.

Sin música con derechos de autor ni logos de terceros.

## 5. Texto para Devpost (copia y adapta)

**Nombre:** Taller Line — one phone number for the whole print shop

**Elevator pitch:** A bilingual voice agent that is both the front desk and the job tracker of a small print shop: customers get quotes and place orders by phone, staff update jobs hands-free, and customers get an SMS when their order is ready.

**Qué hace / Cómo se construyó / Retos / Qué sigue:** usa las secciones del README (Why, What it does, Architecture). En "Retos" menciona: mantener el historial fiel a lo que el cliente realmente escuchó cuando interrumpe, separar permisos entre clientes y personal por identificador de llamada, y la latencia con streaming de tokens.

**Número para los jueces:** tu número de Twilio.

**Enlaces:** repo público de GitHub y video de YouTube.

## 6. Cobro si ganas

Devpost/Twilio pedirán el formulario **W-8BEN** (residente fuera de EE. UU.). Los ganadores se anuncian el 19 de febrero de 2027.
