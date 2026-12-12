// Renderer helpers loaded before renderer.js (classic script globals): error forwarding, lpimg:// URLs, keyed list reconciliation.

// Forward uncaught errors and unhandled rejections to the main-process log (userData/logs/launchpad.log).
(() => {
  const send = (kind, msg, stack) => {
    try { window.api && window.api.logError && window.api.logError({ kind, msg: String(msg).slice(0, 2000), stack: String(stack || '').slice(0, 4000) }); } catch {}
  };
  window.addEventListener('error', (e) => {
    if (e.target && e.target !== window) return; // resource load errors (e.g. images) are expected
    send('error', e.message, (e.error && e.error.stack) || `${e.filename}:${e.lineno}:${e.colno}`);
  }, true);
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason;
    send('unhandledrejection', (r && r.message) || r, r && r.stack);
  });
})();

// Remote art goes through the lpimg:// disk cache (see lib/image-cache.js). Other URLs pass through.
const LP_IMG_HOSTS = /^https:\/\/(cdn\.cloudflare\.steamstatic\.com|shared\.(cloudflare|akamai|fastly)\.steamstatic\.com|steamcdn-a\.akamaihd\.net|cdn\.akamai\.steamstatic\.com|raw\.githubusercontent\.com|user-images\.githubusercontent\.com)\//i;
function lpImg(url) {
  if (!url || typeof url !== 'string') return url;
  const steam = url.match(/^https:\/\/cdn\.cloudflare\.steamstatic\.com\/steam\/apps\/(\d+)\/([\w.\-/]+)$/i);
  if (steam) return `lpimg://steam/${steam[1]}/${steam[2]}`;
  return LP_IMG_HOSTS.test(url) ? `lpimg://img/?u=${encodeURIComponent(url)}` : url;
}

// Keyed list reconciliation: reuses existing nodes whose signature is unchanged, creates the rest,
// and reorders with the fewest DOM moves. Keeps images, scroll position and focus intact.
// Nodes for items not in the list are kept in a cache (detached) so e.g. clearing a search is instant.
const lpListCache = new WeakMap(); // container -> Map(key -> { node, sig })
function lpReconcile(container, items, keyOf, sigOf, create) {
  let cache = lpListCache.get(container);
  if (!cache) lpListCache.set(container, (cache = new Map()));
  const nodes = items.map((it) => {
    const k = keyOf(it);
    const s = sigOf(it);
    let e = cache.get(k);
    if (!e || e.sig !== s) {
      e = { node: create(it), sig: s };
      cache.set(k, e);
    }
    return e.node;
  });
  let ref = container.firstChild;
  for (const n of nodes) {
    if (n === ref) ref = ref.nextSibling;
    else container.insertBefore(n, ref);
  }
  while (ref) { const nx = ref.nextSibling; ref.remove(); ref = nx; }
  return nodes;
}
// Drop cached nodes whose key is no longer in `keys` (call after the data set changes).
function lpPruneCache(container, keys) {
  const cache = lpListCache.get(container);
  if (!cache) return;
  for (const k of cache.keys()) if (!keys.has(k)) cache.delete(k);
}
