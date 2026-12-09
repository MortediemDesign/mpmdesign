/*!
 * MPMDESIGN – ceník DTF potisku textilu.
 *
 * Zdroj: zadání od Miguela (dtf-kalkulacka-zadani.md, 29. 9. 2026).
 * Ceny jsou KONEČNÉ – Miguel není plátce DPH.
 * Změna ceny = úprava tohoto souboru, kód konfigurátoru se nemění.
 */
(function (root) {
  "use strict";

  var CENIK = {
    currency: "Kč",
    vatPayer: false,

    // Kategorie velikosti potisku – motiv se musí vejít do daného rozměru. short = záhlaví tabulky ceníku.
    sizes: {
      logo: { label: "Logo do 10 × 10 cm", short: "Logo", maxCm: [10, 10] },
      // Dlouhé logo (např. 20 × 5 cm) se do 10 × 10 nevejde – podle průzkumu trhu patří do A5.
      a5: { label: "A5 nebo dlouhé logo (do 15 × 21 cm)", short: "A5", maxCm: [15, 21] },
      a4: { label: "A4 (do 21 × 30 cm)", short: "A4", maxCm: [21, 30] },
      a3: { label: "A3 (do 30 × 42 cm)", short: "A3", maxCm: [30, 42] }
    },

    // Cena jednoho potisku za kus; pásmo určuje CELKOVÝ počet kusů textilu.
    // Zdroj: průzkum trhu pro MPMDESIGN (prosinec 2026), doporučený ceník 1/10/50/100/200/400+ ks.
    // Pásmo 5+ zůstává z původního ceníku (průzkum ho nemá), ať 5–9 ks nezdraží (Miguel, 9. 12. 2026).
    // A5 od 400 ks: průzkum uvádí 27–29 Kč, 29 Kč odpovídá Miguelově nabídce.
    tiers: [
      { minQty: 1, prices: { logo: 120, a5: 140, a4: 220, a3: 320 } },
      { minQty: 5, prices: { logo: 79, a5: 109, a4: 169, a3: 259 } },
      { minQty: 10, prices: { logo: 60, a5: 75, a4: 130, a3: 200 } },
      { minQty: 50, prices: { logo: 38, a5: 45, a4: 90, a3: 150 } },
      { minQty: 100, prices: { logo: 28, a5: 35, a4: 75, a3: 130 } },
      { minQty: 200, prices: { logo: 24, a5: 30, a4: 68, a3: 120 } },
      { minQty: 400, prices: { logo: 20, a5: 29, a4: 60, a3: 110 } }
    ],

    minOrder: 300,
    // Příplatek za potisk textilu zákazníka (0.2 = +20 %). Podle průzkumu žádný: ceny počítají
    // s textilem zákazníka, riziko kryje povinný zkušební kus v obchodních podmínkách.
    // Výrobek může mít vlastní (items.*.customerTextileSurcharge).
    customerTextileSurcharge: 0,
    expressSurcharge: 0.5, // express +50 % na potisk a grafiku, ne na textil

    graphics: {
      none: { label: "Mám hotová tisková data", price: 0 },
      edit: { label: "Úprava grafiky (pozadí, vektorizace)", price: 250 },
      custom: { label: "Grafika na míru", price: 600, from: true, note: "cena po domluvě, od 600 Kč (600 Kč/h)" }
    },

    // Místa potisku. Rukáv je úzký, proto na něj jde jen logo.
    positions: {
      hrud: { label: "Hruď" },
      zada: { label: "Záda" },
      rukav_l: { label: "Levý rukáv", sizes: ["logo"] },
      rukav_p: { label: "Pravý rukáv", sizes: ["logo"] },
      vlastni: { label: "Jiné umístění" },
      taska_pred: { label: "Přední strana" },
      taska_zad: { label: "Zadní strana" }
    },

    // Co se potiskuje. printAreaCm = největší plocha potisku na výrobku (motiv se do ní ořízne).
    items: {
      obleceni: { label: "Tričko nebo mikina", positions: ["hrud", "zada", "rukav_l", "rukav_p", "vlastni"] },
      // Tašky zatím potiskujeme jen zákaznické (Miguel, 8. 12. 2026). Až bude dodavatel,
      // stačí přidat do textiles položku s item: "taska" a cenou – nabídne se i „od nás“.
      // Tašky neprodáváme, takže příplatek za vlastní textil by u nich platil vždy – proto 0,
      // i kdyby se výchozí příplatek někdy vrátil.
      taska: { label: "Taška (plátěná, filcová…)", positions: ["taska_pred", "taska_zad"], printAreaCm: [35, 35], customerTextileSurcharge: 0 }
    },

    // ZÁSTUPNÉ POLOŽKY – sortiment a ceny textilu doplní Miguel.
    // item: k čemu textil patří (výchozí "obleceni").
    textiles: [
      { id: "tshirt-basic", label: "Tričko Basic", price: 119, sizes: ["S", "M", "L", "XL", "XXL"], colors: ["bílá", "černá", "šedá", "navy"] },
      { id: "hoodie", label: "Mikina s kapucí", price: 449, sizes: ["S", "M", "L", "XL", "XXL"], colors: ["černá", "šedá", "navy"] }
    ]
    // Doprava se bere z pricing-public.js (SHIPPING), stejně jako u ostatních konfigurátorů.
  };

  if (typeof module === "object" && module.exports) module.exports = CENIK;
  if (root) root.MPM_DTF_CENIK = CENIK;
})(typeof window !== "undefined" ? window : null);
