import { test } from "node:test";
import assert from "node:assert/strict";
import { OrderStore, findProduct, parseStatus, quote } from "../src/orders.js";

test("findProduct reconoce nombres en español e inglés, con o sin tildes", () => {
  assert.equal(findProduct("Pendón"), "banner");
  assert.equal(findProduct("un banner grande"), "banner");
  assert.equal(findProduct("tarjetas de presentación"), "business_cards");
  assert.equal(findProduct("business cards"), "business_cards");
  assert.equal(findProduct("corte láser en MDF"), "laser_cut");
  assert.equal(findProduct("pizza"), null);
});

test("quote redondea a centenas y aplica descuento por volumen y urgencia", () => {
  const cards = quote({ product: "tarjetas", quantity: 250 });
  assert.equal(cards.billedQuantity, 300);
  assert.equal(cards.total, 36);
  const bulk = quote({ product: "volantes", quantity: 1000 });
  assert.equal(bulk.total, 81); // 10 x 9 = 90, -10%
  const rush = quote({ product: "tarjetas", quantity: 100, rush: true });
  assert.equal(rush.total, 15.6);
  assert.equal(rush.leadTimeDays, 1);
});

test("quote por metro cuadrado y por minuto, con mínimos", () => {
  const banner = quote({ product: "pendón", widthCm: 100, heightCm: 200 });
  assert.equal(banner.areaM2, 2);
  assert.equal(banner.total, 28);
  const tiny = quote({ product: "vinil", widthCm: 20, heightCm: 20 });
  assert.equal(tiny.total, 5.5); // mínimo 0.5 m2
  const laser = quote({ product: "corte laser", minutes: 5 });
  assert.equal(laser.total, 9); // mínimo 10 minutos
});

test("quote informa qué dato falta en vez de inventar", () => {
  assert.deepEqual(quote({ product: "pendón" }).error, "missing_size_cm");
  assert.deepEqual(quote({ product: "tarjetas" }).error, "missing_quantity");
  assert.equal(quote({ product: "helado" }).error, "unknown_product");
});

test("parseStatus entiende cómo habla el personal", () => {
  assert.equal(parseStatus("ya está lista"), "ready");
  assert.equal(parseStatus("en producción"), "in_production");
  assert.equal(parseStatus("in_production"), "in_production");
  assert.equal(parseStatus("entregado"), "delivered");
  assert.equal(parseStatus("volando"), null);
});

test("OrderStore crea, busca por teléfono, cambia estado y emite eventos", () => {
  const store = new OrderStore({ seed: false });
  const events = [];
  store.on("change", (e) => events.push(e.type));
  const o = store.create({ customerName: "Ana", customerPhone: "+58 414-111-2233", product: "pendon", description: "100x200", total: 28 });
  assert.equal(o.id, "1040");
  assert.equal(o.product, "banner");
  assert.equal(store.findByPhone("+584141112233").length, 1);
  assert.equal(store.get("orden 1040").id, "1040");
  const r = store.updateStatus("1040", "lista", { by: "staff", note: "falta ojales" });
  assert.equal(r.ok, true);
  assert.equal(r.previous, "received");
  assert.equal(store.get("1040").status, "ready");
  assert.equal(store.get("1040").notes[0].text, "falta ojales");
  assert.equal(store.updateStatus("9999", "ready").error, "order_not_found");
  assert.equal(store.updateStatus("1040", "volando").error, "invalid_status");
  assert.deepEqual(events, ["order_created", "order_updated"]);
});
