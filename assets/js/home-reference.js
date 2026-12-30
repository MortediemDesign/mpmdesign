/* ============================================================
   MPMDESIGN – sekce Reference: masonry galerie + lightbox.

   Fotky se berou z portfolia (assets/images/portfolio/manifest.json,
   seznam udržuje scripts/update_portfolio.js). Na úvodní stránce jsou
   fotky označené "featured": true v pořadí podle "order" (pak podle kategorií);
   když žádná označená není, vybere se REFERENCE_COUNT fotek střídavě
   z kategorií. Dlaždice ukazuje náhled (pole "thumb"), po kliknutí se
   otevřou všechny fotky dané reference (stejné "project").
   ============================================================ */
(function () {
  'use strict';

  var MANIFEST = 'assets/images/portfolio/manifest.json';
  var BASE = 'assets/images/portfolio/';
  var THUMBS = 'assets/images/portfolio-nahled/';
  var REFERENCE_COUNT = 9;
  var ORDER = ['polepy', 'samolepky', 'laser', '3d-tisk', 'cnc', 'grafika'];
  var CATEGORY_NAMES = {
    'polepy': 'Polepy a reklama',
    'samolepky': 'Samolepky',
    'laser': 'Laserové gravírování',
    '3d-tisk': '3D tisk',
    'cnc': 'CNC obrábění',
    'grafika': 'Grafické práce'
  };

  var grid = document.getElementById('referenceGrid');
  if (!grid) return;

  var all = [];
  var shown = [];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function rank(cat) {
    var i = ORDER.indexOf(cat);
    return i === -1 ? ORDER.length : i;
  }

  // Kategorie se střídají (1. z každé, pak 2. z každé…), pořadí uvnitř
  // kategorie zůstává podle manifestu.
  function roundRobin(items, count) {
    var groups = {}, order = [];
    items.forEach(function (item) {
      var cat = item.category || 'ostatni';
      if (!groups[cat]) { groups[cat] = []; order.push(cat); }
      groups[cat].push(item);
    });
    order.sort(function (a, b) { return rank(a) - rank(b); });
    var out = [];
    for (var round = 0; out.length < count; round++) {
      var added = false;
      order.forEach(function (cat) {
        if (out.length < count && groups[cat][round]) { out.push(groups[cat][round]); added = true; }
      });
      if (!added) break;
    }
    return out;
  }

  function pick(items) {
    var featured = items
      .map(function (item, i) { return { item: item, i: i }; })
      .filter(function (x) { return x.item.featured; })
      .sort(function (a, b) {
        var oa = typeof a.item.order === 'number' ? a.item.order : Infinity;
        var ob = typeof b.item.order === 'number' ? b.item.order : Infinity;
        return (oa - ob || 0) || rank(a.item.category) - rank(b.item.category) || a.i - b.i;
      })
      .map(function (x) { return x.item; });
    return featured.length ? featured.slice(0, REFERENCE_COUNT) : roundRobin(items, REFERENCE_COUNT);
  }

  function photo(item) {
    return {
      src: encodeURI(BASE + item.file),
      alt: item.alt,
      title: item.title || CATEGORY_NAMES[item.category] || 'Realizace',
      service: item.service,
      description: item.description
    };
  }

  function render(items) {
    shown = items;
    grid.innerHTML = items.map(function (item, i) {
      var label = item.service || CATEGORY_NAMES[item.category] || 'Realizace';
      var title = item.title || label;
      var src = item.thumb ? THUMBS + item.thumb : BASE + item.file;
      return (
        '<figure data-i="' + i + '" tabindex="0" role="button" aria-label="' + esc(title) + ' – zobrazit fotky">' +
          '<img src="' + esc(encodeURI(src)) + '" alt="' + esc(item.alt || title) + '" loading="lazy" decoding="async"' +
            (item.thumb ? ' width="800" height="600"' : '') + '>' +
          '<figcaption class="reference-caption"><strong>' + esc(title) + '</strong><span>' + esc(label) + '</span></figcaption>' +
        '</figure>'
      );
    }).join('');

    // Fotka, která v portfoliu chybí, se z výběru tiše vynechá.
    grid.querySelectorAll('img').forEach(function (img) {
      img.addEventListener('error', function () { img.closest('figure').remove(); }, { once: true });
    });
  }

  function open(el) {
    var fig = el.closest('figure[data-i]');
    var item = fig && shown[Number(fig.getAttribute('data-i'))];
    if (!item || !window.MPMLightbox) return;
    var photos = item.project
      ? all.filter(function (x) { return x.project === item.project; })
      : [item];
    window.MPMLightbox.open(photos.map(photo), Math.max(0, photos.indexOf(item)));
  }

  grid.addEventListener('click', function (e) { open(e.target); });
  grid.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e.target); }
  });

  fetch(MANIFEST)
    .then(function (r) {
      if (!r.ok) throw new Error('manifest ' + r.status);
      return r.json();
    })
    .then(function (items) {
      if (!Array.isArray(items) || !items.length) return;
      all = items;
      render(pick(items));
    })
    .catch(function (err) {
      // Bez manifestu zůstane jen tlačítko na celé portfolio.
      console.warn('Reference: ' + err.message);
    });
})();
