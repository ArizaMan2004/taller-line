// Cliente mínimo para cualquier API compatible con OpenAI Chat Completions (Groq, Gemini, OpenRouter, OpenAI...).
// Emite eventos: { type: "text", text } y { type: "tool_calls", calls: [{ id, name, arguments }] }.

export async function* parseSSE(body) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).replace(/\r$/, "");
      buffer = buffer.slice(idx + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      if (!data) continue;
      try {
        yield JSON.parse(data);
      } catch {
        // línea incompleta o basura: se ignora
      }
    }
  }
}

export async function* collectStream(events) {
  const pending = new Map(); // index -> { id, name, arguments }
  for await (const evt of events) {
    const choice = evt.choices?.[0];
    if (!choice) continue;
    const delta = choice.delta ?? {};
    if (delta.content) yield { type: "text", text: delta.content };
    for (const tc of delta.tool_calls ?? []) {
      const i = tc.index ?? 0;
      const cur = pending.get(i) ?? { id: "", name: "", arguments: "" };
      if (tc.id) cur.id = tc.id;
      if (tc.function?.name) cur.name += tc.function.name;
      if (tc.function?.arguments) cur.arguments += tc.function.arguments;
      pending.set(i, cur);
    }
  }
  if (pending.size) {
    const calls = [...pending.entries()].sort((a, b) => a[0] - b[0]).map(([i, c]) => ({
      id: c.id || `call_${i}`, name: c.name, arguments: c.arguments || "{}",
    }));
    yield { type: "tool_calls", calls };
  }
}

export function createLLM({ baseUrl, apiKey, model, temperature = 0.4, maxTokens = 300, fetchImpl = fetch }) {
  if (!baseUrl || !model) throw new Error("LLM_BASE_URL y LLM_MODEL son obligatorios");
  const url = baseUrl.replace(/\/+$/, "") + "/chat/completions";
  return {
    model,
    async *stream({ messages, tools, signal }) {
      const res = await fetchImpl(url, {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json", ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify({
          model, messages, stream: true, temperature, max_tokens: maxTokens,
          ...(tools?.length ? { tools, tool_choice: "auto" } : {}),
        }),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`LLM HTTP ${res.status}: ${text.slice(0, 300)}`);
      }
      yield* collectStream(parseSSE(res.body));
    },
  };
}
