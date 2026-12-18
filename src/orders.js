// Catálogo, cotizaciones y almacén de órdenes del taller.
import { EventEmitter } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";

export const CATALOG = {
  business_cards: {
    names: { es: "tarjetas de presentación", en: "business cards" },
    aliases: ["tarjetas", "tarjeta", "tarjetas de presentacion", "business card", "cards"],
    pricing: "per_100", unitPrice: 12, minQuantity: 100,
  },
  flyers: {
    names: { es: "volantes", en: "flyers" },
    aliases: ["volante", "flyer", "folletos", "media carta"],
    pricing: "per_100", unitPrice: 9, minQuantity: 100,
  },
  stickers: {
    names: { es: "etiquetas", en: "stickers" },
    aliases: ["etiqueta", "sticker", "calcomanias", "labels", "label"],
    pricing: "per_100", unitPrice: 7, minQuantity: 100,
  },
  banner: {
    names: { es: "pendón", en: "banner" },
    aliases: ["pendon", "pendones", "banners", "lona"],
    pricing: "per_m2", unitPrice: 14, minQuantity: 1,
  },
  vinyl: {
    names: { es: "vinil adhesivo", en: "adhesive vinyl" },
    aliases: ["vinil", "vinilo", "vinyl", "rotulado"],
    pricing: "per_m2", unitPrice: 11, minQuantity: 1,
  },
  laser_cut: {
    names: { es: "corte láser", en: "laser cutting" },
    aliases: ["corte laser", "laser", "grabado laser", "laser engraving", "acrilico", "mdf"],
    pricing: "per_minute", unitPrice: 0.9, minQuantity: 1,
  },
};

export const STATUSES = ["received", "in_production", "ready", "delivered", "cancelled"];

const STATUS_ALIASES = {
  received: ["recibida", "recibido", "nueva", "new"],
  in_production: ["en produccion", "produccion", "imprimiendo", "printing", "in production", "en proceso"],
  ready: ["lista", "listo", "terminada", "terminado", "impresa", "impreso", "done", "finished"],
  delivered: ["entregada", "entregado", "picked up"],
  cancelled: ["cancelada", "cancelado", "canceled"],
};

export function normalize(text) {
  return String(text ?? "")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
}

export function findProduct(name) {
  const n = normalize(name);
  if (!n) return null;
  for (const [key, p] of Object.entries(CATALOG)) {
    const candidates = [key.replace(/_/g, " "), p.names.es, p.names.en, ...p.aliases].map(normalize);
    if (candidates.some((c) => c === n || n.includes(c))) return key;
  }
  return null;
}

export function parseStatus(text) {
  const n = normalize(text).replace(/ /g, "_");
  if (STATUSES.includes(n)) return n;
  const plain = normalize(text);
  for (const [status, words] of Object.entries(STATUS_ALIASES)) {
    if (words.some((w) => plain === w || plain.includes(w))) return status;
  }
  return null;
}

const round2 = (x) => Math.round(x * 100) / 100;

/**
 * Calcula un precio. Devuelve { ok:false, error } si faltan datos.
 * quantity: unidades (per_100); widthCm/heightCm y copies (per_m2); minutes (per_minute).
 */
export function quote({ product, quantity, widthCm, heightCm, copies = 1, minutes, rush = false }) {
  const key = findProduct(product);
  if (!key) return { ok: false, error: "unknown_product", available: Object.keys(CATALOG) };
  const p = CATALOG[key];
  let base, detail;
  if (p.pricing === "per_100") {
    const q = Number(quantity);
    if (!Number.isFinite(q) || q <= 0) return { ok: false, error: "missing_quantity", product: key };
    const billed = Math.max(p.minQuantity, Math.ceil(q / 100) * 100);
    base = (billed / 100) * p.unitPrice;
    detail = { billedQuantity: billed, unitPrice: p.unitPrice, unit: "per 100" };
  } else if (p.pricing === "per_m2") {
    const w = Number(widthCm), h = Number(heightCm), c = Math.max(1, Math.round(Number(copies) || 1));
    if (!(w > 0 && h > 0)) return { ok: false, error: "missing_size_cm", product: key };
    const area = round2((w / 100) * (h / 100) * c);
    base = Math.max(area, 0.5) * p.unitPrice;
    detail = { areaM2: area, copies: c, unitPrice: p.unitPrice, unit: "per m2 (min 0.5 m2)" };
  } else {
    const m = Number(minutes);
    if (!(m > 0)) return { ok: false, error: "missing_minutes", product: key };
    base = Math.max(m, 10) * p.unitPrice;
    detail = { minutes: m, unitPrice: p.unitPrice, unit: "per minute (min 10)" };
  }
  const volumeDiscount = p.pricing === "per_100" && detail.billedQuantity >= 1000 ? 0.1 : 0;
  let total = base * (1 - volumeDiscount);
  if (rush) total *= 1.3;
  return {
    ok: true, product: key, productName: p.names, currency: "USD",
    subtotal: round2(base), volumeDiscount, rush: Boolean(rush), total: round2(total),
    leadTimeDays: rush ? 1 : 3, ...detail,
  };
}

export class OrderStore extends EventEmitter {
  constructor({ file = null, seed = true, now = () => new Date() } = {}) {
    super();
    this.file = file;
    this.now = now;
    this.orders = new Map();
    this.nextId = 1040;
    if (file && this.#load()) return;
    if (seed) this.#seed();
  }

  #load() {
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8"));
      for (const o of data.orders ?? []) this.orders.set(o.id, o);
      this.nextId = data.nextId ?? this.nextId;
      return this.orders.size > 0;
    } catch {
      return false;
    }
  }

  #save() {
    if (!this.file) return;
    try {
      writeFileSync(this.file, JSON.stringify({ nextId: this.nextId, orders: [...this.orders.values()] }, null, 2));
    } catch (err) {
      console.error("No se pudo guardar el archivo de órdenes:", err.message);
    }
  }

  #seed() {
    const demo = [
      { customerName: "Panadería La Espiga", customerPhone: "+584140000001", product: "banner", description: "Pendón 100x200 cm, inauguración", total: 28, status: "in_production" },
      { customerName: "Farmacia Coro", customerPhone: "+584240000002", product: "business_cards", description: "500 tarjetas, full color", total: 60, status: "ready" },
      { customerName: "Liceo Bolívar", customerPhone: "+584120000003", product: "laser_cut", description: "40 medallas en MDF", total: 36, status: "received" },
    ];
    for (const d of demo) {
      const o = this.create({ ...d, by: "seed" });
      if (d.status !== "received") this.updateStatus(o.id, d.status, { by: "seed" });
    }
  }

  create({ customerName, customerPhone, product, description = "", quantity = null, total = null, rush = false, by = "agent" }) {
    const key = findProduct(product) ?? product;
    const id = String(this.nextId++);
    const at = this.now().toISOString();
    const order = {
      id, customerName: customerName || "Cliente", customerPhone: customerPhone || null,
      product: key, description, quantity, total, rush: Boolean(rush),
      status: "received", notes: [], createdAt: at, updatedAt: at,
      history: [{ status: "received", at, by }],
    };
    this.orders.set(id, order);
    this.#save();
    this.emit("change", { type: "order_created", order });
    return order;
  }

  get(id) {
    return this.orders.get(String(id).replace(/\D/g, "")) ?? null;
  }

  findByPhone(phone) {
    if (!phone) return [];
    const digits = String(phone).replace(/\D/g, "");
    return [...this.orders.values()].filter((o) => o.customerPhone && o.customerPhone.replace(/\D/g, "") === digits);
  }

  listOpen() {
    return [...this.orders.values()].filter((o) => !["delivered", "cancelled"].includes(o.status));
  }

  all() {
    return [...this.orders.values()];
  }

  updateStatus(id, status, { by = "agent", note = null } = {}) {
    const order = this.get(id);
    if (!order) return { ok: false, error: "order_not_found" };
    const parsed = parseStatus(status);
    if (!parsed) return { ok: false, error: "invalid_status", allowed: STATUSES };
    const previous = order.status;
    const at = this.now().toISOString();
    order.status = parsed;
    order.updatedAt = at;
    order.history.push({ status: parsed, at, by });
    if (note) order.notes.push({ text: note, at, by });
    this.#save();
    this.emit("change", { type: "order_updated", order, previous });
    return { ok: true, order, previous };
  }

  addNote(id, text, by = "agent") {
    const order = this.get(id);
    if (!order) return { ok: false, error: "order_not_found" };
    const at = this.now().toISOString();
    order.notes.push({ text, at, by });
    order.updatedAt = at;
    this.#save();
    this.emit("change", { type: "order_updated", order, previous: order.status });
    return { ok: true, order };
  }
}
