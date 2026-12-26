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
//   SEND_CUSTOMER_CONFIRMATION = "true" pro potvrzeni zakaznikovi (volitelne)
//   TURNSTILE_SITE_KEY + TURNSTILE_SECRET_KEY = Cloudflare Turnstile (volitelne).
//                      Overeni proti robotum se zapne, az kdyz jsou zadane OBA klice;
//                      web si site key nacte sam (GET /api/order).
//   PACKETA_API_KEY  = API klic Zasilkovny (volitelne) - server jim overi vybrane
//                      vydejni misto. Stejny klic jako packetaApiKey v assets/js/config.js.
//
// Ochrana proti spamu bez dalsiho nastaveni: objednavky jen ze stranek webu
// (hlavicka Origin) a limity na IP adresu a e-mail zakaznika.

import { Resend } from "resend";

const resend = new Resend(process.env.RESEND_API_KEY);

const esc = (v) =>
  String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const czk = (v) => (typeof v === "number" ? Math.round(v) + " Kč" : "neuvedeno");

function rows(pairs) {
  return pairs
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `<tr><td style="padding:4px 10px 4px 0;color:#666;">${esc(k)}</td>` +
      `<td style="padding:4px 0;"><strong>${esc(v)}</strong></td></tr>`)
    .join("");
}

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
  if (!customer || !customer.pickupPoint) return { ownerRow: null, customerRow: null };
  const point = cleanPoint(customer.pickupPoint);
  if (!point) return { error: "Výdejní místo se nepodařilo načíst. Vyberte ho prosím znovu." };
  const checked = await checkPoint(point);
  if (checked.error) return { error: `Vybrané výdejní místo teď nejde použít: ${checked.error} Vyberte prosím jiné.` };
  const label = pointLabel(checked.point);
  return {
    ownerRow: ["Výdejní místo", `${label} (${pointCode(checked.point)}${checked.verified ? "" : ", neověřeno u Zásilkovny"})`],
    customerRow: ["Výdejní místo Zásilkovny", label],
  };
}

function pairs(list, maxItems) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((p) => Array.isArray(p) && p.length === 2)
    .slice(0, maxItems)
    .map(([k, v]) => [str(k, 120), str(v, 2000)]);
}

function table(list) {
  return `<table style="border-collapse:collapse;">${rows(list)}</table>`;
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

  const customerRows = [
    ["Jméno", name],
    ["E-mail", email],
    ["Telefon", str(c.phone, 40)],
    ["Adresa", c.address ? `${str(c.address.street, 120)}, ${str(c.address.zip, 12)} ${str(c.address.city, 80)}` : ""],
    pickup.ownerRow || ["Výdejní místo", ""],
    ["Poznámka", str(c.note, 2000)],
  ];
  const fileRows = [
    ...files.map((f, i) => [`Příloha ${i + 1}`, f.filename]),
    ["Odkaz na soubory", link],
  ];

  const section = (title, html) => `<h3 style="margin:18px 0 6px;">${esc(title)}</h3>${html}`;
  const priceHtml = priceLines.length
    ? section("Cena", table(priceLines) + (body.priceNote ? `<p style="color:#666;font-size:13px;">${esc(str(body.priceNote, 600))}</p>` : ""))
    : "";
  const filesHtml = fileRows.some(([, v]) => v) ? section("Soubory", table(fileRows)) : "";

  const ownerHtml = `
    <h2 style="margin:0 0 4px;">Nová poptávka – ${esc(kind.label)}</h2>
    <p style="margin:0 0 12px;color:#666;">Přijato ${esc(str(body.createdAt, 40) || new Date().toISOString())}</p>
    ${section("Zákazník", table(customerRows))}
    ${section("Zadání", table(summary))}
    ${priceHtml}
    ${filesHtml}`;

  const sent = await resend.emails.send({
    from: process.env.ORDER_FROM_EMAIL,
    to: process.env.ORDER_TO_EMAIL,
    replyTo: email,
    subject: `Nová poptávka – ${kind.label}: ${name}`,
    html: ownerHtml,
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
      html: `
        <p>Dobrý den ${esc(name)},</p>
        <p>děkuji za poptávku. ${esc(kind.promise)}</p>
        ${section("Vaše zadání", table(summary))}
        ${pickup.customerRow ? table([pickup.customerRow]) : ""}
        ${priceHtml}
        ${files.length ? `<p style="color:#666;font-size:13px;">Přiložené soubory (${files.length}) jsem obdržel.</p>` : ""}
        <p>Miguel Pérez Morales, MPMDESIGN</p>`,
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
    const label = isSticker ? "samolepek" : isEngraving ? "gravírování" : "klíčenky";
    const baseName =
      (design?.text || design?.instagram || design?.imageName || product).toString()
        .replace(/[^a-z0-9_-]/gi, "_").slice(0, 30) || product;
    const attachmentName = fileName || `${baseName}.stl`;

    const a = customer.address;
    const addressLine = pickup.ownerRow ? "" : a ? `${a.street}, ${a.zip} ${a.city}` : "osobní převzetí";

    const detail = isEngraving
      ? rows([
          ["Produkt", design?.produkt],
          ["Text", design?.text],
          ["Druhý řádek", design?.text2],
          ["Font", design?.font],
          ["Hvězdičky", design?.hvezdicky],
          ["Fotka", design?.imageName],
          ["Tvar", design?.tvar],
          ["Rozměr", design?.rozmer],
          ["Materiál", design?.material],
          ["Příslušenství", design?.prislusenstvi],
          ["Spotřeba", design?.vyroba],
        ])
      : isSticker
      ? rows([
          ["Motiv", design?.mode === "image" ? `obrázek ${design?.imageName || ""}`
            : design?.mode === "instagram" ? `Instagram ${design?.instagram || ""}`
            : design?.text],
          ["Font", design?.font],
          ["Barva motivu", design?.textColor],
          ["Podklad", design?.bgColor],
          ["Tvar", design?.shape],
          ["Rozměr", `${design?.width_cm} × ${design?.height_cm} cm`],
          ["Materiál", design?.material],
          ["Spotřeba", design?.vyroba],
        ])
      : rows([
          ["Text", design?.text],
          ["Font", design?.font],
          ["Barva podkladu", `${design?.baseColorName || ""} (${design?.baseColor || ""})`],
          ["Barva textu", `${design?.textColorName || ""} (${design?.textColor || ""})`],
          ["Výška textu", `${design?.textHeight_mm ?? 1.6} mm`],
          ["Tvar", design?.shape],
          ["Rozměry", `${design?.width_mm} mm, tloušťka ${design?.thickness_mm} mm`],
          ["Otvor", design?.hasHole === false ? "bez otvoru" : `${design?.holeDiameter_mm || "?"} mm`],
        ]);

    const warning = design?.pozor
      ? `<p style="padding:10px 12px;background:#fff4e5;border-left:4px solid #ff8000;">
           <strong>Pozor:</strong> ${esc(design.pozor)}</p>`
      : "";

    const html = `
      <h2 style="margin:0 0 4px;">Nová objednávka ${esc(label)} – MPMDESIGN</h2>
      <p style="margin:0 0 16px;color:#666;">Přijato ${esc(createdAt || new Date().toISOString())}</p>

      <h3 style="margin:16px 0 4px;">Zákazník</h3>
      <table>${rows([
        ["Jméno", customer.name],
        ["E-mail", customer.email],
        ["Počet kusů", customer.qty || 1],
        ["Doručení", pricing?.shippingName || "neuvedeno"],
        ["Adresa", addressLine],
        pickup.ownerRow || ["Výdejní místo", ""],
        ["Poznámka", customer.note],
      ])}</table>

      <h3 style="margin:16px 0 4px;">Návrh</h3>
      <table>${detail}</table>
      ${warning}

      <h3 style="margin:16px 0 4px;">Cena</h3>
      <table>${rows([
        ["Celkem", czk(pricing?.total)],
        ["Za kus", czk(pricing?.perPiece)],
        ["Doprava", czk(pricing?.shipping)],
      ])}</table>
      <p style="color:#888;font-size:12px;">Cena je orientační z konfigurátoru – potvrď ji zákazníkovi.</p>

      <p style="margin-top:16px;">Výrobní soubor <strong>${esc(attachmentName)}</strong> je v příloze${
        isEngraving
          ? " – gravírování je ve vrstvě <em>Engrave</em>, obrys ve vrstvě <em>CutContour</em>."
          : isSticker
          ? " – řezná kontura je ve vrstvě <em>CutContour</em>."
          : " – stačí přetáhnout do Bambu Studio."
      }</p>
    `;

    // Resend SDK v3 chyby nevyhazuje, ale vraci v { error } - bez kontroly by
    // zakaznik videl "odeslano", i kdyz e-mail nikdy neodesel.
    const sent = await resend.emails.send({
      from: process.env.ORDER_FROM_EMAIL,
      to: process.env.ORDER_TO_EMAIL,
      replyTo: customer.email, // Resend SDK v3 ocekava camelCase
      subject: `Nová zakázka ${label}: "${design?.text || design?.instagram || design?.imageName || baseName}" (${customer.name})`,
      html,
      attachments: [
        { filename: attachmentName, content: attachmentContent },
        ...(previewImageBase64
          ? [{ filename: `${baseName}_nahled.jpg`, content: previewImageBase64 }]
          : []),
      ],
    });
    if (sent?.error) {
      console.error(sent.error);
      return res.status(500).json({ error: "Odeslání objednávky selhalo." });
    }

    if (process.env.SEND_CUSTOMER_CONFIRMATION === "true") {
      await resend.emails.send({
        from: process.env.ORDER_FROM_EMAIL,
        to: customer.email,
        replyTo: process.env.ORDER_TO_EMAIL, // odesílací adresa schránku mít nemusí
        subject: `Potvrzení objednávky – MPMDESIGN`,
        html: `<p>Dobrý den ${esc(customer.name)}, děkujeme za objednávku ${esc(label)}.` +
          ` Ozveme se s potvrzením ceny a platebními údaji.</p>`,
      });
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Odeslání objednávky selhalo." });
  }
}
