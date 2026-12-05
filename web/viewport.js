// Phone zoom: zooms the whole page out or in the way the browser does (the page is laid out wider
// and shown smaller), so everything still fits the screen. Loaded in <head> so the saved zoom
// is used before the first paint.
(function () {
  var KEY = 'daybook.zoom', MIN = 0.6, MAX = 1.3;
  var IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function clamp(z) { z = Math.round((Number(z) || 1) * 100) / 100; return Math.min(MAX, Math.max(MIN, z)); }
  function get() { try { return clamp(localStorage.getItem(KEY) || 1); } catch (e) { return 1; } }
  function apply(z) {
    var m = document.querySelector('meta[name="viewport"]');
    if (!m) { m = document.createElement('meta'); m.name = 'viewport'; document.head.appendChild(m); }
    var c = 'width=device-width, initial-scale=' + z;
    // iPhones zoom in on their own when you tap a box whose text looks small; capping the zoom stops that.
    if (z !== 1 && IOS) c += ', maximum-scale=' + z;
    m.setAttribute('content', c + ', viewport-fit=cover, interactive-widget=resizes-content');
  }
  function set(z) {
    z = clamp(z);
    try { if (z === 1) localStorage.removeItem(KEY); else localStorage.setItem(KEY, String(z)); } catch (e) {}
    apply(z);
    return z;
  }
  apply(get());
  window.DaybookZoom = { get: get, set: set };
})();
