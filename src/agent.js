// Personalidad, instrucciones y herramientas del agente según quién llama.
import { CATALOG, STATUSES, quote } from "./orders.js";

const STATUS_WORDS = {
  es: { received: "recibida", in_production: "en producción", ready: "lista para retirar", delivered: "entregada", cancelled: "cancelada" },
  en: { received: "received", in_production: "in production", ready: "ready for pickup", delivered: "delivered", cancelled: "cancelled" },
};

export function describeOrder(o, lang = "es") {
  const l = lang.startsWith("en") ? "en" : "es";
  return {
    id: o.id, customer: o.customerName, product: CATALOG[o.product]?.names[l] ?? o.product,
    description: o.description, total: o.total, rush: o.rush,
    status: o.status, statusSpoken: STATUS_WORDS[l][o.status] ?? o.status,
    notes: o.notes.map((n) => n.text), updatedAt: o.updatedAt,
  };
}

function catalogSummary() {
  return Object.entries(CATALOG).map(([k, p]) => {
    const unit = p.pricing === "per_100" ? "por cada 100 unidades" : p.pricing === "per_m2" ? "por metro cuadrado" : "por minuto de máquina";
    return `- ${k}: ${p.names.es} / ${p.names.en}, ${p.unitPrice} USD ${unit}`;
  }).join("\n");
}

const VOICE_RULES = `
Reglas de voz (importantes, es una llamada telefónica):
- Responde en el idioma en que te habla la persona (español o inglés). Cambia de idioma si ella cambia.
- Frases cortas y naturales, una idea por turno, máximo dos o tres oraciones. Nada de listas, viñetas, emojis ni formato.
- Haz una sola pregunta a la vez.
- Di los montos de forma natural ("veintiocho dólares"), y los números de orden dígito por dígito ("uno, cero, cuatro, dos").
- Antes de usar una herramienta di algo breve como "Déjame revisar" o "One moment".
- Si no entiendes algo, pide que lo repita con amabilidad. Nunca inventes precios, órdenes ni estados: usa las herramientas.
- Si la persona pide hablar con alguien, usa transfer_to_human. Si se despide o ya terminó, despídete y usa end_call.`;

export function buildSystemPrompt({ role, businessName, callerPhone, callerOrders = [], now = new Date() }) {
  const date = now.toISOString().slice(0, 10);
  if (role === "staff") {
    return `Eres "Taller Line", el asistente de voz de ${businessName}. Hoy es ${date}.
Quien llama es parte del PERSONAL DEL TALLER (${callerPhone}). Suele tener las manos ocupadas: sé muy breve y directo.
Puedes: leer la cola de trabajo (list_queue), consultar una orden (get_order_status), cambiar su estado (update_order_status) y dejar notas (add_note).
Estados válidos: ${STATUSES.join(", ")}. Cuando una orden pase a "ready", confirma que se avisará al cliente.
Confirma cada cambio repitiendo número de orden y estado nuevo.
${VOICE_RULES}`;
  }
  const known = callerOrders.length
    ? `Este número tiene estas órdenes: ${callerOrders.map((o) => `#${o.id} (${o.statusSpoken})`).join(", ")}. Si pregunta "mi pedido", usa esas.`
    : "Este número no tiene órdenes registradas.";
  return `Eres "Taller Line", la recepcionista de voz de ${businessName}, una imprenta y taller de corte láser. Hoy es ${date}.
Quien llama es un CLIENTE (${callerPhone}). ${known}
Puedes: cotizar (get_quote), registrar pedidos (create_order), consultar el estado de un pedido (get_order_status) y pasar la llamada a una persona (transfer_to_human).
Catálogo y precios base:
${catalogSummary()}
Para cotizar pide solo lo necesario: cantidad (tarjetas, volantes, etiquetas), medidas en centímetros y copias (pendón, vinil) o minutos estimados (corte láser). El servicio urgente cuesta 30% más y se entrega al día siguiente.
Antes de crear un pedido, resume producto, detalles y total, y pide confirmación explícita. Pide el nombre del cliente si no lo sabes.
El pago y el diseño final se coordinan al retirar o por WhatsApp con el taller; no tomes datos de pago.
${VOICE_RULES}`;
}

const fn = (name, description, properties = {}, required = []) => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required } },
});

const END_CALL = fn("end_call", "Termina la llamada después de despedirte.", { reason: { type: "string" } });

export const CUSTOMER_TOOLS = [
  fn("get_quote", "Calcula el precio de un trabajo.", {
    product: { type: "string", description: `Uno de: ${Object.keys(CATALOG).join(", ")}` },
    quantity: { type: "number", description: "Unidades (tarjetas, volantes, etiquetas)" },
    widthCm: { type: "number" }, heightCm: { type: "number" },
    copies: { type: "number", description: "Copias (pendón, vinil)" },
    minutes: { type: "number", description: "Minutos de máquina (corte láser)" },
    rush: { type: "boolean", description: "Servicio urgente" },
  }, ["product"]),
  fn("create_order", "Registra un pedido confirmado por el cliente.", {
    customerName: { type: "string" }, product: { type: "string" },
    description: { type: "string", description: "Detalles: medidas, cantidad, acabado" },
    quantity: { type: "number" }, total: { type: "number", description: "Total cotizado en USD" },
    rush: { type: "boolean" },
  }, ["customerName", "product", "description", "total"]),
  fn("get_order_status", "Consulta el estado de una orden por número. Sin número, devuelve las del teléfono que llama.", {
    orderId: { type: "string" },
  }),
  fn("transfer_to_human", "Pasa la llamada a una persona del taller.", {
    summary: { type: "string", description: "Resumen breve de lo que necesita el cliente" },
  }, ["summary"]),
  END_CALL,
];

export const STAFF_TOOLS = [
  fn("list_queue", "Lista las órdenes abiertas, primero las urgentes.", {
    status: { type: "string", description: "Filtrar por estado (opcional)" },
  }),
  fn("get_order_status", "Consulta una orden por número.", { orderId: { type: "string" } }, ["orderId"]),
  fn("update_order_status", "Cambia el estado de una orden.", {
    orderId: { type: "string" }, status: { type: "string", description: STATUSES.join(", ") },
    note: { type: "string" },
  }, ["orderId", "status"]),
  fn("add_note", "Agrega una nota a una orden.", { orderId: { type: "string" }, note: { type: "string" } }, ["orderId", "note"]),
  END_CALL,
];

export function toolsFor(role) {
  return role === "staff" ? STAFF_TOOLS : CUSTOMER_TOOLS;
}

/** Ejecuta una herramienta. Devuelve { result, action? } donde action puede ser "end" o "transfer". */
export async function executeTool(name, args, ctx) {
  const { store, callerPhone, lang = "es", notifier } = ctx;
  switch (name) {
    case "get_quote":
      return { result: quote(args) };
    case "create_order": {
      if (ctx.role === "staff") return { result: { ok: false, error: "not_allowed" } };
      const order = store.create({ ...args, customerPhone: callerPhone, by: "phone-agent" });
      return { result: { ok: true, order: describeOrder(order, lang) } };
    }
    case "get_order_status": {
      if (args.orderId) {
        const o = store.get(args.orderId);
        if (!o) return { result: { ok: false, error: "order_not_found" } };
        if (ctx.role !== "staff" && o.customerPhone && callerPhone && o.customerPhone.replace(/\D/g, "") !== callerPhone.replace(/\D/g, "")) {
          return { result: { ok: true, order: { id: o.id, statusSpoken: describeOrder(o, lang).statusSpoken, status: o.status } } };
        }
        return { result: { ok: true, order: describeOrder(o, lang) } };
      }
      const mine = store.findByPhone(callerPhone).map((o) => describeOrder(o, lang));
      return { result: mine.length ? { ok: true, orders: mine } : { ok: false, error: "no_orders_for_this_phone" } };
    }
    case "list_queue": {
      let open = store.listOpen();
      if (args.status) open = open.filter((o) => o.status === args.status);
      open.sort((a, b) => Number(b.rush) - Number(a.rush) || a.createdAt.localeCompare(b.createdAt));
      return { result: { ok: true, count: open.length, orders: open.slice(0, 8).map((o) => describeOrder(o, lang)) } };
    }
    case "update_order_status": {
      if (ctx.role !== "staff") return { result: { ok: false, error: "not_allowed" } };
      const r = store.updateStatus(args.orderId, args.status, { by: `staff ${callerPhone}`, note: args.note });
      if (!r.ok) return { result: r };
      let customerNotified = false;
      if (r.order.status === "ready" && r.previous !== "ready" && notifier) {
        customerNotified = await notifier.orderReady(r.order).catch(() => false);
      }
      return { result: { ok: true, order: describeOrder(r.order, lang), previous: r.previous, customerNotified } };
    }
    case "add_note": {
      if (ctx.role !== "staff") return { result: { ok: false, error: "not_allowed" } };
      const r = store.addNote(args.orderId, args.note, `staff ${callerPhone}`);
      return { result: r.ok ? { ok: true, order: describeOrder(r.order, lang) } : r };
    }
    case "transfer_to_human":
      return { result: { ok: true, transferring: true }, action: "transfer", data: { summary: args.summary ?? "" } };
    case "end_call":
      return { result: { ok: true }, action: "end", data: { reason: args.reason ?? "completed" } };
    default:
      return { result: { ok: false, error: `unknown_tool ${name}` } };
  }
}
