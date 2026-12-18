import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import WebSocket from "ws";
import { createApp } from "../src/server.js";
import { OrderStore } from "../src/orders.js";
import { connectActionTwiml, twilioSignature, validateSignature, voiceTwiml } from "../src/twilio.js";
import { fakeLLM, prompt, setup, text } from "./helpers.js";

test("voiceTwiml arma ConversationRelay multilingüe y escapa XML", () => {
  const xml = voiceTwiml({ wsUrl: "wss://x.test/relay", actionUrl: "https://x.test/connect-action", welcomeGreeting: 'Hola "Taller" & co', caller: "+58414" });
  assert.match(xml, /<Connect action="https:\/\/x.test\/connect-action">/);
  assert.match(xml, /url="wss:\/\/x.test\/relay"/);
  assert.match(xml, /language="multi" ttsProvider="ElevenLabs"/);
  assert.match(xml, /welcomeGreeting="Hola &quot;Taller&quot; &amp; co"/);
  assert.match(xml, /<Parameter name="caller" value="\+58414"\/>/);
  const single = voiceTwiml({ wsUrl: "wss://x/relay", multilingual: false, language: "es-MX" });
  assert.match(single, /language="es-MX"/);
  assert.doesNotMatch(single, /ElevenLabs/);
});

test("connectActionTwiml marca al humano o se despide", () => {
  const handoff = JSON.stringify({ reasonCode: "live-agent-handoff", lang: "es" });
  assert.match(connectActionTwiml({ handoffData: handoff, humanPhone: "+584120000000", callerId: "+1555" }), /<Dial callerId="\+1555" timeout="25">\+584120000000<\/Dial>/);
  assert.match(connectActionTwiml({ handoffData: handoff }), /te devolverá la llamada/);
  assert.match(connectActionTwiml({ handoffData: "{}" }), /<Hangup\/>/);
});

test("firma de Twilio: coincide con el ejemplo oficial de la documentación", () => {
  const params = { Digits: "1234", To: "+18005551212", From: "+14158675310", Caller: "+14158675310", CallSid: "CA1234567890ABCDE" };
  assert.equal(twilioSignature("12345", "https://example.com/myapp.php?foo=1&bar=2", params), "L/OH5YylLD5NRKLltdqwSvS0BnU=");
});

test("firma de Twilio: valida la correcta y rechaza cambios", () => {
  const params = { CallSid: "CA1", From: "+58414" };
  const sig = twilioSignature("token", "https://x.test/voice", params);
  assert.ok(validateSignature("token", sig, "https://x.test/voice", params));
  assert.ok(!validateSignature("token", sig, "https://x.test/voice", { ...params, From: "+1" }));
  assert.ok(!validateSignature("otro", sig, "https://x.test/voice", params));
  assert.ok(!validateSignature("token", undefined, "https://x.test/voice", params));
});

async function start(rounds, config = {}) {
  const store = new OrderStore({ seed: true });
  const llm = fakeLLM(rounds);
  const { server } = createApp({
    config: { businessName: "Imprenta Prueba", publicUrl: "", staffNumbers: [], multilingual: true, welcomeGreeting: "Hola", session: { silenceMs: 0 }, ...config },
    llm, store, log: { error() {} },
  });
  server.listen(0);
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base, store, llm };
}

test("servidor: webhook de voz, llamada por WebSocket y tablero en vivo", async () => {
  const { server, base } = await start([[text("Hola, "), text("¿en qué te ayudo?")]]);
  try {
    const voice = await fetch(`${base}/voice`, { method: "POST", body: new URLSearchParams({ From: "+584141112233", CallSid: "CA9" }) });
    const twiml = await voice.text();
    assert.equal(voice.status, 200);
    assert.match(twiml, new RegExp(`url="ws://127.0.0.1:\\d+/relay"`));

    const orders = await fetch(`${base}/api/orders`).then((r) => r.json());
    assert.equal(orders.length, 3);
    assert.match(await fetch(base).then((r) => r.text()), /Taller Line/);

    // escucha eventos del tablero
    const sse = await fetch(`${base}/events`);
    const reader = sse.body.getReader();
    const ws = new WebSocket(`${base.replace("http", "ws")}/relay`);
    await once(ws, "open");
    const got = [];
    ws.on("message", (d) => got.push(JSON.parse(d.toString())));
    ws.send(setup("+584141112233", { callSid: "CA9" }));
    ws.send(prompt("buenas"));
    const deadline = Date.now() + 2000;
    while (!got.some((m) => m.last) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    assert.equal(got.map((m) => m.token).join(""), "Hola, ¿en qué te ayudo?");
    assert.equal(got.at(-1).last, true);

    let feed = "";
    const dec = new TextDecoder();
    while (!feed.includes('"type":"transcript"')) feed += dec.decode((await reader.read()).value);
    assert.match(feed, /event: hello/);
    assert.match(feed, /"caller":"\+584141112233"/);
    await reader.cancel();
    ws.close();
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});

test("servidor: con TWILIO_AUTH_TOKEN rechaza peticiones sin firma válida", async () => {
  const { server, base } = await start([], { authToken: "secreto", publicUrl: "https://taller.test" });
  try {
    const body = { From: "+58414", CallSid: "CA1" };
    const bad = await fetch(`${base}/voice`, { method: "POST", body: new URLSearchParams(body) });
    assert.equal(bad.status, 403);
    const sig = twilioSignature("secreto", "https://taller.test/voice", body);
    const ok = await fetch(`${base}/voice`, { method: "POST", body: new URLSearchParams(body), headers: { "X-Twilio-Signature": sig } });
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /url="wss:\/\/taller.test\/relay"/);

    const ws = new WebSocket(`${base.replace("http", "ws")}/relay`);
    const [err] = await once(ws, "error");
    assert.match(String(err.message), /403/);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
});
