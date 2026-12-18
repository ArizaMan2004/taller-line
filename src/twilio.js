// TwiML, validación de firmas de Twilio y aviso por SMS.
import { createHmac, timingSafeEqual } from "node:crypto";

export const xmlEscape = (s) => String(s ?? "")
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

const attrs = (obj) => Object.entries(obj)
  .filter(([, v]) => v !== undefined && v !== null && v !== "")
  .map(([k, v]) => ` ${k}="${xmlEscape(v)}"`).join("");

/**
 * TwiML para una llamada entrante: <Connect><ConversationRelay>.
 * Con multilingual=true usa language="multi" (detección automática; Twilio exige ElevenLabs para TTS).
 */
export function voiceTwiml({ wsUrl, actionUrl, welcomeGreeting, multilingual = true, language = "es-US", voice, hints, caller }) {
  const relay = attrs({
    url: wsUrl,
    welcomeGreeting,
    ...(multilingual ? { language: "multi", ttsProvider: "ElevenLabs" } : { language }),
    voice,
    interruptible: "any",
    ignoreBackchannel: "true",
    dtmfDetection: "true",
    hints,
  });
  const param = caller ? `\n      <Parameter${attrs({ name: "caller", value: caller })}/>` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect${attrs({ action: actionUrl })}>
    <ConversationRelay${relay}>${param}
    </ConversationRelay>
  </Connect>
</Response>`;
}

/** TwiML que Twilio pide al terminar la sesión de ConversationRelay (action de <Connect>). */
export function connectActionTwiml({ handoffData, humanPhone, callerId }) {
  let data = {};
  try { data = JSON.parse(handoffData || "{}"); } catch { /* sin datos */ }
  const en = data.lang === "en";
  if (data.reasonCode === "live-agent-handoff") {
    if (humanPhone) {
      return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Dial${attrs({ callerId, timeout: "25" })}>${xmlEscape(humanPhone)}</Dial>
  <Say${attrs({ language: en ? "en-US" : "es-US" })}>${en ? "Nobody could answer right now. Please call again later." : "En este momento nadie pudo atender. Por favor llama más tarde."}</Say>
  <Hangup/>
</Response>`;
    }
    return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say${attrs({ language: en ? "en-US" : "es-US" })}>${en ? "The shop team will call you back soon. Goodbye!" : "El equipo del taller te devolverá la llamada pronto. ¡Hasta luego!"}</Say>
  <Hangup/>
</Response>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Hangup/>
</Response>`;
}

/** Firma de Twilio: base64(HMAC-SHA1(authToken, url + claves ordenadas + valores)). */
export function twilioSignature(authToken, url, params = {}) {
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + (params[k] ?? ""), url);
  return createHmac("sha1", authToken).update(Buffer.from(data, "utf8")).digest("base64");
}

export function validateSignature(authToken, signature, urls, params = {}) {
  if (!signature) return false;
  const given = Buffer.from(signature);
  for (const url of [].concat(urls)) {
    const expected = Buffer.from(twilioSignature(authToken, url, params));
    if (expected.length === given.length && timingSafeEqual(expected, given)) return true;
  }
  return false;
}

/** Envía un SMS al cliente cuando su orden está lista (opcional). */
export function createNotifier({ accountSid, authToken, from, businessName, fetchImpl = fetch, log = console }) {
  return {
    async orderReady(order) {
      if (!accountSid || !authToken || !from || !order.customerPhone) return false;
      const body = `${businessName}: tu orden #${order.id} está lista para retirar. / Your order #${order.id} is ready for pickup.`;
      const res = await fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
        method: "POST",
        headers: {
          Authorization: "Basic " + Buffer.from(`${accountSid}:${authToken}`).toString("base64"),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ To: order.customerPhone, From: from, Body: body }),
      });
      if (!res.ok) {
        log.error?.(`SMS falló (${res.status}): ${(await res.text().catch(() => "")).slice(0, 200)}`);
        return false;
      }
      return true;
    },
  };
}
