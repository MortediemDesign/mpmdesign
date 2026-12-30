/* ============================================================
   MPMDESIGN – stránka Realizace (portfolio.html).

   Fotky bere z assets/images/portfolio/manifest.json (seznam udržuje
   scripts/update_portfolio.js, ručně doplněné údaje zůstávají). Fotky jedné
   reference (stejné "project") jsou jedna dlaždice, po kliknutí se otevřou
   jako galerie. Dlaždice ukazuje náhled z assets/images/portfolio-nahled/
   (pole "thumb"), když ho fotka má; galerie vždy plnou fotku.
   Polepy jsou první – podle nich se dílna hlavně hledá.
   ============================================================ */
(async function loadPortfolio() {
  const grid = document.getElementById('portfolioGrid');
  const filtersContainer = document.getElementById('portfolioFilters');
  if (!grid) return;

  const BASE = 'assets/images/portfolio/';
  const THUMBS = 'assets/images/portfolio-nahled/';
  const ORDER = ['polepy', 'samolepky', 'laser', '3d-tisk', 'cnc', 'grafika'];
  const categoryNames = {
    'all': 'Vše',
    'polepy': 'Polepy a reklama',
    'samolepky': 'Samolepky',
    'laser': 'Laserové gravírování',
    '3d-tisk': '3D tisk',
    'cnc': 'CNC obrábění',
    'grafika': 'Grafické práce'
  };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]
  ));
  const rank = (cat) => (ORDER.indexOf(cat) === -1 ? ORDER.length : ORDER.indexOf(cat));
  const photo = (item) => ({
    src: encodeURI(BASE + item.file),
    alt: item.alt,
    title: item.title || categoryNames[item.category] || 'Realizace',
    service: item.service,
    description: item.description
  });

  try {
    const response = await fetch('assets/images/portfolio/manifest.json');
    if (!response.ok) throw new Error('Manifest nelze načíst');

    const items = await response.json();
    if (!Array.isArray(items) || !items.length) {
      grid.innerHTML = '<p>Zatím nejsou nahrané žádné fotky.</p>';
      return;
    }

    // Reference = fotky se stejným "project"; fotka bez něj je reference sama o sobě.
    const groups = [];
    const byProject = {};
    items.forEach((item, i) => {
      const key = item.project ? 'p:' + item.project : 'f:' + item.file;
      if (!byProject[key]) {
        byProject[key] = { category: item.category || 'ostatni', photos: [], order: Infinity, index: i };
        groups.push(byProject[key]);
      }
      byProject[key].photos.push(item);
      if (typeof item.order === 'number') byProject[key].order = Math.min(byProject[key].order, item.order);
    });
    // Uvnitř kategorie napřed reference s pořadím ("order" v manifestu), pak ostatní podle manifestu.
    groups.sort((a, b) => rank(a.category) - rank(b.category) || (a.order - b.order || 0) || a.index - b.index);

    const params = new URLSearchParams(window.location.search);
    const initialCategory = params.get('category') || 'all';
    let shown = [];

    if (filtersContainer) {
      const categories = ['all', ...new Set(groups.map((g) => g.category))].filter((cat) => cat !== 'ostatni');
      filtersContainer.innerHTML = categories.map((cat) => `
        <button type="button" class="filter-btn ${cat === initialCategory ? 'active' : ''}" data-category="${esc(cat)}">
          ${esc(categoryNames[cat] || cat)}
        </button>
      `).join('');

      filtersContainer.querySelectorAll('.filter-btn').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          filtersContainer.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active'));
          e.currentTarget.classList.add('active');
          renderGrid(e.currentTarget.getAttribute('data-category'));
        });
      });
    }

    function renderGrid(filterCat) {
      shown = filterCat === 'all' ? groups : groups.filter((g) => g.category === filterCat);
      if (shown.length === 0) {
        grid.innerHTML = '<p>V této kategorii zatím nejsou žádné fotky.</p>';
        return;
      }
      grid.innerHTML = shown.map((g, gi) => {
        const item = g.photos[0];
        const label = item.service || categoryNames[item.category] || 'Realizace';
        const title = item.title || categoryNames[item.category] || 'Realizace';
        const src = item.thumb ? THUMBS + item.thumb : BASE + item.file;
        const n = g.photos.length;
        const count = n > 1 ? `<span class="photo-count">${n} ${n < 5 ? 'fotky' : 'fotek'}</span>` : '';
        return `
        <figure data-group="${gi}" tabindex="0" role="button" aria-label="${esc(title)} – zobrazit fotky">
          <img src="${esc(encodeURI(src))}" alt="${esc(item.alt || title)}" loading="lazy" decoding="async"${item.thumb ? ' width="800" height="600"' : ''}>
          ${count}
          <figcaption><strong>${esc(title)}</strong><span>${esc(label)}</span></figcaption>
        </figure>`;
      }).join('');
    }

    function openGroup(el) {
      const fig = el.closest('figure[data-group]');
      if (!fig || !window.MPMLightbox) return;
      const g = shown[Number(fig.getAttribute('data-group'))];
      if (g) window.MPMLightbox.open(g.photos.map(photo), 0);
    }
    grid.addEventListener('click', (e) => openGroup(e.target));
    grid.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openGroup(e.target); }
    });

    renderGrid(initialCategory);
  } catch (error) {
    grid.innerHTML = '<p>Fotky se nepodařilo načíst. Zkuste prosím stránku obnovit.</p>';
  }
})();
