/*!
 * MPMDESIGN - odesílání objednávek z konfigurátorů.
 *
 * Objednávka VŽDY odchází na server, který ji přepošle e-mailem.
 * Zákazníkovi se nic nestahuje.
 *
 * Režim se nastavuje v assets/js/config.js (MPM_CONFIG.orderMode):
 *   "vercel"    - vlastní funkce api/order.js nasazená na Vercelu (doporučeno,
 *                 zvládne i velké STL modely)
 *   "web3forms" - služba web3forms.com, bez vlastního nasazování;
 *                 pozor na limit velikosti přílohy na volném tarifu
 */
(function (root) {
  "use strict";

  function cfg() { return root.MPM_CONFIG || {}; }

  var PRODUCT_NAMES = {
    klicenka: "Klíčenka",
    samolepky: "Samolepky",
    gravirovani: "Laserové gravírování",
    dtf: "DTF potisk textilu",
    polepy: "Polepy a reklamní grafika",
    cnc: "CNC frézování"
  };

  // Vercel odmítne požadavek nad ~4,5 MB (FUNCTION_PAYLOAD_TOO_LARGE) ještě
  // před spuštěním funkce; necháváme rezervu na hlavičky.
  var MAX_BODY_BYTES = 4300000;

  // Chyba nastaveni webu - opakovani pokusu zakaznikovi nepomuze.
  function setupError(msg) {
    var e = new Error(msg);
    e.setup = true;
    return e;
  }

  function b64ToBlob(b64, type) {
    var bin = atob(b64);
    var buf = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return new Blob([buf], { type: type || "application/octet-stream" });
  }

  function summary(order) {
    var d = order.design || {}, p = order.pricing || {}, c = order.customer || {};
    var lines = [
      "Produkt: " + (PRODUCT_NAMES[order.product] || "Klíčenka"),
      "Zákazník: " + c.name + " <" + c.email + ">",
      "Počet kusů: " + (c.qty || 1),
      "Cena celkem: " + (p.total != null ? Math.round(p.total) + " Kč" : "neuvedeno"),
      "Doprava: " + (p.shippingName || "neuvedeno"),
      ""
    ];
    Object.keys(d).forEach(function (k) {
      if (d[k] !== null && d[k] !== undefined && d[k] !== "") lines.push(k + ": " + d[k]);
    });
    if (c.note) lines.push("", "Poznámka zákazníka: " + c.note);
    return lines.join("\n");
  }

  /* ---------- ochrana proti robotům (Cloudflare Turnstile) ----------
   * Server na GET řekne, jestli je ověření zapnuté (turnstileSiteKey). Když ano,
   * před odesláním proběhne neviditelná kontrola; okno se ukáže, jen když
   * Cloudflare chce, aby zákazník něco odklikl. Bez klíčů se nic nenačítá. */
  var TURNSTILE_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
  var guardPromise = null;
  var turnstileLoad = null;

  function vercelEndpoint() {
    var c = cfg();
    var mode = c.orderMode || (c.orderEndpoint ? "vercel" : "");
    return mode === "vercel" ? c.orderEndpoint || "" : "";
  }

  function loadTurnstile() {
    if (root.turnstile) return Promise.resolve(root.turnstile);
    if (!turnstileLoad) {
      turnstileLoad = new Promise(function (resolve, reject) {
        var s = document.createElement("script");
        s.src = TURNSTILE_URL;
        s.async = true;
        s.onload = function () {
          if (root.turnstile) resolve(root.turnstile);
          else reject(new Error("ověření proti robotům se nenačetlo"));
        };
        s.onerror = function () { reject(new Error("ověření proti robotům se nenačetlo")); };
        document.head.appendChild(s);
      }).catch(function (err) {
        turnstileLoad = null;
        throw err;
      });
    }
    return turnstileLoad;
  }

  // Nastavení se načte jednou; neúspěch se nepamatuje, příště se zkusí znovu.
  function protection(endpoint) {
    if (!guardPromise) {
      guardPromise = fetch(endpoint, { method: "GET", cache: "no-store" })
        .then(function (r) {
          if (!r.ok) throw new Error("HTTP " + r.status);
          return r.json();
        })
        .then(function (j) {
          if (j && j.turnstileSiteKey) loadTurnstile().catch(function () {});
          return j || {};
        })
        .catch(function () {
          guardPromise = null;
          return {};
        });
    }
    return guardPromise;
  }

  function turnstileToken(siteKey) {
    return loadTurnstile().then(function (ts) {
      return new Promise(function (resolve, reject) {
        var overlay = document.createElement("div");
        overlay.className = "turnstile-overlay";
        overlay.innerHTML = '<div class="turnstile-box" role="dialog" aria-label="Ověření, že nejste robot">' +
          "<p>Ještě krátké ověření, že objednávku posílá člověk.</p>" +
          '<div class="turnstile-slot"></div></div>';
        document.body.appendChild(overlay);
        var slot = overlay.querySelector(".turnstile-slot");
        var settled = false, widgetId = null, timer = null;

        function finish(err, token) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try { if (widgetId !== null) ts.remove(widgetId); } catch (e) { /* už je pryč */ }
          overlay.remove();
          if (err) reject(err); else resolve(token);
        }
        function fail() { finish(new Error("ověření, že nejste robot, se nepovedlo")); }

        timer = setTimeout(fail, 90000);
        try {
          widgetId = ts.render(slot, {
            sitekey: siteKey,
            action: "objednavka",
            language: "cs",
            appearance: "interaction-only",
            execution: "execute",
            callback: function (token) { finish(null, token); },
            "error-callback": function () { fail(); return true; },
            "timeout-callback": fail,
            "expired-callback": fail,
            "unsupported-callback": fail,
            "before-interactive-callback": function () { overlay.classList.add("is-visible"); },
            "after-interactive-callback": function () { overlay.classList.remove("is-visible"); }
          });
          ts.execute(slot);
        } catch (e) {
          fail();
        }
      });
    });
  }

  // Nastavení stačí načíst, až zákazník začne vyplňovat kontakt – ne při každém zobrazení stránky.
  document.addEventListener("focusin", function warm(e) {
    var id = e.target && e.target.id;
    if (id !== "cust-name" && id !== "cust-email") return;
    document.removeEventListener("focusin", warm);
    if (vercelEndpoint()) protection(vercelEndpoint());
  });

  /**
   * order = { product, customer:{name,email,qty,note,address,pickupPoint}, design, pricing,
   *           fileBase64, fileName, fileType, previewImageBase64 }
   * Vrací Promise. Při chybě vyhodí Error se srozumitelnou hláškou.
   */
  async function sendOrder(order) {
    var c = cfg();
    var mode = c.orderMode || (c.orderEndpoint ? "vercel" : "");

    if (!mode) {
      throw setupError(
        "Objednávkový formulář se právě dokončuje. Napiš nám prosím na " +
        (c.orderEmail || "náš e-mail") + " a domluvíme se."
      );
    }

    if (mode === "web3forms") {
      if (!c.web3formsKey) throw setupError("Objednávkový formulář se právě dokončuje.");
      var fd = new FormData();
      fd.append("access_key", c.web3formsKey);
      fd.append("subject", "Nová zakázka: " + (order.subjectHint || order.product));
      fd.append("from_name", "MPMDESIGN konfigurátor");
      fd.append("name", order.customer.name);
      fd.append("email", order.customer.email);
      fd.append("replyto", order.customer.email);
      fd.append("message", summary(order));
      if (order.fileBase64) {
        fd.append("attachment",
          b64ToBlob(order.fileBase64, order.fileType), order.fileName);
      }
      var r1 = await fetch("https://api.web3forms.com/submit", { method: "POST", body: fd });
      var j1 = await r1.json().catch(function () { return {}; });
      if (!r1.ok || j1.success === false) {
        throw new Error(j1.message || "server odmítl objednávku (" + r1.status + ")");
      }
      return true;
    }

    // režim "vercel" - vlastní endpoint, JSON
    if (!c.orderEndpoint) throw setupError("Objednávkový formulář se právě dokončuje.");
    var guard = await protection(c.orderEndpoint);
    if (guard.turnstileSiteKey) {
      order = Object.assign({}, order, { turnstileToken: await turnstileToken(guard.turnstileSiteKey) });
    }
    var body = JSON.stringify(order);
    if (new Blob([body]).size > MAX_BODY_BYTES) {
      throw setupError(
        "Přiložené soubory jsou dohromady moc velké na odeslání přes web (limit je zhruba 3 MB). " +
        "Pošlete je prosím e-mailem na " + (c.orderEmail || "náš e-mail") + " nebo vložte odkaz na úložiště."
      );
    }
    var r2 = await fetch(c.orderEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body
    });
    if (!r2.ok) {
      var j2 = await r2.json().catch(function () { return {}; });
      // 400/403/429: server sám píše, co dělat - stejná objednávka znovu nepomůže.
      if (j2.error && (r2.status === 400 || r2.status === 403 || r2.status === 429)) throw setupError(j2.error);
      throw new Error(j2.error || "server vrátil chybu " + r2.status);
    }
    return true;
  }

  root.MPMOrder = { sendOrder: sendOrder, summary: summary };
})(window);
