// Servidor HTTP + WebSocket: webhook de voz, ConversationRelay, tablero en vivo y API.
import { createServer } from "node:http";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { CallSession } from "./relay.js";
import { connectActionTwiml, validateSignature, voiceTwiml } from "./twilio.js";

const DASHBOARD = fileURLToPath(new URL("../public/index.html", import.meta.url));
const MAX_BODY = 64 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error("body too large")); req.destroy(); return; }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function createApp({ config, llm, store, notifier = null, log = console }) {
  const events = new EventEmitter();
  events.setMaxListeners(100);
  const registry = new Map(); // callSid -> estado (para reconexiones)
  const recentCalls = [];
  const publicUrl = (req) => (config.publicUrl || `http://${req.headers.host}`).replace(/\/+$/, "");
  const wsUrlFor = (req) => publicUrl(req).replace(/^http/, "ws") + "/relay";

  events.on("call", (e) => {
    if (e.type === "call_started") recentCalls.unshift({ callSid: e.callSid, role: e.role, caller: e.caller, startedAt: e.at, transcript: [] });
    const call = recentCalls.find((c) => c.callSid === e.callSid);
    if (call && e.type === "transcript") call.transcript.push({ speaker: e.speaker, text: e.text });
    if (call && e.type === "call_ended") call.endedAt = e.at;
    recentCalls.splice(10);
  });
  store.on("change", (e) => events.emit("order", e));

  function checkTwilio(req, params) {
    if (!config.authToken || config.skipSignature) return true;
    const sig = req.headers["x-twilio-signature"];
    const base = publicUrl(req);
    return validateSignature(config.authToken, sig, [base + req.url], params);
  }

  function send(res, status, body, type = "text/plain; charset=utf-8", extra = {}) {
    res.writeHead(status, { "Content-Type": type, ...extra });
    res.end(body);
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://local");
    try {
      if (req.method === "POST" && url.pathname === "/voice") {
        const params = Object.fromEntries(new URLSearchParams(await readBody(req)));
        if (!checkTwilio(req, params)) return send(res, 403, "invalid signature");
        const twiml = voiceTwiml({
          wsUrl: wsUrlFor(req), actionUrl: publicUrl(req) + "/connect-action",
          welcomeGreeting: config.welcomeGreeting, multilingual: config.multilingual,
          language: config.language, voice: config.voice, hints: config.hints, caller: params.From,
        });
        return send(res, 200, twiml, "text/xml");
      }
      if (req.method === "POST" && url.pathname === "/connect-action") {
        const params = Object.fromEntries(new URLSearchParams(await readBody(req)));
        if (!checkTwilio(req, params)) return send(res, 403, "invalid signature");
        return send(res, 200, connectActionTwiml({ handoffData: params.HandoffData, humanPhone: config.humanPhone, callerId: config.twilioPhone }), "text/xml");
      }
      if (req.method === "GET" && url.pathname === "/health") return send(res, 200, "ok");
      if (req.method === "GET" && url.pathname === "/api/orders") {
        return send(res, 200, JSON.stringify(store.all()), "application/json");
      }
      if (req.method === "GET" && url.pathname === "/api/calls") {
        return send(res, 200, JSON.stringify(recentCalls), "application/json");
      }
      if (req.method === "GET" && url.pathname === "/events") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
        res.write(`event: hello\ndata: ${JSON.stringify({ business: config.businessName, phone: config.twilioPhone ?? null })}\n\n`);
        const onCall = (e) => res.write(`event: call\ndata: ${JSON.stringify(e)}\n\n`);
        const onOrder = (e) => res.write(`event: order\ndata: ${JSON.stringify(e)}\n\n`);
        const ping = setInterval(() => res.write(": ping\n\n"), 20000);
        events.on("call", onCall);
        events.on("order", onOrder);
        req.on("close", () => { clearInterval(ping); events.off("call", onCall); events.off("order", onOrder); });
        return;
      }
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        return send(res, 200, readFileSync(DASHBOARD, "utf8"), "text/html; charset=utf-8");
      }
      return send(res, 404, "not found");
    } catch (err) {
      log.error?.("Error HTTP:", err);
      if (!res.headersSent) send(res, 500, "error");
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url, "http://local");
    if (url.pathname !== "/relay") return socket.destroy();
    if (config.authToken && !config.skipSignature) {
      const sig = req.headers["x-twilio-signature"];
      const ws = wsUrlFor(req) + url.search;
      if (!validateSignature(config.authToken, sig, [ws, ws.replace(/^ws/, "http")])) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        return socket.destroy();
      }
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const session = new CallSession({
        send: (m) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(m)),
        llm, store, events, notifier,
        config: { ...config.session, businessName: config.businessName, staffNumbers: config.staffNumbers, welcomeGreeting: config.welcomeGreeting, registry },
      });
      ws.on("message", (data) => {
        session.handleMessage(data).catch((err) => log.error?.("Error en la sesión:", err));
      });
      ws.on("close", () => session.close());
      ws.on("error", (err) => log.error?.("WebSocket:", err.message));
    });
  });

  return { server, events, registry };
}
