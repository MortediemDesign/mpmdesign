// Vercel serverless funkce: /api/order
// Prijme objednavku z konfiguratoru (klicenky, samolepky, gravirovani) a posle
// e-mail s vyrobnim souborem v priloze. Poptavky z DTF, polepu a CNC maji
// vlastni vetev (handleInquiry): prehledne shrnuti, vic priloh nebo odkaz
// a kopie zakaznikovi.
//
// Nastaveni (Vercel -> Project -> Settings -> Environment Variables):
//   RESEND_API_KEY   = API klic z resend.com
//   ORDER_TO_EMAIL   = kam maji objednavky chodit (napr. mpmdesign@outlook.cz)
//   ORDER_FROM_EMAIL = odesilatel na domene overene v Resend, napr.
//                      "MPMDESIGN <objednavky@mpmdesign.cz>". Schranka s touto adresou
//                      NEMUSI existovat: odpovedi zakazniku jdou pres Reply-To na
//                      ORDER_TO_EMAIL. Z onboarding@resend.dev (testovaci) Resend pusti
//                      e-mail jen na adresu uctu v Resendu, zakaznikum nic nedojde.
//   SEND_CUSTOMER_CONFIRMATION = "false" vypne shrnuti zakaznikovi u klicenek,
//                       samolepek a gravirovani (jinak se posila vzdy)
//   TURNSTILE_SITE_KEY + TURNSTILE_SECRET_KEY = Cloudflare Turnstile (volitelne).
//                      Overeni proti robotum se zapne, az kdyz jsou zadane OBA klice;
//                      web si site key nacte sam (GET /api/order).
//   PACKETA_API_KEY  = API klic Zasilkovny (volitelne) - server jim overi vybrane
//                      vydejni misto. Stejny klic jako packetaApiKey v assets/js/config.js.
//   PACKETA_API_PASSWORD = API heslo Zasilkovny (volitelne, tajne). Kdyz je zadane,
//                      e-mail majiteli u objednavky na vydejni misto ma tlacitko
//                      "Vytvorit zasilku" (api/zasilka.mjs zalozi zasilku a vrati stitek).
//
// Ochrana proti spamu bez dalsiho nastaveni: objednavky jen ze stranek webu
// (hlavicka Origin) a limity na IP adresu a e-mail zakaznika.

import { Resend } from "resend";
import { API_BASE, amount, orderNumber, sealPacket } from "../lib/zasilka.mjs";

const resend = new Resend(process.env.RESEND_API_KEY);

const esc = (v) =>
  String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const czk = (v) => (typeof v === "number" ? Math.round(v) + " Kč" : "neuvedeno");

const INQUIRY_PRODUCTS = {
  dtf: {
    label: "DTF potisk textilu",
    promise: "Objednávku zkontroluji a potvrdím vám e-mailem, teprve tím vzniká smlouva.",
  },
  polepy: {
    label: "Polepy a reklamní grafika",
    promise: "Cena je orientační. Závaznou nabídku pošlu po prohlídce nebo z fotek.",
  },
  cnc: {
    label: "CNC frézování",
    promise: "Cenovou nabídku pošlu do 24 hodin v pracovní dny.",
  },
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_FILES = 10;

const str = (v, max) => String(v ?? "").trim().slice(0, max);

/* ---------- ochrana proti spamu ---------- */

// Objednavky smi posilat jen stranky webu. Prohlizec u fetch z jine domeny
// hlavicku Origin posle vzdycky, takze bez ni jde o skript, ne o zakaznika.
const ORIGINS = new Set(["https://www.mpmdesign.cz", "https://mpmdesign.cz", "https://mpmdesign.vercel.app"]);
const PREVIEW_ORIGIN = /^https:\/\/mpmdesign-[a-z0-9-]+-mpmdesign\.vercel\.app$/; // nahledy z PR na Vercelu

const allowedOrigin = (origin) => ORIGINS.has(origin) || PREVIEW_ORIGIN.test(origin);

// Limity drzi jedna bezici instance funkce (pamet, ne databaze) - proti
// zahlceni a vycerpani denniho limitu Resendu to staci, presne pocitadlo to neni.
const LIMITS = [
  { key: (c) => "ip10m:" + c.ip, max: 5, windowMs: 10 * 60 * 1000 },
  { key: (c) => "ipday:" + c.ip, max: 20, windowMs: 24 * 60 * 60 * 1000 },
  { key: (c) => (c.email ? "mail:" + c.email : null), max: 5, windowMs: 24 * 60 * 60 * 1000 },
  { key: () => "all", max: 60, windowMs: 60 * 60 * 1000 },
];
const hits = new Map();

function rateLimited(ctx, now = Date.now()) {
  if (hits.size > 5000) {
    for (const [k, list] of hits) if (!list.length || now - list[list.length - 1] > 24 * 60 * 60 * 1000) hits.delete(k);
  }
  const keys = LIMITS.map((l) => ({ l, k: l.key(ctx) })).filter((x) => x.k);
  const full = keys.some(({ l, k }) => (hits.get(k) || []).filter((t) => now - t < l.windowMs).length >= l.max);
  if (full) return true;
  for (const { l, k } of keys) {
    hits.set(k, (hits.get(k) || []).filter((t) => now - t < l.windowMs).concat(now));
  }
  return false;
}

const clientIp = (req) =>
  String(req.headers["x-real-ip"] || String(req.headers["x-forwarded-for"] || "").split(",")[0] || "").trim() || "neznama";

function turnstileKeys() {
  const site = process.env.TURNSTILE_SITE_KEY || "";
  const secret = process.env.TURNSTILE_SECRET_KEY || "";
  return site && secret ? { site, secret } : null;
}

// Vypadek Cloudflaru objednavky neblokuje (radsi pustit spam nez ztratit zakazku),
// neplatny token ano.
async function turnstileOk(token, ip, secret) {
  if (typeof token !== "string" || !token || token.length > 4096) return false;
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret, response: token, remoteip: ip }),
      signal: AbortSignal.timeout(8000),
    });
    const j = await r.json();
    if (j.success !== true) console.warn("Turnstile odmítl:", j["error-codes"]);
    return j.success === true;
  } catch (err) {
    console.error("Turnstile nedostupný, objednávku pouštím:", err);
    return true;
  }
}

/* ---------- výdejní místo Zásilkovny ---------- */

function cleanPoint(p) {
  if (!p || typeof p !== "object") return null;
  const point = {
    id: str(p.id, 20),
    carrierId: str(p.carrierId, 20),
    carrierPickupPointId: str(p.carrierPickupPointId, 40),
    name: str(p.name, 120),
    place: str(p.place, 120),
    street: str(p.street, 120),
    city: str(p.city, 80),
    zip: str(p.zip, 12),
    group: str(p.group, 20),
  };
  const internal = /^\d{1,12}$/.test(point.id);
  const external = /^\d{1,12}$/.test(point.carrierId) && /^[\w-]{1,40}$/.test(point.carrierPickupPointId);
  return internal || external ? point : null;
}

const pointLabel = (p) =>
  [p.place || p.name, p.street, [p.zip, p.city].filter(Boolean).join(" ")].filter(Boolean).join(", ");

const pointCode = (p) => (/^\d+$/.test(p.id) ? `ID ${p.id}` : `dopravce ${p.carrierId}, místo ${p.carrierPickupPointId}`);

// Overeni u Zasilkovny (doporucuji jejich dokumentace): misto existuje a bere zasilky.
// Kdyz klic neni nebo Zasilkovna neodpovi, objednavka projde s udaji z mapy.
async function checkPoint(point) {
  const apiKey = process.env.PACKETA_API_KEY || "";
  if (!apiKey) return { point, verified: false };
  const which = /^\d+$/.test(point.id)
    ? { id: point.id }
    : { carrierId: point.carrierId, carrierPickupPointId: point.carrierPickupPointId };
  try {
    const r = await fetch("https://widget.packeta.com/v6/pps/api/widget/v1/validate", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Language": "cs" },
      body: JSON.stringify({ apiKey, point: which, options: { country: "cz" } }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      console.error("Zásilkovna validate HTTP", r.status);
      return { point, verified: false };
    }
    const j = await r.json();
    if (j.isValid === false) {
      const why = (Array.isArray(j.errors) ? j.errors : []).map((e) => str(e && e.description, 200)).filter(Boolean).join(" ");
      return { error: why || "Výdejní místo teď zásilky nepřijímá." };
    }
    const a = (j.point && j.point.address) || {};
    return {
      verified: true,
      point: {
        ...point,
        place: str(j.point && j.point.name, 120) || point.place,
        street: str(a.street, 120) || point.street,
        city: str(a.city, 80) || point.city,
        zip: str(a.zip, 12) || point.zip,
      },
    };
  } catch (err) {
    console.error("Zásilkovna validate nedostupná:", err);
    return { point, verified: false };
  }
}

// Spolecne pro obe vetve: vydejni misto z objednavky -> radky do e-mailu.
async function pickupInfo(customer) {
  if (!customer || !customer.pickupPoint) return { ownerRow: null, customerRow: null, point: null };
  const point = cleanPoint(customer.pickupPoint);
  if (!point) return { error: "Výdejní místo se nepodařilo načíst. Vyberte ho prosím znovu." };
  const checked = await checkPoint(point);
  if (checked.error) return { error: `Vybrané výdejní místo teď nejde použít: ${checked.error} Vyberte prosím jiné.` };
  const label = pointLabel(checked.point);
  return {
    ownerRow: ["Výdejní místo", `${label} (${pointCode(checked.point)}${checked.verified ? "" : ", neověřeno u Zásilkovny"})`],
    customerRow: ["Výdejní místo Zásilkovny", label],
    point: checked.point,
    label,
  };
}

// Odkaz pro tlacitko "Vytvorit zasilku" v e-mailu majiteli - jen kdyz jde zasilka
// na vydejni misto a ve Vercelu je API heslo Zasilkovny.
function packetLink(pickup, { label, name, email, phone, value }) {
  const password = process.env.PACKETA_API_PASSWORD || "";
  if (!password || !pickup || !pickup.point) return "";
  const pt = pickup.point;
  const token = sealPacket({
    number: orderNumber(),
    label: str(label, 80),
    customer: str(name, 120),
    email: str(email, 120),
    phone: str(phone, 40),
    value: amount(value),
    point: /^\d+$/.test(pt.id) ? { id: pt.id } : { carrierId: pt.carrierId, carrierPickupPointId: pt.carrierPickupPointId },
    pointLabel: pickup.label,
    pointCode: pointCode(pt),
  }, password);
  return `${API_BASE}/api/zasilka?t=${token}`;
}

function pairs(list, maxItems) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((p) => Array.isArray(p) && p.length === 2)
    .slice(0, maxItems)
    .map(([k, v]) => [str(k, 120), str(v, 2000)]);
}

/* ---------- vzhled e-mailu ---------- */

// E-maily kresli i Outlook, proto tabulky a styly primo v atributech. SVG v poste
// nefunguje, obrazky jsou PNG ve dvojnasobne velikosti a nacitaji se z webu.
const MAIL_IMG = "https://www.mpmdesign.cz/assets/images/email";
const FONT = "'Space Grotesk','Segoe UI',Arial,Helvetica,sans-serif";

// Barva z konfiguratoru: vzorek a nazev. Vzorek pozna jen podle tridy, ktera vznika
// tady - objekt poslany v objednavce se do stylu nikdy nedostane, vypise se jako text.
class Swatch {
  constructor(hex, name) {
    this.hex = hex;
    this.name = name;
  }
}

const mailColor = (hex, name) => {
  const color = String(hex ?? "");
  return /^#[0-9a-f]{6}$/i.test(color) ? new Swatch(color, name || color) : name || color;
};

const mailValue = (v) =>
  v instanceof Swatch
    ? `<span style="display:inline-block;width:16px;height:16px;border:1px solid #b9c3d4;background:${v.hex};vertical-align:-3px;">&nbsp;</span>&nbsp; ${esc(v.name)}`
    : esc(v);

function mailRows(list) {
  return list
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) =>
      `<tr><td class="k" width="38%" valign="top" style="padding:10px 12px 10px 0;border-bottom:1px solid #e3e8f0;font-family:${FONT};font-size:14px;line-height:20px;color:#5a6780;">${esc(k)}</td>` +
      `<td class="v" valign="top" style="padding:10px 0;border-bottom:1px solid #e3e8f0;font-family:${FONT};font-size:15px;line-height:20px;color:#14213a;word-break:break-word;">${mailValue(v)}</td></tr>`)
    .join("");
}

function mailSection(title, inner) {
  return `<tr><td class="pad" style="padding:28px 40px 0;">
    <h2 style="margin:0 0 6px;font-family:${FONT};font-size:18px;line-height:24px;font-weight:700;color:#154387;">${esc(title)}</h2>
    ${inner}</td></tr>`;
}

const mailTable = (html) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">${html}</table>`;

const mailNote = (text) =>
  `<p style="margin:10px 0 0;font-family:${FONT};font-size:13px;line-height:19px;color:#5a6780;">${esc(text)}</p>`;

// Castka se nesmi zalomit uprostred cisla ani pred "Kč".
const mailAmount = (v) => esc(v).replace(/(\d) (?=\d{3}|Kč)/g, "$1&nbsp;");

const findTotal = (list) => list.find(([k]) => k === "Celkem" || k === "Orientační cena");

// Vysledna cena je zvyraznena, ostatni ceny jsou bezna tabulka.
function mailPrice(list, note) {
  const total = findTotal(list);
  const totalHtml = total
    ? `<tr><td valign="middle" style="padding:14px 0 14px 16px;background:#fff3e3;font-family:${FONT};font-size:16px;line-height:24px;font-weight:700;color:#14213a;">${esc(total[0])}</td>` +
      `<td align="right" valign="middle" style="padding:14px 16px 14px 0;background:#fff3e3;font-family:${FONT};font-size:22px;line-height:26px;font-weight:700;color:#14213a;">${esc(total[1])}</td></tr>`
    : "";
  const line = ([k, v]) =>
    `<tr><td valign="top" style="padding:9px 12px 9px 0;font-family:${FONT};font-size:14px;line-height:20px;color:#5a6780;">${esc(k)}</td>` +
    `<td align="right" valign="top" style="padding:9px 0;font-family:${FONT};font-size:15px;line-height:20px;color:#14213a;">${mailAmount(v)}</td></tr>`;
  const at = total ? list.indexOf(total) : list.length;
  return mailTable(list.slice(0, at).map(line).join("") + totalHtml + list.slice(at + 1).map(line).join("")) +
    (note ? mailNote(note) : "");
}

function mailShell({ title, preheader, content }) {
  return `<!DOCTYPE html>
<html lang="cs"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">
<title>${esc(title)}</title>
<style>@media (max-width:600px){.pad{padding-left:22px!important;padding-right:22px!important}.hero{padding:26px 0 26px 22px!important}.h1{font-size:25px!important;line-height:31px!important}.outer{padding:0!important}.btn{display:block!important;width:auto!important;padding:0 0 10px!important}}</style>
</head>
<body style="margin:0;padding:0;background:#e9edf4;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#e9edf4;"><tr><td class="outer" align="center" style="padding:28px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-collapse:collapse;">
${content}
</table></td></tr></table>
</body></html>`;
}

function customerEmail({ label, heading, intro, preheader, sections }) {
  return mailShell({ title: heading, preheader, content: `  <tr><td class="pad" style="padding:24px 40px;">
    <a href="https://www.mpmdesign.cz" style="text-decoration:none;color:#154387;font-family:${FONT};font-size:22px;font-weight:700;"><img src="${MAIL_IMG}/logo.png" width="154" height="56" alt="MPMDESIGN" style="display:block;border:0;width:154px;height:56px;"></a>
  </td></tr>
  <tr><td style="background:#154387;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
      <td class="hero" valign="middle" style="padding:34px 0 34px 40px;">
        <h1 class="h1" style="margin:0;font-family:${FONT};font-size:30px;line-height:37px;font-weight:700;color:#ffffff;">${esc(heading)}</h1>
        <p style="margin:8px 0 0;font-family:${FONT};font-size:16px;line-height:23px;color:#d5e0f3;">${esc(label)}</p>
      </td>
      <td width="96" align="right" valign="bottom" style="width:96px;font-size:0;line-height:0;"><img src="${MAIL_IMG}/roh.png" width="84" height="84" alt="" style="display:block;border:0;width:84px;height:84px;"></td>
    </tr></table>
  </td></tr>
  <tr><td class="pad" style="padding:30px 40px 0;font-family:${FONT};font-size:16px;line-height:25px;color:#14213a;">
    <p style="margin:0 0 10px;">Dobrý den,</p>
    <p style="margin:0;">${esc(intro).replace(/e-mail[a-z]*/g, '<span style="white-space:nowrap;">$&</span>')}</p>
  </td></tr>
  ${sections.filter(Boolean).join("\n  ")}
  <tr><td class="pad" style="padding:30px 40px 34px;font-family:${FONT};font-size:16px;line-height:25px;color:#14213a;">
    <p style="margin:0 0 18px;"><strong>Chcete něco doplnit nebo změnit?</strong> Stačí odpovědět na tento e-mail.</p>
    <p style="margin:0;">Miguel Pérez Morales<br><a href="tel:+420720020824" style="color:#154387;">720 020 824</a></p>
  </td></tr>
  <tr><td class="pad" style="padding:20px 40px 24px;background:#0b1a36;font-family:${FONT};font-size:13px;line-height:21px;color:#b9c6de;">
    MPMDESIGN, Klínovecká 998, 363 01 Ostrov<br>IČO 24859931<br>
    <a href="https://www.mpmdesign.cz" style="color:#f9ab4d;">www.mpmdesign.cz</a> &nbsp; <a href="https://www.instagram.com/mpmdesign.cz" style="color:#f9ab4d;">Instagram</a>
  </td></tr>` });
}

/* ---------- e-mail majiteli ---------- */

// Cas prijeti cesky; kdyz datum z webu chybi nebo nedava smysl, plati cas serveru.
function receivedAt(value) {
  const d = new Date(str(value, 40));
  return new Intl.DateTimeFormat("cs-CZ", { timeZone: "Europe/Prague", dateStyle: "medium", timeStyle: "short" })
    .format(value && !Number.isNaN(d.getTime()) ? d : new Date());
}

const oneLine = (parts, max) => str(parts.filter(Boolean).join(", ").replace(/\s+/g, " "), max);

// Nejdulezitejsi udaje ve dvou sloupcich hned nahore.
function mailFacts(facts) {
  const list = facts.filter(([, v]) => v !== undefined && v !== null && v !== "");
  const cell = ([k, v], wide) =>
    `<td ${wide ? 'colspan="2"' : 'width="50%"'} valign="top" style="padding:14px 16px;border:1px solid #d5ddea;font-family:${FONT};color:#14213a;">` +
    `<span style="font-size:13px;line-height:18px;color:#5a6780;">${esc(k)}</span><br><strong style="font-size:18px;line-height:25px;">${mailAmount(v)}</strong></td>`;
  let html = "";
  for (let i = 0; i < list.length; i += 2) {
    html += `<tr>${list[i + 1] ? cell(list[i]) + cell(list[i + 1]) : cell(list[i], true)}</tr>`;
  }
  return html ? mailTable(html) : "";
}

const mailButton = (href, text, main) =>
  `<td class="btn" style="padding:0 10px 0 0;"><a href="${esc(href)}" style="display:block;padding:12px 20px;background:${main ? "#154387" : "#ffffff"};border:2px solid #154387;font-family:${FONT};font-size:16px;line-height:20px;font-weight:700;text-align:center;text-decoration:none;color:${main ? "#ffffff" : "#154387"};">${esc(text)}</a></td>`;

const mailBox = (title, text) =>
  `<tr><td class="pad" style="padding:20px 40px 0;"><div style="padding:14px 16px;background:#fff3e3;font-family:${FONT};font-size:15px;line-height:22px;color:#14213a;"><strong>${esc(title)}</strong><br>${esc(text).replace(/\n/g, "<br>")}</div></td></tr>`;

// what = "Nová poptávka" / "Nová objednávka", facts = dlazdice nahore,
// boxes = zvyraznene poznamky, sections = zbytek pod sebou.
function ownerEmail({ what, label, name, email, phone, createdAt, facts, boxes, sections, preheader, packet }) {
  const tel = str(phone, 40).replace(/[^\d+]/g, "");
  // Useknuty emoji by encodeURIComponent shodil a s nim celou objednavku.
  const enc = (v) => encodeURIComponent(String(v).replace(/[\ud800-\udfff]/g, ""));
  const mailto = `mailto:${enc(email).replace(/%40/g, "@")}?subject=${enc(`${label} – MPMDESIGN`)}`;
  return mailShell({ title: `${what}: ${label}`, preheader, content: `
  <tr><td class="pad" style="padding:28px 40px;background:#154387;font-family:${FONT};color:#ffffff;">
    <p style="margin:0 0 6px;font-size:15px;line-height:21px;color:#ffc684;">${esc(what)}, ${esc(receivedAt(createdAt))}</p>
    <h1 class="h1" style="margin:0;font-size:30px;line-height:37px;font-weight:700;color:#ffffff;">${esc(label)}</h1>
    <p style="margin:6px 0 0;font-size:18px;line-height:25px;color:#d5e0f3;">${esc(name)}</p>
  </td></tr>
  <tr><td class="pad" style="padding:24px 40px 0;">${mailFacts(facts)}</td></tr>
  <tr><td class="pad" style="padding:18px 40px 0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0" class="btns"><tr>
    ${mailButton(mailto, "Odpovědět zákazníkovi", true)}
    ${tel ? mailButton(`tel:${tel}`, `Zavolat ${str(phone, 40)}`) : ""}
  </tr></table></td></tr>
  ${packet ? `<tr><td class="pad" style="padding:12px 40px 0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0" class="btns"><tr>
    ${mailButton(packet, "Vytvořit zásilku a štítek")}
  </tr></table>${mailNote("Až bude zboží hotové a zaplacené: doplníte hmotnost a stáhnete štítek. Odkaz nikomu nepřeposílejte.")}</td></tr>` : ""}
  ${boxes.filter(([, v]) => v).map(([k, v]) => mailBox(k, v)).join("\n  ")}
  ${sections.filter(Boolean).join("\n  ")}
  <tr><td style="padding:0 0 34px;font-size:0;line-height:0;">&nbsp;</td></tr>` });
}

const KEYCHAIN_SHAPES = { rounded: "zaoblený obdélník", rectangle: "rovné rohy", oval: "ovál" };

const orderKind = (product, d) =>
  product === "samolepky" ? "Samolepky" : product === "gravirovani" ? str(d.produkt, 80) || "Laserové gravírování" : "Klíčenka";

// Navrh z konfiguratoru klicenek, samolepek nebo gravirovani. S forOwner pribudou
// vyrobni udaje (kod barvy, vyska textu, spotreba), ktere zakaznik nepotrebuje.
function designItems(product, d, forOwner = false) {
  const color = (hex, name) => mailColor(hex, forOwner && name ? `${str(name, 60)} (${str(hex, 10)})` : name);
  const own = (k, v) => (forOwner && v ? [[k, v]] : []);
  if (product === "samolepky") {
    return [
      ["Motiv", d.mode === "image" ? d.imageName || "vlastní obrázek" : d.mode === "instagram" ? `Instagram ${d.instagram || ""}` : d.text],
      ["Font", d.font],
      ["Barva motivu", color(d.textColor)],
      ["Podklad", color(d.bgColor)],
      ["Tvar", d.shape],
      ["Rozměr", d.width_cm && d.height_cm ? `${d.width_cm} × ${d.height_cm} cm`.replace(/\./g, ",") : ""],
      ["Materiál", d.material],
      ...own("Spotřeba", d.vyroba),
    ];
  }
  if (product === "gravirovani") {
    return [
      ["Horní řádek", d.horniRadek],
      ["Text", d.text],
      ["Druhý řádek", d.text2],
      ["Odkaz v QR kódu", d.odkazQR],
      ["Font", d.font],
      ["Hvězdičky", d.hvezdicky],
      ["Fotka", d.imageName],
      ["Tvar", d.tvar],
      ["Rozměr", d.rozmer],
      ["Materiál", d.material],
      ["Příslušenství", d.prislusenstvi],
      ...own("Spotřeba", d.vyroba),
    ];
  }
  return [
    ["Text", d.text],
    ["Font", str(d.font, 40).replace(/^./, (x) => x.toUpperCase())],
    ["Barva podkladu", color(d.baseColor, d.baseColorName)],
    ["Barva textu", color(d.textColor, d.textColorName)],
    ...own("Výška textu", `${str(d.textHeight_mm ?? 1.6, 10)} mm`.replace(".", ",")),
    ["Tvar", KEYCHAIN_SHAPES[d.shape] || d.shape],
    ["Rozměr", d.width_mm ? `šířka ${d.width_mm} mm, tloušťka ${d.thickness_mm} mm`.replace(/\./g, ",") : ""],
    ["Otvor", d.hasHole === false ? "bez otvoru" : d.holeDiameter_mm ? `${d.holeDiameter_mm} mm`.replace(".", ",") : ""],
  ];
}

const addressText = (a) => (a ? `${str(a.street, 120)}, ${str(a.zip, 12)} ${str(a.city, 80)}` : "");

const customerSection = ({ name, email, phone, address, pickup }) =>
  mailSection("Zákazník", mailTable(mailRows([
    ["Jméno", name],
    ["E-mail", email],
    ["Telefon", phone],
    pickup.ownerRow || ["Adresa", addressText(address)],
  ])));

// Shrnuti objednavky klicenky, samolepek nebo gravirovani pro zakaznika.
// Vyrobni udaje (spotreba, upozorneni) sem nepatri, ty ma jen majitel.
function orderCopy({ product, customer, design, pricing, pickup }) {
  const d = design || {};
  const kind = orderKind(product, d);
  const items = designItems(product, d);
  const price = [
    ["Za kus", pricing?.perPiece],
    ["Doprava", pricing?.shipping],
    ["Celkem", pricing?.total],
  ].filter(([, v]) => typeof v === "number").map(([k, v]) => [k, czk(v)]);

  return {
    from: process.env.ORDER_FROM_EMAIL,
    to: customer.email,
    replyTo: process.env.ORDER_TO_EMAIL, // odesílací adresa schránku mít nemusí
    subject: `Shrnutí vaší objednávky – ${kind} – MPMDESIGN`,
    html: customerEmail({
      label: kind,
      heading: "Děkuji, objednávka dorazila",
      preheader: `${kind}: shrnutí vaší objednávky`,
      intro: "Objednávku zkontroluji a ozvu se vám s potvrzením ceny a platebními údaji.",
      sections: [
        mailSection("Vaše objednávka", mailTable(mailRows([
          ...items,
          ["Počet kusů", customer.qty || 1],
          ["Doručení", pricing?.shippingName],
          pickup.customerRow || ["Adresa", addressText(customer.address)],
          ["Poznámka", str(customer.note, 2000)],
        ]))),
        price.length ? mailSection("Cena", mailPrice(price, "Cena je orientační, potvrdím ji e-mailem.")) : "",
      ],
    }),
  };
}

async function handleInquiry(body, res, pickup) {
  const kind = INQUIRY_PRODUCTS[body.product];
  const c = body.customer || {};
  const name = str(c.name, 120);
  const email = str(c.email, 200);

  if (!name || !EMAIL_RE.test(email)) {
    return res.status(400).json({ error: "Vyplňte prosím jméno a platný e-mail." });
  }
  const summary = pairs(body.summary, 80);
  if (!summary.length) {
    return res.status(400).json({ error: "Poptávka neobsahuje žádné zadání." });
  }
  const priceLines = pairs(body.priceLines, 20);
  const link = str(body.fileLink, 500);
  if (link && !/^https?:\/\//i.test(link)) {
    return res.status(400).json({ error: "Odkaz na soubory musí začínat http:// nebo https://." });
  }
  const files = (Array.isArray(body.files) ? body.files : [])
    .filter((f) => f && typeof f.base64 === "string" && f.base64.length)
    .slice(0, MAX_FILES)
    .map((f) => ({
      filename: str(f.name, 120).replace(/[^\w.\- ]+/g, "_") || "soubor",
      content: f.base64,
    }));

  const pick = (...keys) => (summary.find(([k]) => keys.includes(k)) || [])[1];
  const qty = pick("Počet kusů");
  const total = findTotal(priceLines);
  const express = pick("Express");
  // Co je nahore v dlazdicich nebo ve zvyraznene poznamce, uz se v zadani neopakuje.
  const onTop = ["Počet kusů", "Požadovaný termín", "Termín", "Doprava", "Montáž", "Express"];

  const sent = await resend.emails.send({
    from: process.env.ORDER_FROM_EMAIL,
    to: process.env.ORDER_TO_EMAIL,
    replyTo: email,
    subject: `Nová poptávka: ${oneLine([kind.label, qty && `${qty} ks`, total && total[1]], 150)} – ${oneLine([name], 80)}`,
    html: ownerEmail({
      what: "Nová poptávka",
      label: kind.label,
      name, email,
      phone: str(c.phone, 40),
      createdAt: body.createdAt,
      preheader: oneLine([qty && `${qty} ks`, total ? total[1] : "k nacenění", pick("Požadovaný termín", "Termín") && `termín ${pick("Požadovaný termín", "Termín")}`], 200),
      packet: packetLink(pickup, {
        label: kind.label, name, email, phone: str(c.phone, 40),
        value: Math.max(0, amount(total && total[1]) - amount((priceLines.find(([k]) => /^Doprava/.test(k)) || [])[1])),
      }),
      facts: [
        ["Počet kusů", qty],
        [total ? total[0] : "Cena", total ? total[1] : "k nacenění"],
        ["Termín", pick("Požadovaný termín", "Termín")],
        ["Doprava", pick("Doprava")],
        ["Montáž", pick("Montáž")],
      ],
      boxes: [
        ["Express", express && !/^ne$/i.test(express) ? express : ""],
        ["Poznámka zákazníka", str(c.note, 2000)],
      ],
      sections: [
        mailSection("Zadání", mailTable(mailRows(summary.filter(([k]) => !onTop.includes(k))))),
        files.length || link
          ? mailSection("Soubory", (files.length ? mailTable(mailRows(files.map((f, i) => [`Příloha ${i + 1}`, f.filename]))) : "") +
              (link ? `<p style="margin:10px 0 0;font-family:${FONT};font-size:15px;line-height:22px;word-break:break-all;"><a href="${esc(link)}" style="color:#154387;">${esc(link)}</a></p>` : ""))
          : mailSection("Soubory", mailNote("Zákazník žádný soubor nepřiložil.")),
        customerSection({ name, email, phone: str(c.phone, 40), address: c.address, pickup }),
        priceLines.length > 1 ? mailSection("Rozpis ceny", mailPrice(priceLines, "")) : "",
      ],
    }),
    attachments: files,
  });
  if (sent?.error) {
    console.error(sent.error);
    return res.status(500).json({ error: "Odeslání poptávky selhalo." });
  }

  // Kopie zakaznikovi je jen potvrzeni - kdyz selze, poptavka uz dorazila.
  try {
    const copy = await resend.emails.send({
      from: process.env.ORDER_FROM_EMAIL,
      to: email,
      replyTo: process.env.ORDER_TO_EMAIL,
      subject: `Shrnutí vaší poptávky – ${kind.label} – MPMDESIGN`,
      html: customerEmail({
        label: kind.label,
        heading: "Děkuji, poptávka dorazila",
        preheader: `${kind.label}: shrnutí vašeho zadání`,
        intro: kind.promise,
        sections: [
          mailSection("Vaše zadání", mailTable(mailRows([
            ...summary,
            ...(pickup.customerRow ? [pickup.customerRow] : []),
            ["Přiložené soubory", files.map((f) => f.filename).join(", ")],
            ["Odkaz na soubory", link],
            ["Poznámka", str(c.note, 2000)],
          ]))),
          priceLines.length ? mailSection("Cena", mailPrice(priceLines, str(body.priceNote, 600))) : "",
        ],
      }),
    });
    if (copy?.error) console.error(copy.error);
  } catch (err) {
    console.error(err);
  }

  return res.status(200).json({ ok: true });
}

export default async function handler(req, res) {
  const origin = String(req.headers.origin || "");
  const fromWeb = allowedOrigin(origin);
  if (fromWeb) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(fromWeb ? 204 : 403).end();

  // Web si tu zjisti, jestli je zapnute overeni proti robotum (site key je verejny).
  if (req.method === "GET") {
    res.setHeader("Cache-Control", "no-store");
    const keys = turnstileKeys();
    return res.status(200).json({ turnstileSiteKey: keys ? keys.site : null });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  if (!fromWeb) {
    return res.status(403).json({ error: "Objednávku jde odeslat jen z webu www.mpmdesign.cz." });
  }

  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const ip = clientIp(req);
    const email = str(body.customer?.email, 200).toLowerCase();
    if (rateLimited({ ip, email })) {
      return res.status(429).json({
        error: "Příliš mnoho objednávek najednou. Zkuste to prosím za chvíli, nebo napište na mpmdesign@outlook.cz.",
      });
    }

    const keys = turnstileKeys();
    if (keys && !(await turnstileOk(body.turnstileToken, ip, keys.secret))) {
      return res.status(403).json({
        error: "Nepodařilo se ověřit, že objednávku posílá člověk. Načtěte prosím stránku znovu a zkuste to ještě jednou.",
      });
    }

    const pickup = await pickupInfo(body.customer);
    if (pickup.error) return res.status(400).json({ error: pickup.error });

    if (INQUIRY_PRODUCTS[body.product]) {
      return await handleInquiry(body, res, pickup);
    }

    const {
      product = "klicenka",
      customer,
      design,
      pricing,
      stlBase64,
      fileBase64,
      fileName,
      previewImageBase64,
      createdAt,
    } = body;

    if (!customer?.email || !customer?.name) {
      return res.status(400).json({ error: "Chybí jméno nebo e-mail zákazníka." });
    }

    const attachmentContent = fileBase64 || stlBase64;
    if (!attachmentContent) {
      return res.status(400).json({ error: "Chybí výrobní soubor objednávky." });
    }

    const isSticker = product === "samolepky";
    const isEngraving = product === "gravirovani";
    const d = design || {};
    const kind = orderKind(product, d);
    const baseName =
      (design?.text || design?.instagram || design?.imageName || product).toString()
        .replace(/[^a-z0-9_-]/gi, "_").slice(0, 30) || product;
    const attachmentName = fileName || `${baseName}.stl`;

    const ownerPrice = [
      ["Za kus", pricing?.perPiece],
      ["Doprava", pricing?.shipping],
      ["Celkem", pricing?.total],
    ].filter(([, v]) => typeof v === "number").map(([k, v]) => [k, czk(v)]);
    const motif = str(d.text || d.instagram || d.imageName, 60);
    const qty = str(customer.qty || 1, 10);
    const total = typeof pricing?.total === "number" ? czk(pricing.total) : "neuvedeno";
    // Nahled klicenky se ukaze rovnou v e-mailu (cid), proto se posila jako vlozeny obrazek.
    const preview = typeof previewImageBase64 === "string" && previewImageBase64 ? previewImageBase64 : "";
    const fileNote = isEngraving
      ? "Gravírování je ve vrstvě Engrave, obrys ve vrstvě CutContour."
      : isSticker
      ? "Řezná kontura je ve vrstvě CutContour."
      : "Stačí přetáhnout do Bambu Studia.";

    const html = ownerEmail({
      what: "Nová objednávka",
      label: kind,
      name: customer.name,
      email: str(customer.email, 200),
      phone: str(customer.phone, 40),
      createdAt,
      preheader: oneLine([motif, `${qty} ks`, total], 200),
      packet: packetLink(pickup, {
        label: kind, name: customer.name, email: customer.email, phone: str(customer.phone, 40),
        value: Math.max(0, (pricing?.total || 0) - (pricing?.shipping || 0)),
      }),
      facts: [
        ["Počet kusů", qty],
        ["Celkem", total],
        ["Doručení", str(pricing?.shippingName, 120) || "neuvedeno"],
      ],
      boxes: [
        ["Poznámka zákazníka", str(customer.note, 2000)],
        ["Pozor při výrobě", str(d.pozor, 500)],
      ],
      sections: [
        mailSection("Návrh", (preview
          ? `<img src="cid:nahled" width="520" alt="Náhled návrhu" style="display:block;width:100%;max-width:520px;height:auto;margin:6px 0 10px;">`
          : "") + mailTable(mailRows(designItems(product, d, true)))),
        mailSection("Výrobní soubor", mailTable(mailRows([["V příloze", attachmentName]])) + mailNote(fileNote)),
        customerSection({ name: customer.name, email: customer.email, phone: str(customer.phone, 40), address: customer.address, pickup }),
        ownerPrice.length ? mailSection("Cena", mailPrice(ownerPrice, "Cena je orientační z konfigurátoru, potvrďte ji zákazníkovi.")) : "",
      ],
    });

    // Resend SDK v3 chyby nevyhazuje, ale vraci v { error } - bez kontroly by
    // zakaznik videl "odeslano", i kdyz e-mail nikdy neodesel.
    const sent = await resend.emails.send({
      from: process.env.ORDER_FROM_EMAIL,
      to: process.env.ORDER_TO_EMAIL,
      replyTo: customer.email, // Resend SDK v3 ocekava camelCase
      subject: `Nová objednávka: ${oneLine([motif ? `${kind} „${motif}“` : kind, `${qty} ks`, total !== "neuvedeno" && total], 150)} – ${oneLine([str(customer.name, 80)], 80)}`,
      html,
      attachments: [
        { filename: attachmentName, content: attachmentContent },
        ...(preview ? [{ filename: `${baseName}_nahled.jpg`, content: preview, content_id: "nahled" }] : []),
      ],
    });
    if (sent?.error) {
      console.error(sent.error);
      return res.status(500).json({ error: "Odeslání objednávky selhalo." });
    }

    // Shrnuti zakaznikovi - kdyz selze, objednavka uz dorazila.
    if (process.env.SEND_CUSTOMER_CONFIRMATION !== "false") {
      try {
        const copy = await resend.emails.send(orderCopy({ product, customer, design, pricing, pickup }));
        if (copy?.error) console.error(copy.error);
      } catch (err) {
        console.error(err);
      }
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Odeslání objednávky selhalo." });
  }
}
