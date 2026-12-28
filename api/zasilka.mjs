// Vercel serverless funkce: /api/zasilka
// Tlacitko "Vytvorit zasilku" z e-mailu majiteli. GET ukaze formular s udaji
// z objednavky (doplni se hmotnost), POST zalozi zasilku v Zasilkovne
// a rovnou vrati stitek v PDF.
//
// Nastaveni (Vercel -> Project -> Settings -> Environment Variables):
//   PACKETA_API_PASSWORD = API heslo z klientske sekce Zasilkovny (tajne, jen tady)
//   PACKETA_SENDER       = oznaceni odesilatele z klientske sekce (volitelne; potreba jen
//                          pri vice odesilatelich - neznamy nazev Zasilkovna zalozi jako noveho)
// Bez hesla se tlacitko v e-mailech vubec neukaze.

import { NAME_RE, openPacket, packeta, phoneIntl, splitName } from "../lib/zasilka.mjs";

const esc = (v) =>
  String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const str = (v, max) => String(v ?? "").trim().slice(0, max);

const LABEL_FORMATS = {
  "A6 on A4": "A6 na listu A4 (běžná tiskárna, 4 štítky na list)",
  "A6 on A6": "A6 (tiskárna štítků)",
};

// Druhe odeslani tehoz formulare (dvojklik, tlacitko Zpet) zasilku nezaklada
// znovu, jen znovu stahne stitek. Pamatuje si to jen bezici instance funkce.
const created = new Map();

function page(res, status, title, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.end(`<!DOCTYPE html><html lang="cs"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>${esc(title)} | MPMDESIGN</title>
<style>
  body{margin:0;background:#e9edf4;font-family:'Segoe UI',Arial,Helvetica,sans-serif;color:#14213a;}
  main{max-width:560px;margin:0 auto;padding:24px 16px 40px;}
  .card{background:#fff;padding:24px;border-top:6px solid #154387;}
  h1{margin:0 0 6px;font-size:24px;line-height:30px;color:#154387;}
  p{line-height:1.55;}
  label{display:block;margin:14px 0 4px;font-weight:600;font-size:14px;}
  input,select{width:100%;box-sizing:border-box;padding:10px;border:1px solid #b9c3d4;font-size:16px;font-family:inherit;}
  .row{display:grid;grid-template-columns:1fr 1fr;gap:0 12px;}
  .point{padding:12px;background:#f2f5fa;border-left:4px solid #154387;}
  .hint{font-size:13px;color:#5a6780;margin:4px 0 0;}
  .warn{padding:12px;background:#fff3e3;border-left:4px solid #f5921e;}
  .err{padding:12px;background:#fde8e8;border-left:4px solid #c62828;}
  button,.btn{display:block;width:100%;margin-top:20px;padding:14px;border:0;background:#154387;color:#fff;font-size:17px;font-weight:700;cursor:pointer;text-align:center;text-decoration:none;}
  button[disabled]{background:#7d93b8;cursor:wait;}
  @media(max-width:420px){.row{grid-template-columns:1fr;}}
</style></head><body><main><div class="card">${body}</div></main></body></html>`);
}

const invalid = (res) =>
  page(res, 400, "Neplatný odkaz", `<h1>Odkaz nejde použít</h1>
<p>Odkaz je neúplný, vypršel (platí 120 dní) nebo se mezitím změnilo API heslo Zásilkovny.</p>
<p>Zásilku prosím založte ručně v <a href="https://client.packeta.com/">klientské sekci Zásilkovny</a>. Výdejní místo najdete v e-mailu s objednávkou.</p>`);

function form(res, token, p, error, values = {}) {
  const v = (k, d) => esc(values[k] ?? d ?? "");
  const n = splitName(p.customer);
  const formats = Object.entries(LABEL_FORMATS)
    .map(([k, t]) => `<option value="${esc(k)}"${(values.format || "A6 on A4") === k ? " selected" : ""}>${esc(t)}</option>`).join("");
  return page(res, error ? 400 : 200, "Vytvořit zásilku", `<h1>Vytvořit zásilku</h1>
<p>${esc(p.label || "Objednávka")} · číslo ${esc(p.number)}</p>
${error ? `<p class="err">${esc(error)}</p>` : ""}
<div class="point"><strong>Výdejní místo</strong><br>${esc(p.pointLabel)}<br><span class="hint">${esc(p.pointCode)}</span></div>
<form method="POST" action="/api/zasilka" id="f">
  <input type="hidden" name="t" value="${esc(token)}">
  <div class="row">
    <div><label for="name">Jméno</label><input id="name" name="name" required maxlength="32" value="${v("name", n.name)}"></div>
    <div><label for="surname">Příjmení</label><input id="surname" name="surname" required maxlength="32" value="${v("surname", n.surname)}"></div>
  </div>
  <label for="email">E-mail</label><input id="email" name="email" type="email" maxlength="120" value="${v("email", p.email)}">
  <label for="phone">Telefon</label><input id="phone" name="phone" type="tel" maxlength="30" value="${v("phone", phoneIntl(p.phone))}">
  <p class="hint">Zásilkovna potřebuje e-mail nebo telefon, aby zákazníkovi dala vědět o doručení.</p>
  <div class="row">
    <div><label for="weight">Hmotnost (kg)</label><input id="weight" name="weight" type="number" required min="0.01" max="30" step="0.01" inputmode="decimal" value="${v("weight", "")}" placeholder="např. 0.3"></div>
    <div><label for="value">Hodnota zásilky (Kč)</label><input id="value" name="value" type="number" required min="1" max="100000" step="1" value="${v("value", p.value || "")}"></div>
  </div>
  <p class="hint">Hodnota zboží bez dopravy, slouží k pojištění zásilky. Dobírka se nenastavuje.</p>
  <label for="format">Štítek</label><select id="format" name="format">${formats}</select>
  <label for="offset">Pozice na listu A4</label>
  <select id="offset" name="offset">
    <option value="0">1. – vlevo nahoře</option><option value="1">2. – vpravo nahoře</option>
    <option value="2">3. – vlevo dole</option><option value="3">4. – vpravo dole</option>
  </select>
  <p class="hint">Jen pro A6 na listu A4. Načatý list se štítky tak využijete celý.</p>
  <button type="submit" id="go">Vytvořit zásilku a stáhnout štítek</button>
</form>
<p class="warn">Každé odeslání formuláře z jiného zařízení nebo později založí novou zásilku. Když štítek potřebujete znovu, stáhněte ho v <a href="https://client.packeta.com/">klientské sekci Zásilkovny</a>.</p>
<script>document.getElementById("f").addEventListener("submit",function(){var b=document.getElementById("go");setTimeout(function(){b.disabled=true;b.textContent="Zakládám zásilku…";},0);});</script>`);
}

async function sendLabel(res, password, packet, format, offset) {
  const label = await packeta("packetLabelPdf", {
    apiPassword: password,
    packetId: packet.id,
    format,
    offset: format === "A6 on A4" ? offset : 0,
  });
  if (!label.ok || !label.result.trim()) {
    return page(res, 200, "Zásilka vytvořena", `<h1>Zásilka je vytvořená</h1>
<p>Číslo zásilky: <strong>${esc(packet.barcodeText || packet.barcode || packet.id)}</strong></p>
<p class="warn">Štítek se nepodařilo stáhnout${label.message ? ` (${esc(label.message)})` : ""}. Vytiskněte ho prosím v <a href="https://client.packeta.com/">klientské sekci Zásilkovny</a>. Zásilku znovu nezakládejte.</p>`);
  }
  const pdf = Buffer.from(label.result.replace(/\s+/g, ""), "base64");
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="stitek-${String(packet.barcode || packet.id).replace(/[^\w-]/g, "")}.pdf"`);
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  return res.end(pdf);
}

export default async function handler(req, res) {
  const password = process.env.PACKETA_API_PASSWORD || "";
  const sender = process.env.PACKETA_SENDER || "";

  if (req.method !== "GET" && req.method !== "POST") {
    res.statusCode = 405;
    return res.end();
  }
  if (!password) {
    return page(res, 503, "Zásilkovna není nastavená", `<h1>Zásilkovna není nastavená</h1>
<p>Ve Vercelu chybí proměnná <code>PACKETA_API_PASSWORD</code>. Zásilku zatím založte v <a href="https://client.packeta.com/">klientské sekci Zásilkovny</a>.</p>`);
  }

  const input = req.method === "POST" ? (req.body && typeof req.body === "object" ? req.body : {}) : req.query || {};
  const token = str(input.t, 6000);
  const p = openPacket(token, password);
  if (!p) return invalid(res);

  if (req.method === "GET") return form(res, token, p);

  const name = str(input.name, 32);
  const surname = str(input.surname, 32);
  const email = str(input.email, 120);
  const phone = phoneIntl(str(input.phone, 30));
  const weight = parseFloat(String(input.weight ?? "").replace(",", "."));
  const value = Math.round(parseFloat(String(input.value ?? "").replace(",", ".")));
  const format = LABEL_FORMATS[input.format] ? input.format : "A6 on A4";
  const offset = Math.min(3, Math.max(0, parseInt(input.offset, 10) || 0));

  if (!NAME_RE.test(name) || !NAME_RE.test(surname)) {
    return form(res, token, p, "Jméno i příjmení vyplňte, nejvýš 32 znaků; povolená jsou písmena, čísla, mezera a , . ' - & ( ).", input);
  }
  if (!email && !phone) return form(res, token, p, "Vyplňte e-mail nebo telefon zákazníka.", input);
  if (!(weight > 0 && weight <= 30)) return form(res, token, p, "Zadejte hmotnost v kg, například 0.3.", input);
  if (!(value >= 1 && value <= 100000)) return form(res, token, p, "Zadejte hodnotu zásilky v Kč.", input);

  try {
    const known = created.get(token);
    if (known) return await sendLabel(res, password, known, format, offset);

    const attrs = {
      number: p.number,
      name,
      surname,
      email,
      phone,
      addressId: p.point.id || p.point.carrierId,
      carrierPickupPoint: p.point.id ? "" : p.point.carrierPickupPointId,
      value,
      weight: Math.round(weight * 1000) / 1000,
      eshop: sender,
    };
    const made = await packeta("createPacket", { apiPassword: password, packetAttributes: attrs });
    if (!made.ok) {
      console.error("Zásilkovna createPacket:", made.fault, made.message);
      return form(res, token, p, `Zásilkovna zásilku nepřijala: ${made.message}`, input);
    }
    const packet = {
      id: (made.result.match(/<id>(\d+)<\/id>/) || [])[1] || "",
      barcode: (made.result.match(/<barcode>([^<]*)<\/barcode>/) || [])[1] || "",
      barcodeText: (made.result.match(/<barcodeText>([^<]*)<\/barcodeText>/) || [])[1] || "",
    };
    if (!packet.id) {
      return page(res, 502, "Nejasná odpověď", `<h1>Zásilkovna odpověděla nejasně</h1>
<p class="warn">Zásilka se možná založila. Než to zkusíte znovu, podívejte se do <a href="https://client.packeta.com/">klientské sekce Zásilkovny</a> na zásilku s číslem objednávky ${esc(p.number)}.</p>`);
    }
    created.set(token, packet);
    if (created.size > 500) created.delete(created.keys().next().value);
    return await sendLabel(res, password, packet, format, offset);
  } catch (err) {
    console.error("Zásilkovna nedostupná:", err);
    return form(res, token, p, "Zásilkovna teď neodpovídá. Zkuste to prosím za chvíli – nebo nejdřív zkontrolujte v klientské sekci, jestli se zásilka nezaložila.", input);
  }
}
