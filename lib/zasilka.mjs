// Spolecne pro api/order.mjs (tlacitko v e-mailu majiteli) a api/zasilka.mjs
// (formular, zalozeni zasilky a stitek).
//
// Odkaz z e-mailu nese udaje zasilky zasifrovane AES-256-GCM. Klic se odvozuje
// z PACKETA_API_PASSWORD, takze odkaz umi vyrobit i otevrit jen server. Zmena
// hesla stare odkazy zneplatni - zasilku pak zalozite v klientske sekci rucne.

import crypto from "node:crypto";

export const PACKETA_REST = "https://www.zasilkovna.cz/api/rest";
export const API_BASE = process.env.PUBLIC_API_BASE || "https://mpmdesign.vercel.app";
const LINK_DAYS = 120;

const linkKey = (secret) => crypto.createHash("sha256").update("mpm-zasilka-odkaz-v1:" + secret).digest();

export function sealPacket(data, secret, now = Date.now()) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", linkKey(secret), iv);
  const enc = Buffer.concat([c.update(JSON.stringify({ ...data, exp: now + LINK_DAYS * 864e5 }), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString("base64url");
}

export function openPacket(token, secret, now = Date.now()) {
  if (typeof token !== "string" || token.length < 40 || token.length > 6000 || !secret) return null;
  try {
    const buf = Buffer.from(token, "base64url");
    const d = crypto.createDecipheriv("aes-256-gcm", linkKey(secret), buf.subarray(0, 12));
    d.setAuthTag(buf.subarray(12, 28));
    const data = JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8"));
    return data && typeof data.exp === "number" && data.exp >= now ? data : null;
  } catch {
    return null;
  }
}

// Cislo objednavky pro Zasilkovnu: MPM + datum + 4 nahodne znaky, napr. MPM261228K7Q2.
export function orderNumber(now = new Date()) {
  const d = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Prague", year: "2-digit", month: "2-digit", day: "2-digit" })
    .format(now).replace(/\D/g, "");
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const rnd = Array.from(crypto.randomBytes(4), (b) => abc[b % abc.length]).join("");
  return `MPM${d}${rnd}`;
}

// "Jana Nováková" -> jméno Jana, příjmení Nováková. Ve formuláři jde obojí opravit.
export function splitName(full) {
  const parts = String(full ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return { name: parts[0] || "", surname: parts[0] || "" };
  return { name: parts.slice(0, -1).join(" "), surname: parts[parts.length - 1] };
}

// Zasilkovna chce telefon s predvolbou: 720 020 824 -> +420720020824.
export function phoneIntl(v) {
  const raw = String(v ?? "").replace(/[^\d+]/g, "").replace(/^00/, "+");
  if (/^\d{9}$/.test(raw)) return "+420" + raw;
  if (/^420\d{9}$/.test(raw)) return "+" + raw;
  return raw;
}

// Jmeno a prijmeni: 1-32 znaku, pismena, cisla, mezera a , . ' - & ( ) (dokumentace Zasilkovny).
export const NAME_RE = /^[\p{L}\p{N} ,.'\-&()]{1,32}$/u;

// "1 300 Kč" -> 1300
export const amount = (v) => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/\s|\u00a0/g, "").replace(",", ".").replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

/* ---------- XML API Zásilkovny ---------- */

const xesc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const unx = (s) => String(s ?? "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

export function toXml(tag, obj) {
  const inner = Object.entries(obj)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => (typeof v === "object" ? toXml(k, v) : `<${k}>${xesc(v)}</${k}>`))
    .join("");
  return `<${tag}>${inner}</${tag}>`;
}

const first = (xml, tag) => {
  const m = String(xml).match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? unx(m[1].trim()) : "";
};

// Odpoved: <response><status>ok</status><result>…</result></response>,
// chyba: <status>fault</status><fault>…</fault><string>…</string><detail>…</detail>.
// Dokumentace ukazuje obal <response> jen u stitku, u createPacket uvadi, ze koren
// nese nazev vraceneho typu (PacketIdDetail) - proto se bere obojí.
export function parseResponse(xml) {
  const text = String(xml ?? "");
  const status = first(text, "status");
  if (status === "ok" || (!status && !/<fault>/.test(text) && /<(id|result)>/.test(text))) {
    const m = text.match(/<result>([\s\S]*)<\/result>/);
    return { ok: true, result: m ? m[1] : text };
  }
  const details = [...text.matchAll(/<fault>\s*<name>([\s\S]*?)<\/name>\s*<fault>([\s\S]*?)<\/fault>\s*<\/fault>/g)]
    .map((m) => `${unx(m[1].trim())}: ${unx(m[2].trim())}`);
  const fault = (text.match(/<status>[\s\S]*?<\/status>\s*<fault>([^<]*)<\/fault>/) || [])[1] || "";
  const message = [first(text, "string"), ...details].filter(Boolean).join(" · ") || fault || "Zásilkovna vrátila nečekanou odpověď.";
  return { ok: false, fault: unx(fault.trim()), message };
}

export async function packeta(method, params) {
  const r = await fetch(PACKETA_REST, {
    method: "POST",
    headers: { "Content-Type": "text/xml; charset=utf-8" },
    body: toXml(method, params),
    signal: AbortSignal.timeout(20000),
  });
  const text = await r.text();
  if (!r.ok && !/<status>/.test(text)) return { ok: false, message: `Zásilkovna odpověděla chybou HTTP ${r.status}.` };
  return parseResponse(text);
}
