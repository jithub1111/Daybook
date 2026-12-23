// Phone zoom: zooms the whole page out or in the way the browser does (the page is laid out wider
// and shown smaller), so everything still fits the screen. Loaded in <head> so the saved zoom is
// used before the first paint.
// Each screen size keeps its own zoom, so a folding phone can use one zoom on the outside screen and
// another when it's open; Daybook switches by itself when you fold or unfold it.
(function () {
  var OLD_KEY = 'daybook.zoom', MIN = 0.6, MAX = 1; // zoom out only: zooming in past 100% would push the page off the sides
  function clamp(z) { z = Math.round((Number(z) || 1) * 100) / 100; return Math.min(MAX, Math.max(MIN, z)); }
  // Phone-sized screens (under 600 wide, like a Fold's outside screen) and bigger ones (like the
  // inside screen or a tablet). Turning the phone sideways doesn't change it.
  function screenKind() {
    var w = Math.min(screen.width || innerWidth, screen.height || innerHeight);
    return w < 600 ? 'small' : 'large';
  }
  var LS = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} },
  };
  var key = function () { return 'daybook.zoom.' + screenKind(); };
  // A zoom saved before screens had their own goes with the screen in use now.
  if (LS.get(OLD_KEY) != null) { if (LS.get(key()) == null) LS.set(key(), LS.get(OLD_KEY)); LS.set(OLD_KEY, null); }
  function get() { var v = LS.get(key()); return v == null ? 1 : clamp(v); }
  function apply(z) {
    var m = document.querySelector('meta[name="viewport"]');
    if (!m) { m = document.createElement('meta'); m.name = 'viewport'; document.head.appendChild(m); }
    var c = 'width=device-width, initial-scale=' + z;
    // Phones zoom in on their own when you tap a box whose text looks small; capping the zoom stops that.
    if (z !== 1) c += ', maximum-scale=' + z;
    m.setAttribute('content', c + ', viewport-fit=cover, interactive-widget=resizes-content');
    window.dispatchEvent(new CustomEvent('daybook-zoom', { detail: z }));
  }
  function set(z) {
    z = clamp(z);
    LS.set(key(), z === 1 ? null : String(z));
    apply(z);
    return z;
  }
  var kind = screenKind();
  apply(get());
  // Folded or unfolded: use that screen's zoom.
  function onScreenChange() { var k = screenKind(); if (k !== kind) { kind = k; apply(get()); } }
  window.addEventListener('resize', onScreenChange);
  if (screen.orientation && screen.orientation.addEventListener) screen.orientation.addEventListener('change', onScreenChange);
  window.DaybookZoom = { get: get, set: set, screenKind: screenKind };
})();
