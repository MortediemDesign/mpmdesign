// Spuštění: node --test tests/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const CENIK = require("../assets/js/dtf-cenik.js");
const { calculatePrice, nextTierHint, formatCzk } = require("../assets/js/dtf-calc.js");

const tricko = { source: "ours", id: "tshirt-basic" }; // 119 Kč/ks
const vlastni = { source: "customer" };

test("1 ks A4 na hruď, naše tričko", () => {
  // pásmo 1+: A4 220 + tričko 119 = 339 (nad minimem 300)
  const r = calculatePrice({ qty: 1, positions: [{ id: "hrud", size: "a4" }], textile: tricko }, CENIK);
  assert.equal(r.printPerPiece, 220);
  assert.equal(r.textileTotal, 119);
  assert.equal(r.minOrderTopUp, 0);
  assert.equal(r.total, 339);
  assert.equal(r.perPiece, 339);
});

test("25 ks: logo na hruď + A3 na záda, naše tričko", () => {
  // pásmo 10+: logo 60 + A3 200 = 260/ks; potisk 25 × 260 = 6500; textil 25 × 119 = 2975
  const r = calculatePrice({
    qty: 25,
    positions: [{ id: "hrud", size: "logo" }, { id: "zada", size: "a3" }],
    textile: tricko
  }, CENIK);
  assert.equal(r.tierMinQty, 10);
  assert.equal(r.printPerPiece, 260);
  assert.equal(r.printTotal, 6500);
  assert.equal(r.textileTotal, 2975);
  assert.equal(r.total, 9475);
  assert.equal(r.perPiece, 379);
});

test("vlastní textil zákazníka: potisk bez příplatku, textil 0 Kč", () => {
  // pásmo 10+: A4 130 Kč/ks; 10 × 130 = 1300
  const r = calculatePrice({ qty: 10, positions: [{ id: "hrud", size: "a4" }], textile: vlastni }, CENIK);
  assert.equal(r.printPerPiece, 130);
  assert.equal(r.textileTotal, 0);
  assert.equal(r.total, 1300);
});

test("dorovnání na minimální zakázku 300 Kč", () => {
  // 1 ks logo na vlastní textil: 120; dorovnání 180
  const r = calculatePrice({ qty: 1, positions: [{ id: "hrud", size: "logo" }], textile: vlastni }, CENIK);
  assert.equal(r.subtotal, 120);
  assert.equal(r.minOrderTopUp, 180);
  assert.equal(r.goods, 300);
  assert.equal(r.total, 300);
});

test("express +50 % na potisk a grafiku, ne na textil", () => {
  // pásmo 5+: A5 109 × 5 = 545; úprava grafiky 250; express 0,5 × 795 = 397,5 → 398
  // textil 5 × 119 = 595; celkem 545 + 595 + 250 + 398 = 1788
  const r = calculatePrice({
    qty: 5, positions: [{ id: "hrud", size: "a5" }], textile: tricko, graphics: "edit", express: true
  }, CENIK);
  assert.equal(r.printTotal, 545);
  assert.equal(r.graphics, 250);
  assert.equal(r.express, 398);
  assert.equal(r.textileTotal, 595);
  assert.equal(r.total, 1788);
});

test("doprava se přičítá až po minimální zakázce a nemění cenu za kus", () => {
  const r = calculatePrice({ qty: 1, positions: [{ id: "hrud", size: "logo" }], textile: vlastni, shipping: 85 }, CENIK);
  assert.equal(r.goods, 300);
  assert.equal(r.total, 385);
  assert.equal(r.perPiece, 300);
});

test("nesmyslné vstupy neprojdou", () => {
  const base = { positions: [{ id: "hrud", size: "a4" }], textile: tricko };
  assert.equal(calculatePrice({ ...base, qty: 0 }, CENIK).valid, false);
  assert.equal(calculatePrice({ ...base, qty: -3 }, CENIK).valid, false);
  assert.equal(calculatePrice({ ...base, qty: 2.5 }, CENIK).valid, false);
  assert.equal(calculatePrice({ ...base, qty: NaN }, CENIK).valid, false);
  assert.equal(calculatePrice({ ...base, qty: 1, positions: [] }, CENIK).valid, false);
  assert.equal(calculatePrice({ ...base, qty: 1, positions: [{ id: "rukav_l", size: "a3" }] }, CENIK).valid, false);
  assert.equal(calculatePrice({ ...base, qty: 1, textile: { source: "ours", id: "neni" } }, CENIK).valid, false);
});

test("nápověda k dalšímu pásmu", () => {
  const order = { qty: 3, positions: [{ id: "hrud", size: "a4" }], textile: tricko };
  // 3 ks: 220 + 119 = 339/ks; 5 ks: 169 + 119 = 288/ks → úspora 51 Kč/ks
  assert.deepEqual(nextTierHint(order, CENIK), { qty: 5, savingPerPiece: 51 });
  // 60 ks: 90 + 119 = 209/ks; 100 ks: 75 + 119 = 194/ks → úspora 15 Kč/ks
  assert.deepEqual(nextTierHint({ ...order, qty: 60 }, CENIK), { qty: 100, savingPerPiece: 15 });
  // 400+ je poslední pásmo
  assert.equal(nextTierHint({ ...order, qty: 450 }, CENIK), null);
});

test("ceník: s počtem kusů cena potisku nikdy neroste", () => {
  for (let i = 1; i < CENIK.tiers.length; i++) {
    const prev = CENIK.tiers[i - 1], t = CENIK.tiers[i];
    assert.ok(t.minQty > prev.minQty, "pásma jdou vzestupně");
    Object.keys(CENIK.sizes).forEach((k) => {
      assert.ok(t.prices[k] > 0, `${t.minQty}+ ${k}: cena chybí`);
      assert.ok(t.prices[k] <= prev.prices[k], `${t.minQty}+ ${k}: ${t.prices[k]} > ${prev.prices[k]}`);
    });
  }
});

test("velké série podle průzkumu: 200 tašek A5 z obou stran, 400+ ks", () => {
  const taska = { item: "taska", textile: vlastni, positions: [{ id: "taska_pred", size: "a5" }, { id: "taska_zad", size: "a5" }] };
  // pásmo 200+: A5 30 Kč, 2 strany = 60 Kč/taška; 200 × 60 = 12 000
  const r = calculatePrice({ ...taska, qty: 200 }, CENIK);
  assert.equal(r.tierMinQty, 200);
  assert.equal(r.printPerPiece, 60);
  assert.equal(r.total, 12000);
  // pásmo 400+: A5 29 Kč; logo 20, A4 60, A3 110
  assert.equal(calculatePrice({ ...taska, qty: 400 }, CENIK).printPerPiece, 58);
  const tier = CENIK.tiers[CENIK.tiers.length - 1];
  assert.deepEqual([tier.minQty, tier.prices.logo, tier.prices.a5, tier.prices.a4, tier.prices.a3], [400, 20, 29, 60, 110]);
});

test("formát ceny 1 234 Kč", () => {
  assert.equal(formatCzk(1234), "1 234 Kč");
  assert.equal(formatCzk(99.6), "100 Kč");
});

test("taška zákazníka: přední + zadní strana, bez příplatku za vlastní textil", () => {
  // pásmo 1+: A4 220 + logo 120 = 340 Kč/ks; 2 ks = 680
  const r = calculatePrice({
    item: "taska", qty: 2,
    positions: [{ id: "taska_pred", size: "a4" }, { id: "taska_zad", size: "logo" }],
    textile: vlastni
  }, CENIK);
  assert.equal(r.printPerPiece, 340);
  assert.equal(r.textileTotal, 0);
  assert.equal(r.total, 680);
});

test("příplatek za vlastní textil: teď žádný; když se vrátí, taška zůstane bez něj", () => {
  const { customerSurcharge } = require("../assets/js/dtf-calc.js");
  assert.equal(customerSurcharge("obleceni", CENIK), 0);
  assert.equal(customerSurcharge("taska", CENIK), 0);
  // kdyby se výchozí příplatek vrátil (+20 %), u oblečení platí, u tašky ne
  const s20 = { ...CENIK, customerTextileSurcharge: 0.2 };
  assert.equal(customerSurcharge("obleceni", s20), 0.2);
  assert.equal(customerSurcharge(undefined, s20), 0.2);
  assert.equal(customerSurcharge("taska", s20), 0);
  // pásmo 50+: A5 45 × 1,2 = 54 Kč/ks
  const r = calculatePrice({ qty: 50, positions: [{ id: "hrud", size: "a5" }], textile: vlastni }, s20);
  assert.equal(r.printPerPiece, 54);
});

test("taška: jen místa tašky, tašky od nás zatím nejsou, A3 se ořízne na plochu 35 × 35 cm", () => {
  const { printBoxCm } = require("../assets/js/dtf-calc.js");
  const base = { item: "taska", qty: 1, textile: vlastni };
  assert.equal(calculatePrice({ ...base, positions: [{ id: "rukav_l", size: "logo" }] }, CENIK).valid, false);
  assert.equal(calculatePrice({ ...base, positions: [{ id: "hrud", size: "a4" }] }, CENIK).valid, false);
  const ours = calculatePrice({ ...base, positions: [{ id: "taska_pred", size: "a4" }], textile: tricko }, CENIK);
  assert.equal(ours.valid, false);
  assert.match(ours.error, /jen vaši vlastní/);
  // tričko nesmí dostat místa tašky
  assert.equal(calculatePrice({ qty: 1, positions: [{ id: "taska_pred", size: "a4" }], textile: tricko }, CENIK).valid, false);
  assert.deepEqual(printBoxCm("a3", "taska", CENIK), [30, 35]);
  assert.deepEqual(printBoxCm("a3", "obleceni", CENIK), [30, 42]);
});
