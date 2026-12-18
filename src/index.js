// Punto de entrada: lee la configuración del entorno y arranca el servidor.
import { createLLM } from "./llm.js";
import { OrderStore } from "./orders.js";
import { createApp } from "./server.js";
import { createNotifier } from "./twilio.js";

const env = process.env;
const list = (v) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const businessName = env.BUSINESS_NAME || "Imprenta Demo";
const config = {
  businessName,
  publicUrl: env.PUBLIC_URL || "",
  authToken: env.TWILIO_AUTH_TOKEN || "",
  skipSignature: env.SKIP_TWILIO_SIGNATURE === "true",
  twilioPhone: env.TWILIO_PHONE_NUMBER || "",
  humanPhone: env.HUMAN_PHONE || "",
  staffNumbers: list(env.STAFF_NUMBERS),
  multilingual: env.MULTILINGUAL !== "false",
  language: env.LANGUAGE || "es-US",
  voice: env.VOICE || "",
  hints: env.HINTS || "pendón,vinil,volantes,tarjetas,etiquetas,corte láser,MDF,acrílico,banner,flyers",
  welcomeGreeting: env.WELCOME_GREETING
    || `Hola, gracias por llamar a ${businessName}. Hello, you can also speak English. ¿En qué te ayudo?`,
  session: { silenceMs: Number(env.SILENCE_MS ?? 12000) },
};

const llm = createLLM({
  baseUrl: env.LLM_BASE_URL || "https://api.groq.com/openai/v1",
  apiKey: env.LLM_API_KEY || "",
  model: env.LLM_MODEL || "llama-3.3-70b-versatile",
});

const store = new OrderStore({ file: env.DATA_FILE || null });
const notifier = createNotifier({
  accountSid: env.TWILIO_ACCOUNT_SID, authToken: env.TWILIO_AUTH_TOKEN, from: env.TWILIO_PHONE_NUMBER, businessName,
});

if (!env.LLM_API_KEY) console.warn("Aviso: LLM_API_KEY no está definido; las llamadas no podrán responder.");
if (!config.authToken) console.warn("Aviso: TWILIO_AUTH_TOKEN no está definido; no se validan las firmas de Twilio.");

const { server } = createApp({ config, llm, store, notifier });
const port = Number(env.PORT || 8080);
server.listen(port, () => console.log(`Taller Line escuchando en el puerto ${port} (${config.publicUrl || "sin PUBLIC_URL"})`));
