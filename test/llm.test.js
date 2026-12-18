import { test } from "node:test";
import assert from "node:assert/strict";
import { createLLM } from "../src/llm.js";

function sseResponse(chunks) {
  const enc = new TextEncoder();
  const body = new ReadableStream({
    start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); c.close(); },
  });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

const ev = (delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;

test("createLLM transmite texto y arma tool_calls partidos en varios fragmentos", async () => {
  let sent;
  const fetchImpl = async (url, init) => {
    sent = { url, body: JSON.parse(init.body), auth: init.headers.Authorization };
    const full = ev({ content: "Déjame " }) + ev({ content: "revisar." })
      + ev({ tool_calls: [{ index: 0, id: "c1", function: { name: "get_quote", arguments: '{"prod' } }] })
      + ev({ tool_calls: [{ index: 0, function: { arguments: 'uct":"pendon"}' } }] })
      + "data: [DONE]\n\n";
    // corta el stream en lugares incómodos, a mitad de línea
    return sseResponse([full.slice(0, 37), full.slice(37, 101), full.slice(101)]);
  };
  const llm = createLLM({ baseUrl: "https://example.test/v1/", apiKey: "k", model: "m", fetchImpl });
  const out = [];
  for await (const e of llm.stream({ messages: [{ role: "user", content: "hola" }], tools: [{ type: "function", function: { name: "get_quote" } }] })) out.push(e);
  assert.equal(sent.url, "https://example.test/v1/chat/completions");
  assert.equal(sent.auth, "Bearer k");
  assert.equal(sent.body.stream, true);
  assert.equal(sent.body.tool_choice, "auto");
  assert.equal(out.filter((e) => e.type === "text").map((e) => e.text).join(""), "Déjame revisar.");
  const calls = out.find((e) => e.type === "tool_calls").calls;
  assert.deepEqual(calls, [{ id: "c1", name: "get_quote", arguments: '{"product":"pendon"}' }]);
});

test("createLLM reporta errores HTTP con el cuerpo de la respuesta", async () => {
  const llm = createLLM({ baseUrl: "https://x/v1", model: "m", fetchImpl: async () => new Response("rate limited", { status: 429 }) });
  await assert.rejects(async () => { for await (const _ of llm.stream({ messages: [] })) { /* nada */ } }, /429: rate limited/);
});
