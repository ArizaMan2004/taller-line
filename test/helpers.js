import { setTimeout as sleep } from "node:timers/promises";

/**
 * LLM falso: cada llamada a stream() consume la siguiente "ronda" del guion.
 * Una ronda es una lista de eventos { type:"text", text } | { type:"tool_calls", calls } | { delay: ms }.
 */
export function fakeLLM(rounds) {
  const queue = [...rounds];
  const calls = [];
  return {
    calls,
    async *stream({ messages, tools, signal }) {
      calls.push({ messages: structuredClone(messages), tools: tools?.map((t) => t.function.name) });
      const round = queue.shift() ?? [{ type: "text", text: "..." }];
      for (const ev of round) {
        if (signal?.aborted) return;
        if (ev.delay) { await sleep(ev.delay); continue; }
        yield ev;
      }
    },
  };
}

export const text = (t) => ({ type: "text", text: t });
export const tool = (name, args, id = `call_${name}`) => ({ type: "tool_calls", calls: [{ id, name, arguments: JSON.stringify(args) }] });

export const setup = (from = "+584141112233", extra = {}) => JSON.stringify({
  type: "setup", sessionId: "VX1", accountSid: "AC1", callSid: extra.callSid ?? "CA1", from, to: "+15550001111",
  direction: "inbound", customParameters: {}, ...extra,
});
export const prompt = (voicePrompt, lang = "es-US") => JSON.stringify({ type: "prompt", voicePrompt, lang, last: true });

export function spokenText(sent) {
  return sent.filter((m) => m.type === "text").map((m) => m.token).join("");
}
