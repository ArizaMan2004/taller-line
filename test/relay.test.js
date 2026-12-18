import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { EventEmitter } from "node:events";
import { CallSession } from "../src/relay.js";
import { OrderStore } from "../src/orders.js";
import { fakeLLM, prompt, setup, spokenText, text, tool } from "./helpers.js";

const STAFF = "+584249998877";

function makeSession(rounds, { store = new OrderStore({ seed: false }), config = {}, notifier = null } = {}) {
  const sent = [];
  const events = new EventEmitter();
  const log = [];
  events.on("call", (e) => log.push(e));
  const llm = fakeLLM(rounds);
  const session = new CallSession({
    send: (m) => sent.push(m), llm, store, events, notifier,
    config: { businessName: "Imprenta Prueba", staffNumbers: [STAFF], endDelayPerChar: 0, ...config },
  });
  return { session, sent, llm, store, log };
}

test("un cliente recibe la respuesta en tokens y el último token lleva last:true", async () => {
  const { session, sent, llm, log } = makeSession([[text("¡Hola! "), text("¿Qué necesitas "), text("imprimir?")]]);
  await session.handleMessage(setup());
  await session.handleMessage(prompt("Hola, buenas"));
  assert.equal(session.role, "customer");
  assert.equal(spokenText(sent), "¡Hola! ¿Qué necesitas imprimir?");
  assert.deepEqual(sent.map((m) => m.last), [false, false, true]);
  assert.ok(sent.every((m) => m.type === "text" && !("lang" in m)));
  // el LLM recibió el prompt de sistema de cliente y sus herramientas
  assert.match(llm.calls[0].messages[0].content, /CLIENTE/);
  assert.ok(llm.calls[0].tools.includes("create_order"));
  assert.ok(!llm.calls[0].tools.includes("update_order_status"));
  assert.ok(log.some((e) => e.type === "transcript" && e.speaker === "caller" && e.text === "Hola, buenas"));
});

test("el personal del taller se reconoce por su número y obtiene herramientas de taller", async () => {
  const { session, llm } = makeSession([[text("Listo.")]]);
  await session.handleMessage(setup("+58 424-999-8877"));
  await session.handleMessage(prompt("¿qué tengo pendiente?"));
  assert.equal(session.role, "staff");
  assert.match(llm.calls[0].messages[0].content, /PERSONAL DEL TALLER/);
  assert.ok(llm.calls[0].tools.includes("update_order_status"));
  assert.ok(!llm.calls[0].tools.includes("create_order"));
});

test("ciclo de herramientas: cotiza, crea la orden y luego habla con el resultado", async () => {
  const { session, sent, store, llm } = makeSession([
    [text("Déjame calcular. "), tool("get_quote", { product: "pendón", widthCm: 100, heightCm: 200 })],
    [text("Serían veintiocho dólares. ¿Lo confirmo?")],
    [tool("create_order", { customerName: "Ana", product: "pendón", description: "100x200 cm", total: 28 })],
    [text("Listo, tu orden es la uno, cero, cuatro, cero.")],
  ]);
  await session.handleMessage(setup("+584141112233"));
  await session.handleMessage(prompt("Quiero un pendón de un metro por dos"));
  const quoteResult = JSON.parse(llm.calls[1].messages.at(-1).content);
  assert.equal(quoteResult.total, 28);
  assert.equal(spokenText(sent), "Déjame calcular. Serían veintiocho dólares. ¿Lo confirmo?");
  assert.equal(sent.filter((m) => m.last).length, 1);

  sent.length = 0;
  await session.handleMessage(prompt("Sí, a nombre de Ana"));
  const order = store.get("1040");
  assert.equal(order.customerName, "Ana");
  assert.equal(order.customerPhone, "+584141112233");
  assert.equal(spokenText(sent), "Listo, tu orden es la uno, cero, cuatro, cero.");
});

test("una interrupción corta la respuesta y deja en el historial sólo lo que se alcanzó a decir", async () => {
  const { session, sent, llm } = makeSession([
    [text("El pendón cuesta "), { delay: 40 }, text("veintiocho dólares y además "), { delay: 200 }, text("NO DEBE SALIR")],
    [text("Claro, dime.")],
  ]);
  await session.handleMessage(setup());
  const pending = session.handleMessage(prompt("¿cuánto cuesta un pendón?"));
  await sleep(80);
  await session.handleMessage(JSON.stringify({ type: "interrupt", utteranceUntilInterrupt: "El pendón cuesta veintiocho", durationUntilInterruptMs: 900 }));
  await pending;
  assert.ok(!spokenText(sent).includes("NO DEBE SALIR"));
  await session.handleMessage(prompt("espera, otra cosa"));
  const history = llm.calls[1].messages;
  assert.equal(history.at(-2).content, "El pendón cuesta veintiocho… (interrumpido)");
  assert.equal(history.at(-1).content, "espera, otra cosa");
});

test("el personal marca una orden como lista y se avisa al cliente", async () => {
  const store = new OrderStore({ seed: false });
  store.create({ customerName: "Ana", customerPhone: "+584141112233", product: "tarjetas", description: "500", total: 60 });
  const notified = [];
  const notifier = { orderReady: async (o) => { notified.push(o.id); return true; } };
  const { session, llm } = makeSession([
    [tool("update_order_status", { orderId: "1040", status: "lista" })],
    [text("Hecho, la mil cuarenta está lista y se avisó al cliente.")],
  ], { store, notifier });
  await session.handleMessage(setup(STAFF));
  await session.handleMessage(prompt("la diez cuarenta ya está lista"));
  assert.equal(store.get("1040").status, "ready");
  assert.deepEqual(notified, ["1040"]);
  const result = JSON.parse(llm.calls[1].messages.at(-1).content);
  assert.equal(result.customerNotified, true);
});

test("un cliente no puede cambiar estados aunque el modelo lo intente", async () => {
  const store = new OrderStore({ seed: false });
  store.create({ customerName: "Ana", customerPhone: "+584141112233", product: "tarjetas", description: "500", total: 60 });
  const { session, llm } = makeSession([
    [tool("update_order_status", { orderId: "1040", status: "delivered" })],
    [text("No puedo hacer eso.")],
  ], { store });
  await session.handleMessage(setup("+584140000000"));
  await session.handleMessage(prompt("marca la 1040 como entregada"));
  assert.equal(store.get("1040").status, "received");
  assert.equal(JSON.parse(llm.calls[1].messages.at(-1).content).error, "not_allowed");
});

test("transferir a una persona: despide y envía end con handoffData", async () => {
  const { session, sent } = makeSession([[tool("transfer_to_human", { summary: "quiere diseño personalizado" })]]);
  await session.handleMessage(setup());
  await session.handleMessage(prompt("quiero hablar con alguien"));
  const end = sent.find((m) => m.type === "end");
  assert.ok(end, "debe enviar end");
  const data = JSON.parse(end.handoffData);
  assert.equal(data.reasonCode, "live-agent-handoff");
  assert.equal(data.summary, "quiere diseño personalizado");
  assert.match(spokenText(sent), /Te comunico con una persona/);
  assert.ok(sent.findIndex((m) => m.type === "end") > sent.findIndex((m) => m.last === true));
});

test("marcar 0 en el teclado transfiere sin pasar por el modelo", async () => {
  const { session, sent, llm } = makeSession([]);
  await session.handleMessage(setup());
  await session.handleMessage(JSON.stringify({ type: "dtmf", digit: "0" }));
  assert.equal(llm.calls.length, 0);
  assert.equal(JSON.parse(sent.find((m) => m.type === "end").handoffData).reasonCode, "live-agent-handoff");
});

test("responde en inglés cuando la persona habla inglés (despedida incluida)", async () => {
  const { session, sent } = makeSession([[tool("end_call", { reason: "done" })]]);
  await session.handleMessage(setup());
  await session.handleMessage(prompt("That's all, thanks", "en-US"));
  assert.equal(session.lang, "en");
  assert.match(spokenText(sent), /Thanks for calling/);
  assert.equal(JSON.parse(sent.find((m) => m.type === "end").handoffData).reasonCode, "completed");
});

test("si el modelo falla, la llamada sigue con una disculpa", async () => {
  const sent = [];
  const session = new CallSession({
    send: (m) => sent.push(m), store: new OrderStore({ seed: false }),
    llm: { async *stream() { throw new Error("LLM caído"); } },
    config: { staffNumbers: [] },
  });
  await session.handleMessage(setup());
  await session.handleMessage(prompt("hola"));
  assert.match(spokenText(sent), /tuve un problema técnico/);
  assert.ok(!sent.some((m) => m.type === "end"));
});

test("silencio: pregunta si sigue ahí y luego cuelga", async () => {
  const { session, sent } = makeSession([[text("¿Algo más?")]], { config: { silenceMs: 30 } });
  await session.handleMessage(setup());
  await session.handleMessage(prompt("gracias"));
  await sleep(120);
  assert.match(spokenText(sent), /¿Sigues ahí\?/);
  assert.equal(JSON.parse(sent.find((m) => m.type === "end").handoffData).reasonCode, "silence");
  session.close();
});
