// Spuštění: node --test tests/*.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULT_RATES, dtfFilm, calcDtf } = require("../assets/js/pricing.js");

const cfg = DEFAULT_RATES.dtf; // role 58 cm, mezera 1 cm, min. 1 m po 0,1 m

test("skládání na roli 58 cm: A4 po dvou vedle sebe, A3 naležato", () => {
  // A4 21 × 30: 2 vedle sebe, řada 31 cm → 20 ks = 10 řad = 310 cm
  assert.equal(dtfFilm([{ wCm: 21, hCm: 30, count: 20 }], cfg).lengthCm, 310);
  // A3 30 × 42: naležato 42 cm široké, 1 v řadě, řada 31 cm (na výšku by byla 43 cm)
  assert.equal(dtfFilm([{ wCm: 30, hCm: 42, count: 1 }], cfg).lengthCm, 31);
  // logo 10 × 10: 5 vedle sebe, řada 11 cm → 50 ks = 10 řad = 110 cm
  assert.equal(dtfFilm([{ wCm: 10, hCm: 10, count: 50 }], cfg).lengthCm, 110);
});

test("účtuje se min. 1 m a dál po 0,1 m nahoru", () => {
  assert.equal(dtfFilm([{ wCm: 21, hCm: 30, count: 1 }], cfg).billedMeters, 1);
  assert.equal(dtfFilm([{ wCm: 21, hCm: 30, count: 20 }], cfg).billedMeters, 3.1);
  assert.equal(dtfFilm([{ wCm: 21, hCm: 30, count: 21 }], cfg).billedMeters, 3.5); // 11 řad × 31 = 341 cm
  assert.equal(dtfFilm([], cfg).billedMeters, 0);
  assert.equal(dtfFilm([{ wCm: 70, hCm: 70, count: 1 }], cfg).tooWide, true);
});

test("náklady: fólie 18 PLN × kurz × DPH, lisování podle sazby práce", () => {
  // 1 m × 18 × 5,56 × 1,23 = 123,1 Kč; 1 potisk × 2 min při 350 Kč/h = 11,67 Kč
  const r = calcDtf({ prints: [{ wCm: 21, hCm: 30, count: 1 }], printCount: 1, count: 1 }, DEFAULT_RATES);
  assert.equal(Math.round(r.filmCost * 10) / 10, 123.1);
  assert.equal(Math.round(r.labor * 100) / 100, 11.67);
  assert.equal(Math.round(r.cost), 135);
  // textil a doprava od dodavatele se přičtou k materiálu
  const r2 = calcDtf({ prints: [{ wCm: 21, hCm: 30, count: 1 }], printCount: 1, count: 1, textileCost: 80, supplierShipping: 150 }, DEFAULT_RATES);
  assert.equal(Math.round(r2.material - r.material), 230);
});
