// Spuštění: node --test tests/*.test.js
// Tlačítko „Vytvořit zásilku“: odkaz v e-mailu majiteli (api/order.mjs) a formulář,
// založení zásilky a štítek (api/zasilka.mjs). Zásilkovna i Resend jsou podvržené.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const sent = [];
const xmlCalls = [];
let xmlAnswer = () => "";

async function load() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mpm-zasilka-"));
  const stub = path.join(dir, "node_modules", "resend");
  fs.mkdirSync(stub, { recursive: true });
  fs.writeFileSync(path.join(stub, "package.json"), JSON.stringify({ name: "resend", type: "module", main: "index.js" }));
  fs.writeFileSync(path.join(stub, "index.js"),
    "export class Resend { constructor() { this.emails = { send: async (m) => { globalThis.__mpmSent.push(m); return { data: { id: 'x' } }; } }; } }\n");
  for (const [d, f] of [["api", "order.mjs"], ["api", "zasilka.mjs"], ["lib", "zasilka.mjs"]]) {
    fs.mkdirSync(path.join(dir, d), { recursive: true });
    fs.copyFileSync(path.join(__dirname, "..", d, f), path.join(dir, d, f));
  }
  globalThis.__mpmSent = sent;
  const imp = (p) => import(pathToFileURL(path.join(dir, p)).href);
  return { order: (await imp("api/order.mjs")).default, zasilka: (await imp("api/zasilka.mjs")).default };
}

globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url);
  if (u.host === "www.zasilkovna.cz" && u.pathname === "/api/rest") {
    xmlCalls.push(String(opts.body));
    const text = xmlAnswer(String(opts.body));
    return { ok: true, status: 200, text: async () => text };
  }
  throw new Error("síť není k dispozici: " + u.host);
};

function resMock() {
  return {
    statusCode: 200, headers: {}, body: undefined,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(o) { this.body = o; return this; },
    end(b) { this.body = b; return this; },
  };
}

let ip = 0;
async function postOrder(order, body) {
  const res = resMock();
  await order({ method: "POST", headers: { origin: "https://www.mpmdesign.cz", "x-real-ip": "10.1.0." + ++ip }, body }, res);
  return res;
}

async function zas(zasilka, method, data) {
  const res = resMock();
  await zasilka(method === "GET" ? { method, headers: {}, query: data } : { method, headers: {}, body: data }, res);
  return res;
}

const POINT = { id: "12345", name: "Ostrov, Klínovecká 998", place: "Z-BOX Ostrov", street: "Klínovecká 998", city: "Ostrov", zip: "363 01" };
let mails = 0;
const dtf = () => ({
  product: "dtf",
  customer: { name: "Jana Testová", email: `jana${++mails}@example.com`, phone: "720 000 111", pickupPoint: POINT },
  summary: [["Co potiskujeme", "Tričko"], ["Počet kusů", "10"]],
  priceLines: [["Potisk", "1 300 Kč"], ["Doprava", "85 Kč"], ["Celkem", "1 385 Kč"]],
});

const OK_PACKET = "<response><status>ok</status><result><id>1234567890</id><barcode>Z1234567890</barcode><barcodeText>Z 123 4567 890</barcodeText></result></response>";
const OK_LABEL = `<response><status>ok</status><result>${Buffer.from("%PDF-1.4 stitek").toString("base64")}</result></response>`;

let h;
test.before(async () => { h = await load(); });
test.beforeEach(() => {
  sent.length = 0;
  xmlCalls.length = 0;
  xmlAnswer = (b) => (b.startsWith("<createPacket>") ? OK_PACKET : OK_LABEL);
  delete process.env.PACKETA_API_KEY;
  delete process.env.PACKETA_SENDER;
  process.env.PACKETA_API_PASSWORD = "tajne-heslo-123";
});

async function linkFromOrder() {
  const r = await postOrder(h.order, dtf());
  assert.equal(r.statusCode, 200);
  const owner = sent[0].html;
  const m = owner.match(/https:\/\/mpmdesign\.vercel\.app\/api\/zasilka\?t=([\w-]+)/);
  assert.ok(m, "v e-mailu majiteli je odkaz na vytvoření zásilky");
  return m[1];
}

test("bez API hesla v e-mailu tlačítko není a /api/zasilka řekne, že chybí nastavení", async () => {
  delete process.env.PACKETA_API_PASSWORD;
  await postOrder(h.order, dtf());
  assert.doesNotMatch(sent[0].html, /api\/zasilka/);
  const r = await zas(h.zasilka, "GET", { t: "x".repeat(60) });
  assert.equal(r.statusCode, 503);
  assert.match(r.body, /PACKETA_API_PASSWORD/);
});

test("s heslem: tlačítko jen majiteli, zákazník odkaz nedostane; bez výdejního místa tlačítko není", async () => {
  await linkFromOrder();
  assert.match(sent[0].html, /Vytvořit zásilku a štítek/);
  assert.doesNotMatch(sent[1].html, /api\/zasilka/);
  sent.length = 0;
  const noPoint = dtf();
  delete noPoint.customer.pickupPoint;
  await postOrder(h.order, noPoint);
  assert.doesNotMatch(sent[0].html, /api\/zasilka/);
});

test("formulář: předvyplněný zákazník, výdejní místo, telefon s předvolbou a hodnota bez dopravy", async () => {
  const t = await linkFromOrder();
  const r = await zas(h.zasilka, "GET", { t });
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers["x-robots-tag"], "noindex, nofollow");
  assert.match(r.body, /Z-BOX Ostrov, Klínovecká 998, 363 01 Ostrov/);
  assert.match(r.body, /name="name"[^>]*value="Jana"/);
  assert.match(r.body, /name="surname"[^>]*value="Testová"/);
  assert.match(r.body, /value="\+420720000111"/);
  assert.match(r.body, /name="value"[^>]*value="1300"/);
  // osobní údaje v odkazu nejsou čitelně
  assert.doesNotMatch(Buffer.from(t, "base64url").toString("latin1"), /Jana|example\.com/);
});

test("podvržený nebo upravený odkaz se odmítne a do Zásilkovny nic nejde", async () => {
  const t = await linkFromOrder();
  const bad = t.slice(0, -4) + (t.endsWith("AAAA") ? "BBBB" : "AAAA");
  for (const tok of [bad, "neplatny-odkaz-".repeat(4), ""]) {
    const g = await zas(h.zasilka, "GET", { t: tok });
    assert.equal(g.statusCode, 400);
    const p = await zas(h.zasilka, "POST", { t: tok, name: "A", surname: "B", email: "a@b.cz", weight: "1", value: "100" });
    assert.equal(p.statusCode, 400);
  }
  assert.equal(xmlCalls.length, 0);
});

test("založení zásilky: správné XML, štítek v PDF, druhé odeslání zásilku nezaloží znovu", async () => {
  const t = await linkFromOrder();
  const form = { t, name: "Jana", surname: "Testová", email: "jana@example.com", phone: "+420720000111", weight: "0,35", value: "1300", format: "A6 on A4", offset: "2" };
  const r = await zas(h.zasilka, "POST", form);
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers["content-type"], "application/pdf");
  assert.match(r.headers["content-disposition"], /stitek-Z1234567890\.pdf/);
  assert.equal(Buffer.from(r.body).toString(), "%PDF-1.4 stitek");

  const create = xmlCalls[0];
  assert.match(create, /^<createPacket><apiPassword>tajne-heslo-123<\/apiPassword><packetAttributes>/);
  assert.match(create, /<number>MPM\d{6}[A-Z2-9]{4}<\/number>/);
  assert.match(create, /<addressId>12345<\/addressId>/);
  assert.match(create, /<weight>0\.35<\/weight>/);
  assert.match(create, /<value>1300<\/value>/);
  assert.match(create, /<surname>Testová<\/surname>/);
  assert.doesNotMatch(create, /<eshop>|<carrierPickupPoint>|<cod>/);
  assert.equal(xmlCalls[1], "<packetLabelPdf><apiPassword>tajne-heslo-123</apiPassword><packetId>1234567890</packetId><format>A6 on A4</format><offset>2</offset></packetLabelPdf>");

  const again = await zas(h.zasilka, "POST", form);
  assert.equal(again.headers["content-type"], "application/pdf");
  assert.equal(xmlCalls.filter((x) => x.startsWith("<createPacket>")).length, 1);
});

test("označení odesílatele se pošle, jen když je nastavené; A6 na A6 má pozici 0", async () => {
  process.env.PACKETA_SENDER = "mpmdesign";
  const t = await linkFromOrder();
  await zas(h.zasilka, "POST", { t, name: "Jana", surname: "Testová", phone: "720000111", weight: "1", value: "500", format: "A6 on A6", offset: "3" });
  assert.match(xmlCalls[0], /<eshop>mpmdesign<\/eshop>/);
  assert.match(xmlCalls[0], /<phone>\+420720000111<\/phone>/);
  assert.match(xmlCalls[1], /<format>A6 on A6<\/format><offset>0<\/offset>/);
});

test("odpověď bez obalu <response> (kořen PacketIdDetail) se také přečte", async () => {
  xmlAnswer = (b) => (b.startsWith("<createPacket>")
    ? "<PacketIdDetail><id>9876543210</id><barcode>Z9876543210</barcode><barcodeText>Z 987 6543 210</barcodeText></PacketIdDetail>"
    : OK_LABEL);
  const t = await linkFromOrder();
  const r = await zas(h.zasilka, "POST", { t, name: "Jana", surname: "Testová", email: "a@b.cz", weight: "1", value: "500" });
  assert.equal(r.headers["content-type"], "application/pdf");
  assert.match(xmlCalls[1], /<packetId>9876543210<\/packetId>/);
});

test("chyba ze Zásilkovny se ukáže ve formuláři i s polem, zadané hodnoty zůstanou", async () => {
  xmlAnswer = () => "<response><status>fault</status><fault>PacketAttributesFault</fault><string>Invalid input</string><detail><attributes><fault><name>addressId</name><fault>Unknown branch</fault></fault></attributes></detail></response>";
  const t = await linkFromOrder();
  const r = await zas(h.zasilka, "POST", { t, name: "Jana", surname: "Testová", email: "a@b.cz", weight: "2.5", value: "500" });
  assert.equal(r.statusCode, 400);
  assert.match(r.body, /Zásilkovna zásilku nepřijala: Invalid input · addressId: Unknown branch/);
  assert.match(r.body, /name="weight"[^>]*value="2.5"/);
});

test("štítek se nestáhne: stránka s číslem zásilky a výzvou nezakládat znovu", async () => {
  xmlAnswer = (b) => (b.startsWith("<createPacket>") ? OK_PACKET : "<response><status>fault</status><fault>UnknownLabelFormatFault</fault></response>");
  const t = await linkFromOrder();
  const r = await zas(h.zasilka, "POST", { t, name: "Jana", surname: "Testová", email: "a@b.cz", weight: "1", value: "500" });
  assert.equal(r.statusCode, 200);
  assert.match(r.body, /Z 123 4567 890/);
  assert.match(r.body, /Zásilku znovu nezakládejte/);
});

test("kontrola formuláře: jméno, kontakt, hmotnost – bez volání Zásilkovny", async () => {
  const t = await linkFromOrder();
  const base = { t, name: "Jana", surname: "Testová", email: "a@b.cz", weight: "1", value: "500" };
  for (const [patch, msg] of [
    [{ name: "Jana<script>" }, /nejvýš 32 znaků/],
    [{ email: "", phone: "" }, /e-mail nebo telefon/],
    [{ weight: "0" }, /hmotnost/],
    [{ weight: "abc" }, /hmotnost/],
    [{ value: "0" }, /hodnotu zásilky/],
  ]) {
    const r = await zas(h.zasilka, "POST", { ...base, ...patch });
    assert.equal(r.statusCode, 400);
    assert.match(r.body, msg);
    assert.doesNotMatch(r.body, /Jana<script>/);
  }
  assert.equal(xmlCalls.length, 0);
});

test("výdejní místo jiného dopravce: addressId je dopravce a carrierPickupPoint jeho místo", async () => {
  const o = dtf();
  o.customer.pickupPoint = { carrierId: "18936", carrierPickupPointId: "DE-ABC-1", name: "Packstation 12", city: "Berlin", zip: "10115" };
  await postOrder(h.order, o);
  const t = sent[0].html.match(/api\/zasilka\?t=([\w-]+)/)[1];
  await zas(h.zasilka, "POST", { t, name: "Jana", surname: "Testová", email: "a@b.cz", weight: "1", value: "500" });
  assert.match(xmlCalls[0], /<addressId>18936<\/addressId><carrierPickupPoint>DE-ABC-1<\/carrierPickupPoint>/);
});
