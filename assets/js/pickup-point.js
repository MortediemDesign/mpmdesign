/*!
 * MPMDESIGN – výběr výdejního místa Zásilkovny.
 *
 * U dopravy „Zásilkovna (výdejní místo)“ si zákazník vybere konkrétní
 * výdejní místo nebo Z-BOX v oficiální mapě Zásilkovny (Packeta widget),
 * místo aby psal adresu. Potřebuje API klíč z klientské sekce Zásilkovny
 * v MPM_CONFIG.packetaApiKey (je to veřejný klíč pro widget, NE API heslo).
 * Bez klíče se nic nemění: zákazník vyplní adresu jako dřív.
 *
 * Použití v konfigurátoru (stránka musí mít #address-wrap):
 *   var pickup = MPMPickup.attach(document.getElementById("ship-select"), onChange);
 *   pickup.active()  – je zvolené výdejní místo Zásilkovny a mapa je zapnutá
 *   pickup.point()   – vybrané místo pro objednávku, nebo null
 */
(function (root) {
  "use strict";

  var LIBRARY_URL = "https://widget.packeta.com/v6/www/js/library.js";
  var SHIP_ID = "zasilkovna_pob";
  var libraryPromise = null;

  function apiKey() {
    return String((root.MPM_CONFIG || {}).packetaApiKey || "").trim();
  }

  function loadLibrary() {
    if (root.Packeta && root.Packeta.Widget) return Promise.resolve();
    if (!libraryPromise) {
      libraryPromise = new Promise(function (resolve, reject) {
        var s = document.createElement("script");
        s.src = LIBRARY_URL;
        s.async = true;
        s.onload = function () {
          if (root.Packeta && root.Packeta.Widget) resolve();
          else reject(new Error("Packeta widget se nenačetl"));
        };
        s.onerror = function () { reject(new Error("Packeta widget se nenačetl")); };
        document.head.appendChild(s);
      }).catch(function (err) {
        libraryPromise = null; // příště zkusit znovu
        throw err;
      });
    }
    return libraryPromise;
  }

  // Do objednávky jen to, co je potřeba k podání zásilky.
  function cleanPoint(p) {
    var s = function (v, max) { return String(v == null ? "" : v).trim().slice(0, max); };
    return {
      id: s(p.id, 20),
      carrierId: s(p.carrierId, 20),
      carrierPickupPointId: s(p.carrierPickupPointId, 40),
      name: s(p.name, 120),
      place: s(p.place, 120),
      street: s(p.street, 120),
      city: s(p.city, 80),
      zip: s(p.zip, 12),
      country: s(p.country, 2),
      group: s(p.group, 20)
    };
  }

  function pointLabel(p) {
    var town = [p.zip, p.city].filter(Boolean).join(" ");
    return [p.place || p.name, p.street, town].filter(Boolean).join(", ");
  }

  function attach(select, onChange) {
    var chosen = null;
    var wrap = document.createElement("div");
    wrap.className = "pickup-point";
    wrap.hidden = true;
    wrap.innerHTML =
      '<p class="pickup-chosen" aria-live="polite"></p>' +
      '<button type="button" class="pickup-btn"></button>' +
      '<p class="pickup-error" role="alert" hidden></p>';
    var address = document.getElementById("address-wrap");
    if (address && address.parentNode) address.parentNode.insertBefore(wrap, address);
    else select.parentNode.insertBefore(wrap, select.nextSibling);

    var chosenEl = wrap.querySelector(".pickup-chosen");
    var btn = wrap.querySelector(".pickup-btn");
    var errEl = wrap.querySelector(".pickup-error");

    function active() {
      return !!apiKey() && select.value === SHIP_ID;
    }

    function showError(msg) {
      errEl.textContent = msg || "";
      errEl.hidden = !msg;
    }

    function render() {
      wrap.hidden = !active();
      chosenEl.textContent = "";
      if (chosen) {
        chosenEl.appendChild(document.createTextNode("Výdejní místo: "));
        var b = document.createElement("strong");
        b.textContent = pointLabel(chosen);
        chosenEl.appendChild(b);
        btn.textContent = "Změnit výdejní místo";
      } else {
        chosenEl.textContent = "Vyberte na mapě výdejní místo nebo Z-BOX, kam vám zásilku pošleme.";
        btn.textContent = "Vybrat výdejní místo";
      }
    }

    function onPick(point) {
      if (!point) return; // zákazník mapu zavřel bez výběru
      if (point.error) {
        showError("Toto výdejní místo teď zásilky nepřijímá (dovolená, plná kapacita nebo uzavírka). Vyberte prosím jiné.");
        return;
      }
      if (!point.id && !(point.carrierId && point.carrierPickupPointId)) {
        showError("Výdejní místo se nepodařilo načíst. Zkuste ho prosím vybrat znovu.");
        return;
      }
      showError("");
      chosen = cleanPoint(point);
      render();
      if (onChange) onChange();
    }

    btn.addEventListener("click", function () {
      showError("");
      btn.disabled = true;
      loadLibrary().then(function () {
        root.Packeta.Widget.pick(apiKey(), onPick, {
          language: "cs",
          country: "cz",
          webUrl: "https://www.mpmdesign.cz",
          appIdentity: "mpmdesign-web"
        });
      }).catch(function () {
        showError("Mapu Zásilkovny se nepodařilo načíst. Zkuste to prosím znovu, nebo zvolte doručení na adresu.");
      }).then(function () { btn.disabled = false; });
    });

    select.addEventListener("change", render);
    render();

    return {
      active: active,
      point: function () { return active() ? chosen : null; }
    };
  }

  root.MPMPickup = { attach: attach, label: pointLabel, SHIP_ID: SHIP_ID };
})(window);
