// Una sesión por llamada: traduce los mensajes de Twilio ConversationRelay a turnos del LLM y viceversa.
import { buildSystemPrompt, describeOrder, executeTool, toolsFor } from "./agent.js";

const LINES = {
  es: {
    transfer: "Te comunico con una persona del taller, un momento por favor.",
    goodbye: "Gracias por llamar. ¡Hasta luego!",
    stillThere: "¿Sigues ahí?",
    silenceBye: "Parece que no te escucho. Puedes volver a llamar cuando quieras. ¡Hasta luego!",
    error: "Disculpa, tuve un problema técnico. ¿Me lo repites, por favor?",
  },
  en: {
    transfer: "Let me connect you with someone from the shop, one moment please.",
    goodbye: "Thanks for calling. Goodbye!",
    stillThere: "Are you still there?",
    silenceBye: "I can't hear you, so I'll hang up now. Feel free to call back anytime. Goodbye!",
    error: "Sorry, I had a technical problem. Could you say that again?",
  },
};

export const digitsOnly = (p) => String(p ?? "").replace(/\D/g, "");

export class CallSession {
  /**
   * @param {object} o
   * @param {(msg: object) => void} o.send   envía un mensaje JSON a Twilio
   * @param {{ stream: Function }} o.llm
   * @param {import("./orders.js").OrderStore} o.store
   * @param {object} o.config
   * @param {import("node:events").EventEmitter} [o.events]  eventos para el tablero
   * @param {object} [o.notifier]
   */
  constructor({ send, llm, store, config, events = null, notifier = null }) {
    this.send = send;
    this.llm = llm;
    this.store = store;
    this.config = {
      businessName: "Taller Demo", staffNumbers: [], sendLangTags: false,
      languages: { es: "es-US", en: "en-US" }, defaultLang: "es", silenceMs: 0,
      maxToolRounds: 4, endDelayPerChar: 55, maxEndDelayMs: 7000, registry: null,
      ...config,
    };
    this.events = events;
    this.notifier = notifier;
    this.messages = [];
    this.role = "customer";
    this.callerPhone = null;
    this.callSid = null;
    this.lang = this.config.defaultLang;
    this.current = null; // turno en curso
    this.lastAssistant = null;
    this.ended = false;
    this.silenceTimer = null;
    this.silenceStrikes = 0;
    this.endTimer = null;
  }

  emit(type, data = {}) {
    this.events?.emit("call", { type, callSid: this.callSid, role: this.role, caller: this.callerPhone, at: new Date().toISOString(), ...data });
  }

  async handleMessage(raw) {
    let msg;
    try {
      msg = typeof raw === "string" ? JSON.parse(raw) : JSON.parse(raw.toString());
    } catch {
      return;
    }
    switch (msg.type) {
      case "setup":
        return this.#onSetup(msg);
      case "prompt":
        if (msg.last === false) return; // ignoramos transcripciones parciales
        this.#clearSilence();
        this.silenceStrikes = 0;
        if (msg.lang) this.lang = String(msg.lang).toLowerCase().startsWith("en") ? "en" : "es";
        this.messages.push({ role: "user", content: msg.voicePrompt ?? "" });
        this.emit("transcript", { speaker: "caller", text: msg.voicePrompt ?? "", lang: this.lang });
        return this.#respond();
      case "interrupt":
        return this.#onInterrupt(msg);
      case "dtmf":
        this.#clearSilence();
        if (msg.digit === "0") {
          this.messages.push({ role: "user", content: "(La persona marcó 0: quiere hablar con alguien del taller.)" });
          return this.#doAction({ action: "transfer", data: { summary: "Marcó 0 en el teclado" } }, "");
        }
        this.messages.push({ role: "user", content: `(La persona marcó la tecla ${msg.digit}.)` });
        return this.#respond();
      case "error":
        this.emit("error", { description: msg.description });
        return;
      default:
        return;
    }
  }

  #onSetup(msg) {
    this.callSid = msg.callSid;
    this.callerPhone = msg.from || msg.customParameters?.caller || null;
    const staff = new Set(this.config.staffNumbers.map(digitsOnly));
    this.role = staff.has(digitsOnly(this.callerPhone)) ? "staff" : "customer";
    const saved = msg.connectionType === "reconnect" ? this.config.registry?.get(this.callSid) : null;
    if (saved) {
      this.messages = saved.messages;
      this.lang = saved.lang;
      this.emit("call_reconnected");
      return;
    }
    const callerOrders = this.role === "customer" ? this.store.findByPhone(this.callerPhone).map((o) => describeOrder(o, this.lang)) : [];
    this.messages = [{
      role: "system",
      content: buildSystemPrompt({ role: this.role, businessName: this.config.businessName, callerPhone: this.callerPhone ?? "desconocido", callerOrders }),
    }];
    if (this.config.welcomeGreeting) this.messages.push({ role: "assistant", content: this.config.welcomeGreeting });
    this.config.registry?.set(this.callSid, { messages: this.messages, lang: this.lang });
    this.emit("call_started");
  }

  #onInterrupt(msg) {
    const spoken = msg.utteranceUntilInterrupt ?? "";
    if (this.current) {
      const turn = this.current;
      turn.controller.abort();
      this.current = null;
      const content = (spoken || turn.text).trim();
      if (content) this.messages.push({ role: "assistant", content: `${content}… (interrumpido)` });
    } else if (this.lastAssistant && spoken) {
      this.lastAssistant.content = `${spoken}… (interrumpido)`;
    }
    this.emit("interrupted", { spoken });
  }

  #languageTag() {
    return this.config.sendLangTags ? this.config.languages[this.lang] : undefined;
  }

  #sendToken(turn, token) {
    if (!token) return;
    if (turn.held !== null) {
      this.send({ type: "text", token: turn.held, last: false, ...(turn.sentAny ? {} : this.#langField()) });
      turn.sentAny = true;
    }
    turn.held = token;
    turn.text += token;
    this.emit("agent_delta", { text: token });
  }

  #langField() {
    const tag = this.#languageTag();
    return tag ? { lang: tag } : {};
  }

  #finishTurn(turn) {
    if (turn.held !== null) {
      this.send({ type: "text", token: turn.held, last: true, ...(turn.sentAny ? {} : this.#langField()) });
      turn.held = null;
      turn.sentAny = true;
    }
    if (turn.text.trim()) this.emit("transcript", { speaker: "agent", text: turn.text.trim(), lang: this.lang });
  }

  #say(text) {
    const turn = { controller: new AbortController(), text: "", held: null, sentAny: false };
    this.#sendToken(turn, text);
    this.#finishTurn(turn);
    this.lastAssistant = { role: "assistant", content: text };
    this.messages.push(this.lastAssistant);
    return text.length;
  }

  async #respond() {
    if (this.ended) return;
    if (this.current) this.current.controller.abort();
    const turn = { controller: new AbortController(), text: "", held: null, sentAny: false };
    this.current = turn;
    const { signal } = turn.controller;
    const ctx = { store: this.store, callerPhone: this.callerPhone, role: this.role, lang: this.lang, notifier: this.notifier };
    try {
      for (let round = 0; round < this.config.maxToolRounds; round++) {
        const roundStart = turn.text.length;
        let calls = null;
        for await (const ev of this.llm.stream({ messages: this.messages, tools: toolsFor(this.role), signal })) {
          if (signal.aborted) return;
          if (ev.type === "text") this.#sendToken(turn, ev.text);
          else if (ev.type === "tool_calls") calls = ev.calls;
        }
        if (signal.aborted) return;
        const roundText = turn.text.slice(roundStart);
        if (!calls?.length) {
          this.lastAssistant = { role: "assistant", content: roundText };
          this.messages.push(this.lastAssistant);
          break;
        }
        this.messages.push({
          role: "assistant", content: roundText || null,
          tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })),
        });
        let action = null;
        for (const c of calls) {
          let args = {};
          try { args = JSON.parse(c.arguments || "{}"); } catch { /* argumentos inválidos */ }
          const out = await executeTool(c.name, args, ctx);
          this.emit("tool", { name: c.name, args, result: out.result });
          this.messages.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(out.result) });
          if (out.action) action = out;
        }
        if (signal.aborted) return;
        if (action) {
          this.current = null;
          return this.#doAction(action, turn.text, turn);
        }
      }
      if (this.current === turn) this.current = null;
      this.#finishTurn(turn);
      this.#armSilence();
    } catch (err) {
      if (signal.aborted || err?.name === "AbortError") return;
      this.emit("error", { description: String(err?.message ?? err) });
      if (this.current === turn) this.current = null;
      this.#finishTurn(turn);
      this.#say(LINES[this.lang].error);
      this.#armSilence();
    }
  }

  #doAction(action, alreadySaid = "", turn = null) {
    const lines = LINES[this.lang];
    let chars = alreadySaid.length;
    if (turn) this.#finishTurn(turn);
    if (action.action === "transfer") {
      if (!alreadySaid.trim()) chars += this.#say(lines.transfer);
      this.#end({ reasonCode: "live-agent-handoff", summary: action.data?.summary ?? "", lang: this.lang, caller: this.callerPhone }, chars);
    } else {
      if (!alreadySaid.trim()) chars += this.#say(lines.goodbye);
      this.#end({ reasonCode: "completed", reason: action.data?.reason ?? "completed" }, chars);
    }
  }

  #end(handoff, spokenChars) {
    if (this.ended) return;
    this.ended = true;
    this.#clearSilence();
    const delay = Math.min(this.config.maxEndDelayMs, spokenChars * this.config.endDelayPerChar);
    const fire = () => this.send({ type: "end", handoffData: JSON.stringify(handoff) });
    this.emit("call_ending", { handoff });
    if (delay > 0) this.endTimer = setTimeout(fire, delay);
    else fire();
  }

  #armSilence() {
    this.#clearSilence();
    if (!this.config.silenceMs || this.ended) return;
    this.silenceTimer = setTimeout(() => {
      this.silenceStrikes += 1;
      if (this.silenceStrikes >= 2) {
        const n = this.#say(LINES[this.lang].silenceBye);
        this.#end({ reasonCode: "silence" }, n);
      } else {
        this.#say(LINES[this.lang].stillThere);
        this.#armSilence();
      }
    }, this.config.silenceMs);
  }

  #clearSilence() {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
  }

  close() {
    this.current?.controller.abort();
    this.current = null;
    this.#clearSilence();
    if (this.endTimer) clearTimeout(this.endTimer);
    this.emit("call_ended");
  }
}
