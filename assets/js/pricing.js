/*!
 * MPMDESIGN - sdilena cenova logika
 * Jediny zdroj pravdy pro vypocet cen (3D tisk, folie/samolepky, laser).
 * Pouziva ji interni kalkulacka (kalkulacka.html) i verejne konfiguratory.
 *
 * Pozor: sazby nize jsou NAKLADOVE. Verejny konfigurator by mel zobrazovat
 * jen vyslednou cenu, ne rozpad nakladu a marze.
 */
(function (root) {
  "use strict";

  var DEFAULT_RATES = {
    workHourlyRate: 350,
    defaultMarkup: 30,
    laserRatePerMin: 6,
    materials3d: [
      { id: "pla", name: "PLA filament", pricePerKg: 550 },
      { id: "petg", name: "PETG filament", pricePerKg: 600 },
      { id: "asa", name: "ASA UV", pricePerKg: 750 }
    ],
    printers3d: [
      { id: "stand", name: "Bambu Lab P1S/X1C", pricePerHour: 30 },
      { id: "big", name: "Velká 3D tiskárna", pricePerHour: 55 }
    ],
    materialsFoil: [
      { id: "monomer", name: "Monomer (lesk/mat)", pricePerM2: 250 },
      { id: "polymer", name: "Polymer (střední)", pricePerM2: 450 },
      { id: "car", name: "Lité auto-fólie", pricePerM2: 950 }
    ],
    materialsLaser: [
      { id: "custom", name: "Vlastní dodaný materiál", price: 0 },
      { id: "ply3", name: "Překližka 3mm A4", price: 45 },
      { id: "plexi3", name: "Plexi 3mm A4", price: 130 }
    ],
    // Prekliza 4 mm se kupuje po celych deskach, ne po arsich A4.
    laserPlywood4: {
      name: "Překližka 4 mm",
      boardWidthCm: 152.5,
      boardHeightCm: 152.5,
      pricePerBoard: 874
    },
    // Samolepici papir se ucetuje po CELYCH A4 arsich, ne za m2.
    // Pouzitelna plocha je mensi nez arch kvuli okrajum tiskarny.
    stickerPaperA4: {
      name: "Samolepicí papír A4 (tisk)",
      pricePerSheet: 10,
      usableWidthCm: 19,
      usableHeightCm: 27.7,
      gapCm: 0.2
    },
    // DTF transfery na fólii od externího dodavatele, lisování u nás.
    // Zdroj: nabídka RolaDruku.pl (e-mail 12/2026) a roladruku.pl/en: 18 PLN bez DPH
    // za běžný metr, objednávka od 1 m po 0,1 m, max. šířka tisku 580 mm.
    dtf: {
      supplier: "RolaDruku.pl",
      pricePerMeterPln: 18,
      czkPerPln: 5.56, // orientační kurz z nabídky (18 PLN ≈ 100 Kč), upravte podle faktury
      purchaseVatPct: 23, // ceny dodavatele jsou bez DPH; jako neplátce obvykle platíte i polské DPH – ověřte s účetní
      rollWidthCm: 58,
      minMeters: 1,
      stepMeters: 0.1,
      gapCm: 1, // mezera mezi motivy na fólii (ODHAD)
      pressMinsPerPrint: 2 // lisování jednoho potisku vč. založení (ODHAD – upravte)
    },
    shippingOptions: [
      { id: "osobni", name: "Osobní převzetí", price: 0 },
      { id: "zasilkovna_pob", name: "Zásilkovna (výdejní místo)", price: 85 },
      { id: "zasilkovna_dom", name: "Zásilkovna (na adresu)", price: 120 },
      { id: "posta", name: "Balík do ruky (ČP)", price: 110 },
      { id: "custom", name: "Vlastní doprava", price: 0 }
    ]
  };

  function num(v) {
    var n = parseFloat(v);
    return isNaN(n) ? 0 : n;
  }

  function finish(parts, marginPct, shipping, count) {
    var subtotal = parts.material + parts.machine + parts.labor;
    var margin = subtotal * (num(marginPct) / 100);
    var total = subtotal + margin + num(shipping);
    var pieces = count && count > 0 ? count : 1;
    return {
      material: parts.material,
      machine: parts.machine,
      labor: parts.labor,
      shipping: num(shipping),
      subtotal: subtotal,
      margin: margin,
      total: total,
      perPiece: total / pieces
    };
  }

  /* 3D tisk: hmotnost v gramech, cena filamentu za kg, cas tisku h+min. */
  function calc3D(i, rates) {
    var r = rates || DEFAULT_RATES;
    return finish({
      material: (num(i.weightG) * num(i.materialPricePerKg)) / 1000,
      machine: (num(i.printHours) + num(i.printMins) / 60) * num(i.printerRatePerHour),
      labor: (num(i.prepMins) / 60) * num(r.workHourlyRate)
    }, i.marginPct, i.shipping, num(i.count) || 1);
  }

  /* Folie/samolepky: rozmery v cm, cena materialu za m2, odpad v %. */
  function calcFoil(i, rates) {
    var r = rates || DEFAULT_RATES;
    var count = num(i.count) || 1;
    var area = ((num(i.widthCm) * num(i.heightCm)) / 10000) * count * (1 + num(i.wastePct) / 100);
    var out = finish({
      material: area * num(i.materialPricePerM2),
      machine: 0,
      labor: (num(i.prepMins) / 60) * num(r.workHourlyRate) + num(i.designCost)
    }, i.marginPct, i.shipping, count);
    out.area = area;
    return out;
  }

  /* Laser: cena materialu za kus, cas paleni na kus v minutach. */
  function calcLaser(i, rates) {
    var r = rates || DEFAULT_RATES;
    var count = num(i.count) || 1;
    return finish({
      material: num(i.materialUnitPrice) * count,
      machine: num(i.fireMinsPerPiece) * num(r.laserRatePerMin) * count,
      labor: (num(i.prepMinsPerPiece) * count) / 60 * num(r.workHourlyRate) + num(i.setupCost)
    }, i.marginPct, i.shipping, count);
  }

  /* DTF: kolik fólie zabere sada potisků. prints = [{ wCm, hCm, count }].
     Každá velikost se skládá do řad přes šířku role (lepší ze dvou natočení),
     různé velikosti za sebou – odhad mírně nahoru, zbytky řad se nesdílí. */
  function dtfFilm(prints, cfg) {
    var W = num(cfg.rollWidthCm), gap = num(cfg.gapCm);
    var lengthCm = 0, parts = [], tooWide = false;
    (prints || []).forEach(function (p) {
      var count = Math.max(0, Math.floor(num(p.count)));
      if (!count) return;
      var best = null;
      [[num(p.wCm), num(p.hCm)], [num(p.hCm), num(p.wCm)]].forEach(function (o) {
        var across = Math.floor((W + gap) / (o[0] + gap));
        if (across < 1) return;
        var rows = Math.ceil(count / across);
        var len = rows * (o[1] + gap);
        if (!best || len < best.lengthCm) best = { wCm: o[0], hCm: o[1], count: count, across: across, rows: rows, lengthCm: len };
      });
      if (!best) { tooWide = true; return; }
      lengthCm += best.lengthCm;
      parts.push(best);
    });
    var meters = lengthCm / 100;
    var step = num(cfg.stepMeters) || 0.1;
    var billed = meters > 0 ? Math.max(num(cfg.minMeters), Math.ceil(meters / step - 1e-9) * step) : 0;
    return { lengthCm: lengthCm, meters: meters, billedMeters: Math.round(billed * 100) / 100, parts: parts, tooWide: tooWide };
  }

  /* DTF zakázka: fólie od dodavatele + textil + doprava fólie + lisování.
     i = { prints, printCount, textileCost, supplierShipping, pressMinsPerPrint, marginPct, shipping, count } */
  function calcDtf(i, rates) {
    var r = rates || DEFAULT_RATES;
    var cfg = r.dtf || DEFAULT_RATES.dtf;
    var film = dtfFilm(i.prints, cfg);
    var filmCost = film.billedMeters * num(cfg.pricePerMeterPln) * num(cfg.czkPerPln) * (1 + num(cfg.purchaseVatPct) / 100);
    var press = i.pressMinsPerPrint != null && i.pressMinsPerPrint !== "" ? num(i.pressMinsPerPrint) : num(cfg.pressMinsPerPrint);
    var out = finish({
      material: filmCost + num(i.textileCost) + num(i.supplierShipping),
      machine: 0,
      labor: (num(i.printCount) * press / 60) * num(r.workHourlyRate)
    }, i.marginPct, i.shipping, num(i.count) || 1);
    out.film = film;
    out.filmCost = filmCost;
    out.cost = out.material + out.labor; // náklady bez marže a bez dopravy k zákazníkovi
    return out;
  }

  function czk(v) {
    return Math.round(v) + " Kč";
  }

  var api = {
    DEFAULT_RATES: DEFAULT_RATES,
    calc3D: calc3D,
    calcFoil: calcFoil,
    calcLaser: calcLaser,
    dtfFilm: dtfFilm,
    calcDtf: calcDtf,
    czk: czk
  };

  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MPMPricing = api;
})(typeof window !== "undefined" ? window : null);
