// Spuštění: node --test tests/*.test.js
// Objednávkové API (api/order.mjs) bez sítě: Resend je nahrazený záznamníkem
// e-mailů a volání Cloudflaru a Zásilkovny odpovídá podvržený fetch.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const WEB = "https://www.mpmdesign.cz";
const sent = [];
const remote = []; // volání Cloudflaru / Zásilkovny
let answer = {}; // host -> function(body) => odpověď

async function loadHandler() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mpm-order-"));
  const stub = path.join(dir, "node_modules", "resend");
  fs.mkdirSync(stub, { recursive: true });
  fs.writeFileSync(path.join(stub, "package.json"), JSON.stringify({ name: "resend", type: "module", main: "index.js" }));
  fs.writeFileSync(path.join(stub, "index.js"),
    "export class Resend { constructor() { this.emails = { send: async (m) => { globalThis.__mpmSent.push(m); return { data: { id: 'x' } }; } }; } }\n");
  fs.mkdirSync(path.join(dir, "api"));
  fs.mkdirSync(path.join(dir, "lib"));
  fs.copyFileSync(path.join(__dirname, "..", "api", "order.mjs"), path.join(dir, "api", "order.mjs"));
  fs.copyFileSync(path.join(__dirname, "..", "lib", "zasilka.mjs"), path.join(dir, "lib", "zasilka.mjs"));
  globalThis.__mpmSent = sent;
  return (await import(pathToFileURL(path.join(dir, "api", "order.mjs")).href)).default;
}

globalThis.fetch = async (url, opts = {}) => {
  const host = new URL(url).host;
  const body = opts.body ? JSON.parse(opts.body) : null;
  remote.push({ host, body });
  const fn = answer[host];
  if (!fn) throw new Error("síť není k dispozici: " + host);
  const r = await fn(body);
  return { ok: r.status ? r.status < 400 : true, status: r.status || 200, json: async () => r.json };
};

let ipCounter = 0;
async function call(handler, { method = "POST", origin = WEB, ip, body } = {}) {
  const headers = { "x-real-ip": ip || "10.0.0." + ++ipCounter };
  if (origin) headers.origin = origin;
  const res = {
    statusCode: 200, headers: {}, body: undefined,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(o) { this.body = o; return this; },
    end() { return this; },
  };
  await handler({ method, headers, body }, res);
  return res;
}

let mailCounter = 0;
function dtf(extra = {}) {
  return {
    product: "dtf",
    customer: { name: "Jana Testová", email: `jana${++mailCounter}@example.com`, ...extra },
    summary: [["Co potiskujeme", "Tričko nebo mikina"], ["Počet kusů", "10"]],
    priceLines: [["Celkem", "1 300 Kč"]],
  };
}

const POINT = { id: "12345", name: "Ostrov, Klínovecká 998", place: "Z-BOX Ostrov", street: "Klínovecká 998", city: "Ostrov", zip: "363 01", group: "zbox" };

let handler;
test.before(async () => {
  delete process.env.TURNSTILE_SITE_KEY;
  delete process.env.TURNSTILE_SECRET_KEY;
  delete process.env.PACKETA_API_KEY;
  handler = await loadHandler();
});
test.beforeEach(() => {
  sent.length = 0;
  remote.length = 0;
  answer = {};
  delete process.env.TURNSTILE_SITE_KEY;
  delete process.env.TURNSTILE_SECRET_KEY;
  delete process.env.PACKETA_API_KEY;
});

test("poptávka z webu projde: e-mail majiteli i kopie zákazníkovi, CORS jen pro web", async () => {
  const res = await call(handler, { body: dtf() });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers["access-control-allow-origin"], WEB);
  assert.equal(sent.length, 2);
});

test("objednávka odjinud nebo bez Origin (skript) se odmítne a nic se nepošle", async () => {
  for (const origin of ["https://evil.example", "https://mpmdesign.cz.evil.example", ""]) {
    const res = await call(handler, { origin, body: dtf() });
    assert.equal(res.statusCode, 403, origin || "bez Origin");
    assert.equal(res.headers["access-control-allow-origin"], undefined);
  }
  assert.equal(sent.length, 0);
});

test("povolené jsou i mpmdesign.cz bez www, Vercel a náhledy PR", async () => {
  for (const origin of ["https://mpmdesign.cz", "https://mpmdesign.vercel.app",
    "https://mpmdesign-git-claude-ebook-sales-page-p3okr2-mpmdesign.vercel.app"]) {
    assert.equal((await call(handler, { origin, body: dtf() })).statusCode, 200, origin);
  }
  assert.equal((await call(handler, { method: "OPTIONS" })).statusCode, 204);
  assert.equal((await call(handler, { method: "OPTIONS", origin: "https://evil.example" })).statusCode, 403);
});

test("limit: 6. objednávka z jedné IP do 10 minut dostane 429", async () => {
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await call(handler, { ip: "192.0.2.1", body: dtf() })).statusCode);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);
  assert.match((await call(handler, { ip: "192.0.2.1", body: dtf() })).body.error, /Příliš mnoho objednávek/);
});

test("limit: na jeden e-mail nejvýš 5 objednávek denně, i z různých IP", async () => {
  const body = dtf({ email: "Spam.Obet@example.com" });
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await call(handler, { body })).statusCode);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);
});

test("Turnstile: bez obou klíčů vypnutý, s klíči GET vrátí site key a POST chce platný token", async () => {
  process.env.TURNSTILE_SECRET_KEY = "secret";
  let res = await call(handler, { method: "GET" });
  assert.equal(res.body.turnstileSiteKey, null); // jen tajný klíč nestačí – nic se nevynucuje
  assert.equal((await call(handler, { body: dtf() })).statusCode, 200);

  process.env.TURNSTILE_SITE_KEY = "0x4AAAA-site";
  res = await call(handler, { method: "GET" });
  assert.equal(res.body.turnstileSiteKey, "0x4AAAA-site");

  answer["challenges.cloudflare.com"] = (b) => ({ json: { success: b.response === "dobry-token" } });
  assert.equal((await call(handler, { body: dtf() })).statusCode, 403); // bez tokenu
  assert.equal((await call(handler, { body: { ...dtf(), turnstileToken: "spatny" } })).statusCode, 403);
  const ok = await call(handler, { ip: "198.51.100.7", body: { ...dtf(), turnstileToken: "dobry-token" } });
  assert.equal(ok.statusCode, 200);
  const verify = remote.filter((r) => r.host === "challenges.cloudflare.com").pop();
  assert.equal(verify.body.secret, "secret");
  assert.equal(verify.body.remoteip, "198.51.100.7");
});

test("Turnstile: když Cloudflare neodpovídá, objednávka se neztratí", async () => {
  process.env.TURNSTILE_SITE_KEY = "site";
  process.env.TURNSTILE_SECRET_KEY = "secret";
  answer["challenges.cloudflare.com"] = () => { throw new Error("timeout"); };
  assert.equal((await call(handler, { body: { ...dtf(), turnstileToken: "cokoli" } })).statusCode, 200);
});

test("výdejní místo bez klíče Zásilkovny: v e-mailu majiteli s ID a „neověřeno“, zákazník ho vidí v kopii", async () => {
  const res = await call(handler, { body: dtf({ pickupPoint: POINT }) });
  assert.equal(res.statusCode, 200);
  assert.equal(remote.length, 0);
  const [owner, copy] = sent;
  assert.match(owner.html, /Výdejní místo/);
  assert.match(owner.html, /Z-BOX Ostrov, Klínovecká 998, 363 01 Ostrov \(ID 12345, neověřeno u Zásilkovny\)/);
  assert.match(copy.html, /Výdejní místo Zásilkovny/);
  assert.match(copy.html, /Z-BOX Ostrov, Klínovecká 998, 363 01 Ostrov/);
});

test("výdejní místo s klíčem Zásilkovny: ověří se a do e-mailu jdou jejich údaje", async () => {
  process.env.PACKETA_API_KEY = "abcdef0123456789";
  answer["widget.packeta.com"] = (b) => ({
    json: b.point.id === "12345"
      ? { isValid: true, point: { name: "Z-BOX", address: { street: "Klínovecká 998", city: "Ostrov", zip: "363 01" } } }
      : { isValid: false, errors: [{ code: "PickupPointVacation", description: "Výdejní místo má dovolenou." }] },
  });
  const tampered = { ...POINT, place: "<b>Klikněte sem</b>" };
  const res = await call(handler, { body: dtf({ pickupPoint: tampered }) });
  assert.equal(res.statusCode, 200);
  const req = remote.find((r) => r.host === "widget.packeta.com").body;
  assert.deepEqual(req, { apiKey: "abcdef0123456789", point: { id: "12345" }, options: { country: "cz" } });
  assert.match(sent[0].html, /Z-BOX, Klínovecká 998, 363 01 Ostrov \(ID 12345\)/);
  assert.doesNotMatch(sent[0].html, /Klikněte sem/);

  const closed = await call(handler, { body: dtf({ pickupPoint: { ...POINT, id: "999" } }) });
  assert.equal(closed.statusCode, 400);
  assert.match(closed.body.error, /dovolenou/);
});

test("nesmyslné výdejní místo se odmítne", async () => {
  const res = await call(handler, { body: dtf({ pickupPoint: { id: "abc", name: "x" } }) });
  assert.equal(res.statusCode, 400);
  assert.equal(sent.length, 0);
});

test("klíčenka s výdejním místem: místo adresy je v e-mailu výdejní místo", async () => {
  const res = await call(handler, {
    body: {
      product: "klicenka",
      customer: { name: "Petr", email: "petr@example.com", qty: 1, pickupPoint: POINT },
      design: { text: "AHOJ" },
      pricing: { total: 200, shippingName: "Zásilkovna (výdejní místo)" },
      stlBase64: "c3Rs",
    },
  });
  assert.equal(res.statusCode, 200);
  assert.match(sent[0].html, /Výdejní místo/);
  assert.doesNotMatch(sent[0].html, /osobní převzetí/);
});

test("odpovědi zákazníků jdou na ORDER_TO_EMAIL, i když odesílací adresa schránku nemá", async () => {
  process.env.ORDER_TO_EMAIL = "mpmdesign@outlook.cz";
  process.env.ORDER_FROM_EMAIL = "MPMDESIGN <objednavky@mpmdesign.cz>";
  try {
    // poptávka: majiteli s odpovědí na zákazníka, kopie zákazníkovi s odpovědí na majitele
    await call(handler, { body: dtf({ email: "zakaznik@example.com" }) });
    assert.equal(sent[0].to, "mpmdesign@outlook.cz");
    assert.equal(sent[0].replyTo, "zakaznik@example.com");
    assert.equal(sent[1].to, "zakaznik@example.com");
    assert.equal(sent[1].replyTo, "mpmdesign@outlook.cz");
    // objednávka klíčenky: i potvrzení zákazníkovi má odpověď na majitele
    sent.length = 0;
    await call(handler, {
      body: {
        product: "klicenka",
        customer: { name: "Petr", email: "petr2@example.com", qty: 1 },
        design: { text: "AHOJ" },
        pricing: { total: 200 },
        stlBase64: "c3Rs",
      },
    });
    const confirmation = sent.find((m) => m.to === "petr2@example.com");
    assert.ok(confirmation, "potvrzení zákazníkovi odešlo");
    assert.equal(confirmation.replyTo, "mpmdesign@outlook.cz");
    assert.ok(sent.every((m) => m.from === "MPMDESIGN <objednavky@mpmdesign.cz>"));
  } finally {
    delete process.env.ORDER_TO_EMAIL;
    delete process.env.ORDER_FROM_EMAIL;
  }
});

test("e-mail zákazníkovi: vzhled s logem, shrnutí a cena, vstup od zákazníka je escapovaný", async () => {
  const body = dtf({ note: "<script>alert(1)</script>" });
  const res = await call(handler, { body });
  assert.equal(res.statusCode, 200);
  const copy = sent.find((m) => m.to === body.customer.email);
  assert.match(copy.html, /assets\/images\/email\/logo\.png/);
  assert.match(copy.html, /Děkuji, poptávka dorazila/);
  assert.match(copy.html, /1 300 Kč/);
  assert.ok(!copy.html.includes("<script>"));
  assert.ok(copy.html.includes("&lt;script&gt;"));
  for (const img of ["logo.png", "roh.png"]) {
    assert.ok(fs.existsSync(path.join(__dirname, "..", "assets", "images", "email", img)));
  }
});

const CONFIGURATOR_ORDERS = {
  klicenka: {
    design: { text: "AHOJ", font: "helvetiker", baseColor: "#112233", baseColorName: "Tmavá", textColor: "#ffffff", textColorName: "Bílá", shape: "rounded", width_mm: 70, thickness_mm: 4, hasHole: true, holeDiameter_mm: 6 },
    shows: [/AHOJ/, /background:#112233/, /Tmavá/],
  },
  samolepky: {
    design: { mode: "text", text: "NÁPIS", textColor: "#ff0000", bgColor: "red;background:url(x)", shape: "Obdélník", width_cm: 10.5, height_cm: 5, vyroba: "2× arch A4", pozor: "převést na křivky" },
    shows: [/NÁPIS/, /background:#ff0000/, /10,5 × 5 cm/],
  },
  gravirovani: {
    design: { produkt: "Hodiny", text: "RODINA", rozmer: "průměr 300 mm", vyroba: "plocha 10 cm²", pozor: "převést na křivky" },
    shows: [/Hodiny/, /RODINA/, /průměr 300 mm/],
  },
};

for (const [product, { design, shows }] of Object.entries(CONFIGURATOR_ORDERS)) {
  test(`${product}: zákazník dostane shrnutí ve stejném vzhledu, bez výrobních poznámek`, async () => {
    const email = `${product}@example.com`;
    const res = await call(handler, {
      body: { product, customer: { name: "Petr", email, qty: 2 }, design, pricing: { total: 398, perPiece: 199, shipping: 0, shippingName: "Osobní převzetí" }, fileBase64: "c3Rs", fileName: "a.svg" },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(sent.length, 2);
    const copy = sent.find((m) => m.to === email);
    for (const re of [...shows, /assets\/images\/email\/logo\.png/, /398 Kč/]) assert.match(copy.html, re);
    assert.ok(!copy.html.includes("křivky") && !copy.html.includes("arch A4") && !copy.html.includes("plocha 10"));
    assert.ok(!copy.html.includes("background:red"));
    assert.ok(!copy.attachments);
  });
}

test("SEND_CUSTOMER_CONFIRMATION=false vypne shrnutí zákazníkovi u konfigurátorů", async () => {
  process.env.SEND_CUSTOMER_CONFIRMATION = "false";
  try {
    const res = await call(handler, {
      body: { product: "klicenka", customer: { name: "Petr", email: "vypnuto@example.com" }, design: { text: "A" }, stlBase64: "c3Rs" },
    });
    assert.equal(res.statusCode, 200);
    assert.equal(sent.length, 1);
  } finally {
    delete process.env.SEND_CUSTOMER_CONFIRMATION;
  }
});

test("podvržená barva nebo text jako objekt nevloží do e-mailu zákazníkovi HTML", async () => {
  const evil = { hex: '"><a href="https://evil.example">klikni</a>', name: "x" };
  const designs = [
    ["samolepky", { mode: "text", text: evil, textColor: evil, bgColor: evil, shape: evil }],
    ["klicenka", { text: evil, font: evil, baseColor: evil, baseColorName: evil, textColor: "#ffffff", textColorName: evil }],
    ["gravirovani", { text: evil, material: evil }],
  ];
  for (const [product, design] of designs) {
    sent.length = 0;
    const email = `podvrh-${product}@example.com`;
    const res = await call(handler, { body: { product, customer: { name: "Petr", email, note: evil }, design, fileBase64: "c3Rs" } });
    assert.equal(res.statusCode, 200);
    const copy = sent.find((m) => m.to === email);
    assert.ok(copy, product);
    assert.ok(!copy.html.includes("evil.example"), product);
  }
});

test("e-mail majiteli u poptávky: to hlavní v předmětu a nahoře, soubory a telefon", async () => {
  const body = dtf({ name: "Jana\nTestová", phone: "+420 777 000 000", note: "Spěchá <b>to</b>" });
  body.summary.push(["Požadovaný termín", "15. 01. 2027"], ["Express", "ano (+50 %)"], ["Doprava", "Osobní převzetí"]);
  body.files = [{ name: "logo.png", base64: "QQ==" }];
  body.fileLink = "https://example.com/a?b=\"onmouseover=x";
  const res = await call(handler, { body });
  assert.equal(res.statusCode, 200);
  const [owner] = sent;
  assert.equal(owner.subject, "Nová poptávka: DTF potisk textilu, 10 ks, 1 300 Kč – Jana Testová");
  for (const re of [/15\. 01\. 2027/, /ano \(\+50 %\)/, /href="tel:\+420777000000"/, /href="mailto:jana\d+@example\.com\?/, /logo\.png/, /Tričko nebo mikina/]) {
    assert.match(owner.html, re);
  }
  assert.ok(!owner.html.includes("<b>to</b>"));
  assert.ok(!owner.html.includes('"onmouseover'));
  assert.ok(owner.html.indexOf("15. 01. 2027") < owner.html.indexOf("Zadání"));
  assert.equal(owner.attachments.length, 1);
});

test("e-mail majiteli z konfigurátoru: náhled v e-mailu, výrobní údaje i soubor", async () => {
  const body = {
    product: "klicenka",
    customer: { name: "Petr", email: "petr-nahled@example.com", qty: 3 },
    design: { ...CONFIGURATOR_ORDERS.klicenka.design, produkt: "x\ud83d" },
    pricing: { total: 398 }, stlBase64: "c3Rs", previewImageBase64: "QQ==",
  };
  assert.equal((await call(handler, { body })).statusCode, 200);
  assert.equal(sent[0].subject, "Nová objednávka: Klíčenka „AHOJ“, 3 ks, 398 Kč – Petr");
  assert.match(sent[0].html, /src="cid:nahled"/);
  assert.match(sent[0].html, /Tmavá \(#112233\)/);
  assert.equal(sent[0].attachments[1].content_id, "nahled");
  assert.equal(sent[0].attachments[0].filename, "AHOJ.stl");

  sent.length = 0;
  const nfc = {
    product: "gravirovani",
    customer: { name: "Eva", email: "eva-nfc@example.com" },
    design: { produkt: "Stojánek \ud83d", text: "Kavárna", odkazQR: "https://g.page/x", pozor: "převést na křivky", vyroba: "plocha 10 cm²" },
    fileBase64: "c3Rs", fileName: "a.svg",
  };
  assert.equal((await call(handler, { body: nfc })).statusCode, 200);
  for (const re of [/převést na křivky/, /plocha 10 cm²/, /https:\/\/g\.page\/x/, /a\.svg/]) assert.match(sent[0].html, re);
  assert.ok(!sent[0].html.includes("cid:nahled"));
});
