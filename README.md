# Taller Line — one phone number for the whole print shop

**Taller Line** is a real-time Voice AI agent for small print shops and fabrication workshops, built on **Twilio ConversationRelay**. One phone number serves both sides of the business:

- **Customers** call to get an instant price, place an order and check whether it's ready — in Spanish or English, switching mid-call.
- **Shop-floor staff** call the same number with their hands full of ink and vinyl: *"order ten-forty is printed"* — and the job moves on the board, and the customer gets an SMS that it's ready.

A live dashboard shows every call's transcript and the order board updating in real time.

## Why

In many Latin American cities (this was built from real experience running systems for a print shop in Coro, Venezuela), small businesses lose orders because:

- customers can't always use web forms or wait for a WhatsApp reply, but they **can always call**;
- the people who know the status of a job are on the shop floor, **away from a computer**;
- the owner is the bottleneck answering the same three questions all day: *how much, when, is it ready?*

Taller Line turns the phone line into the shop's front desk **and** its job tracker. The voice channel is the most reliable one when internet is flaky — a basic phone call is enough.

## What it does

| Caller | Can do by voice | Tools the AI uses |
|---|---|---|
| Customer | Price quotes (per 100 units, per m², per machine minute, rush +30%), confirm and place an order, ask "is my order ready?", ask for a human (or press **0**) | `get_quote`, `create_order`, `get_order_status`, `transfer_to_human`, `end_call` |
| Staff (recognized by caller ID) | "What's pending?", "order 1042 is ready", "add a note: missing grommets" | `list_queue`, `update_order_status`, `add_note`, `get_order_status`, `end_call` |

Voice experience details:

- **Streaming tokens** from the LLM straight into ConversationRelay for low latency; the agent says a short filler before slow tool calls.
- **Barge-in / interruptions**: when the caller interrupts, generation is aborted and the history keeps *only what was actually spoken* (`utteranceUntilInterrupt`), so the model never thinks it said something the caller didn't hear.
- **Bilingual**: `language="multi"` auto-detects Spanish/English per utterance; the agent answers in the caller's language.
- **Live handoff**: the agent ends the session with `handoffData`, and the `<Connect action>` callback `<Dial>`s a human at the shop.
- **Silence handling**: "Are you still there?", then a polite goodbye.
- **Backchannel filtering** (`ignoreBackchannel`) and DTMF (press 0 for a person).
- **Security**: every webhook and the WebSocket upgrade are verified with `X-Twilio-Signature`; customers can't change job status even if the model tries; customers only get full details of orders placed from their own number.

## Architecture

```mermaid
flowchart LR
  Caller((Caller)) -- PSTN --> TW[Twilio phone number]
  TW -- POST /voice --> S[Taller Line server<br/>Node.js]
  S -- TwiML Connect/ConversationRelay --> TW
  TW <-- "WebSocket /relay<br/>prompt · interrupt · dtmf / text tokens · end" --> S
  S <-- "streaming chat + tool calls" --> LLM[LLM<br/>any OpenAI-compatible API]
  S --> DB[(Order store)]
  S -- SSE --> D[Live dashboard]
  S -- "Messages API: order ready SMS" --> TW
  TW -- "POST /connect-action (handoffData)" --> S
  S -- "TwiML Dial" --> Human((Shop staff))
```

- `src/server.js` — HTTP webhooks, WebSocket upgrade with signature check, SSE dashboard feed.
- `src/relay.js` — one `CallSession` per call: ConversationRelay protocol, turn-taking, interruptions, tool loop, silence, handoff.
- `src/agent.js` — role-specific system prompts and tools.
- `src/orders.js` — catalog, pricing, order store.
- `src/llm.js` — dependency-free streaming client for any OpenAI-compatible API (Groq by default for speed; Gemini, OpenRouter or OpenAI also work).
- `src/twilio.js` — TwiML, signature validation, SMS notifier.

## Run it

Requirements: Node.js 20+, a Twilio account with a phone number, and an API key for an OpenAI-compatible LLM.

```bash
npm install
cp .env.example .env   # fill in the values
node --env-file=.env src/index.js
```

Expose it with a public HTTPS URL (deploy to Render with `render.yaml`, or use a tunnel for local testing), set `PUBLIC_URL`, and in the Twilio Console set your number's **"A call comes in"** webhook to `POST https://YOUR_HOST/voice`.

Open `https://YOUR_HOST/` for the live dashboard.

| Variable | Purpose |
|---|---|
| `PUBLIC_URL` | Public base URL, e.g. `https://taller-line.onrender.com` |
| `TWILIO_AUTH_TOKEN` | Verifies `X-Twilio-Signature` on every request (required in production) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_PHONE_NUMBER` | Caller ID for transfers and "order ready" SMS |
| `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` | Any OpenAI-compatible endpoint (default Groq `llama-3.3-70b-versatile`) |
| `STAFF_NUMBERS` | Comma-separated phone numbers treated as shop staff |
| `HUMAN_PHONE` | Number to `<Dial>` when the caller asks for a person |
| `BUSINESS_NAME`, `WELCOME_GREETING` | Branding |
| `MULTILINGUAL` | `true` (default) for automatic ES/EN; `false` to use a single `LANGUAGE` |
| `SILENCE_MS` | Silence reprompt timeout (default 12000, `0` disables) |
| `DATA_FILE` | Optional JSON file to persist orders |

## Tests

```bash
npm test
```

26 tests cover pricing, the order store, the streaming LLM parser, the ConversationRelay session (token streaming, tool loop, interruptions, role permissions, transfer, DTMF, language, LLM failure, silence) and the HTTP/WebSocket server end to end, including Twilio's official signature example.

## License

MIT — see [LICENSE](LICENSE).
