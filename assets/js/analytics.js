/*!
 * MPMDESIGN - měření návštěvnosti přes Umami Cloud (bez cookies).
 *
 * ZAPNUTÍ: vlož do WEBSITE_ID "Website ID" z cloud.umami.is
 * (Settings -> Websites -> Edit). Je to veřejné ID, ne heslo.
 * Dokud je prázdné, nic se nenačítá a nic se neměří.
 *
 * Měření nikdy nesmí ovlivnit objednávku ani kliknutí: chyby se polykají
 * a na odpověď Umami se nečeká. Do událostí NIKDY neposílat jméno, e-mail,
 * telefon ani text návrhu - jen druh produktu.
 *
 * Vlastní návštěvy: otevři web jednou s ?nemerit=1 (na každém zařízení
 * a v každém prohlížeči zvlášť). Zpět se měření zapne přes ?nemerit=0.
 */
(function (root, doc) {
  "use strict";

  var WEBSITE_ID = "50e7a16a-5260-41fd-af3c-483747d9ddb7";

  var DOMAINS = ["www.mpmdesign.cz", "mpmdesign.cz"];
  var SCRIPT_URL = "https://cloud.umami.is/script.js";
  var PRODUCTS = {
    klicenka: "klicenka",
    samolepky: "samolepky",
    gravirovani: "gravirovani",
    dtf: "dtf",
    polepy: "polepy",
    cnc: "cnc"
  };

  var params = new URLSearchParams(root.location.search);

  // ---------- vypnutí měření v tomto prohlížeči ----------
  // Klíč "umami.disabled" čte přímo skript Umami.
  var optOut = params.get("nemerit");
  if (optOut === "1" || optOut === "0") {
    try {
      if (optOut === "1") root.localStorage.setItem("umami.disabled", "1");
      else root.localStorage.removeItem("umami.disabled");
      root.alert(optOut === "1"
        ? "Hotovo. Návštěvy z tohoto prohlížeče se nebudou měřit."
        : "Hotovo. Měření v tomto prohlížeči je znovu zapnuté.");
    } catch (e) {
      root.alert("Nastavení se nepodařilo uložit, prohlížeč ukládání blokuje.");
    }
  }

  if (!WEBSITE_ID || DOMAINS.indexOf(root.location.hostname) === -1) return;

  // ---------- načtení Umami ----------
  // Po odeslání kontaktního formuláře se zákazník vrací přes formsubmit.co;
  // bez tohohle by to v přehledu vypadalo jako zdroj návštěv.
  root.mpmUmamiBeforeSend = function (type, payload) {
    if (payload && /^https?:\/\/([^/]+\.)?formsubmit\.co(\/|$)/.test(payload.referrer || "")) {
      payload.referrer = "";
    }
    return payload;
  };

  var queue = [];

  function track(name, data) {
    try {
      if (root.umami) Promise.resolve(root.umami.track(name, data)).catch(function () {});
      else if (queue.length < 20) queue.push([name, data]);
    } catch (e) { /* měření nesmí nic rozbít */ }
  }

  var s = doc.createElement("script");
  s.src = SCRIPT_URL;
  s.async = true;
  s.setAttribute("data-website-id", WEBSITE_ID);
  s.setAttribute("data-domains", DOMAINS.join(","));
  s.setAttribute("data-exclude-hash", "true");
  s.setAttribute("data-do-not-track", "true");
  s.setAttribute("data-salt-rotation", "daily");
  s.setAttribute("data-before-send", "mpmUmamiBeforeSend");
  s.onload = function () {
    queue.splice(0).forEach(function (q) { track(q[0], q[1]); });
  };
  doc.head.appendChild(s);

  // ---------- konfigurátory: začátek -> kontakt -> odesláno / chyba ----------
  var page = root.location.pathname.split("/").pop().replace(/\.html$/, "");
  var product = PRODUCTS[page];

  if (product) {
    var done = {};
    var once = function (name) {
      if (done[name]) return;
      done[name] = true;
      track(name, { produkt: product });
    };
    var started = function (e) {
      if (!e.isTrusted || !e.target.closest || !e.target.closest(".cfg-panel")) return;
      if (e.type === "click" && !e.target.closest("button")) return;
      once("Konfigurátor: začátek");
    };
    // capture: změnu zachytí i tehdy, když ji konfigurátor dál nepustí
    doc.addEventListener("input", started, true);
    doc.addEventListener("change", started, true);
    doc.addEventListener("click", started, true);
    doc.addEventListener("focusin", function (e) {
      if (e.target.id !== "cust-name" && e.target.id !== "cust-email") return;
      once("Konfigurátor: začátek"); // kdyby začal rovnou kontaktem, ať sedí pořadí kroků
      once("Konfigurátor: kontakt");
    });

    var order = root.MPMOrder;
    if (order && typeof order.sendOrder === "function") {
      var send = order.sendOrder;
      order.sendOrder = function () {
        var result = send.apply(order, arguments);
        result.then(function () {
          track("Konfigurátor: odesláno", { produkt: product });
        }, function () {
          track("Konfigurátor: chyba odeslání", { produkt: product });
        });
        return result;
      };
    }
  }

  // ---------- kontaktní formulář ----------
  // FormSubmit po odeslání vrací na stránku s ?success=true; obnovení stránky nepočítat.
  var nav = root.performance && performance.getEntriesByType
    ? performance.getEntriesByType("navigation")[0] : null;
  if (params.get("success") === "true" && doc.getElementById("form-success") &&
      (!nav || nav.type === "navigate")) {
    track("Poptávka: odesláno");
  }

  // ---------- kliknutí na kontakty ----------
  // Schválně ne přes data-umami-event: ten by odkaz zdržel, dokud Umami neodpoví.
  function linkEvent(a) {
    var href = a.getAttribute("href") || "";
    if (/^tel:/i.test(href)) return "Klik: telefon";
    if (/^mailto:/i.test(href)) return "Klik: e-mail";
    if (a.getAttribute("data-ls") === "paid") return "Klik: objednat e-book";
    if (/(^|\.)instagram\.com$/.test(a.hostname)) return "Klik: Instagram";
    if (/(^|\.)facebook\.com$/.test(a.hostname)) return "Klik: Facebook";
    return "";
  }
  doc.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a[href]");
    var name = a && linkEvent(a);
    if (name) track(name);
  }, true);
})(window, document);
