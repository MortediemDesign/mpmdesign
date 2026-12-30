/* ============================================================
   MPMDESIGN – lightbox pro portfolio a reference na úvodní stránce.
   MPMLightbox.open(fotky, index): fotky = [{ src, alt, title, service,
   description }]. Šipky, klávesy ←/→, přejetí prstem, Esc nebo klik
   vedle fotky zavře. Používá #lightbox a #lightbox-img ze stránky.
   ============================================================ */
(function () {
  'use strict';

  var box, img, cap, prev, next, list = [], idx = 0, startX = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function button(cls, label, text) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'lightbox-nav ' + cls;
    b.setAttribute('aria-label', label);
    b.textContent = text;
    box.appendChild(b);
    return b;
  }

  function close() {
    box.style.display = 'none';
    img.removeAttribute('src');
  }

  function show() {
    var it = list[idx];
    img.src = it.src;
    img.alt = it.alt || it.title || '';
    cap.innerHTML =
      '<strong>' + esc(it.title) + (it.service ? ' – ' + esc(it.service) : '') + '</strong>' +
      (it.description ? '<span>' + esc(it.description) + '</span>' : '') +
      (list.length > 1 ? '<em>' + (idx + 1) + ' / ' + list.length + '</em>' : '');
    prev.hidden = next.hidden = list.length < 2;
  }

  function go(step) {
    if (list.length < 2) return;
    idx = (idx + step + list.length) % list.length;
    show();
  }

  function setup() {
    box = document.getElementById('lightbox');
    img = document.getElementById('lightbox-img');
    if (!box || !img) return false;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    cap = document.createElement('div');
    cap.className = 'lightbox-caption';
    box.appendChild(cap);
    prev = button('lightbox-prev', 'Předchozí fotka', '‹');
    next = button('lightbox-next', 'Další fotka', '›');
    prev.addEventListener('click', function (e) { e.stopPropagation(); go(-1); });
    next.addEventListener('click', function (e) { e.stopPropagation(); go(1); });

    box.addEventListener('click', function (e) {
      if (e.target === box || e.target.classList.contains('lightbox-close')) close();
    });
    document.addEventListener('keydown', function (e) {
      if (box.style.display !== 'flex') return;
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowLeft') go(-1);
      else if (e.key === 'ArrowRight') go(1);
    });
    box.addEventListener('touchstart', function (e) { startX = e.touches[0].clientX; }, { passive: true });
    box.addEventListener('touchend', function (e) {
      if (startX === null) return;
      var dx = e.changedTouches[0].clientX - startX;
      startX = null;
      if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
    });
    return true;
  }

  window.MPMLightbox = {
    open: function (photos, index) {
      if (!photos || !photos.length) return;
      if (!box && !setup()) return;
      list = photos;
      idx = Math.min(Math.max(index || 0, 0), photos.length - 1);
      show();
      box.style.display = 'flex';
    }
  };
})();
