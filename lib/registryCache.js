// Docker Hub pull-through cache (Maintenance page and sidebar indicator).
// REGISTRY_CACHE_STATS_URL: read-only stats service of the cache, reachable from the
// cluster only (e.g. http://registry-cache-stats:5002). Unset = no cache section.

export function registryCacheStatsUrl(env = process.env) {
  return String(env.REGISTRY_CACHE_STATS_URL ?? '').trim().replace(/\/+$/, '') || null;
}

async function getJson(url, { fetchImpl = fetch, timeoutMs }) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error(`Docker cache stats: HTTP ${response.status}`);
  return response.json();
}

// Counters of the registry since its last start: requests answered from the cache (hits)
// or fetched from Docker Hub (misses), bytes downloaded from Docker Hub and served to the VMs.
export function summarizeProxy(proxy = {}) {
  const counter = (type, name) => Number(proxy?.[type]?.[name]) || 0;
  const total = name => counter('blob', name) + counter('manifest', name);
  const blobLookups = counter('blob', 'hits') + counter('blob', 'misses');
  return {
    requests: total('requests'),
    hits: total('hits'),
    misses: total('misses'),
    // Ratio on image layers: the data that counts for bandwidth.
    layerHitRatio: blobLookups ? counter('blob', 'hits') / blobLookups : null,
    pulledFromHubBytes: total('pulled_bytes'),
    servedBytes: total('pushed_bytes')
  };
}

export async function fetchRegistryCacheStats({ url = registryCacheStatsUrl(), refresh = false, fetchImpl, timeoutMs = 15000 } = {}) {
  if (!url) return { configured: false };
  const stats = await getJson(`${url}/stats${refresh ? '?refresh=1' : ''}`, { fetchImpl, timeoutMs });
  const images = Array.isArray(stats.images) ? stats.images : [];
  return {
    configured: true,
    ok: Boolean(stats.ok),
    collectedAt: stats.collectedAt ?? null,
    proxy: summarizeProxy(stats.proxy),
    storage: stats.storage ?? {},
    imageCount: images.length,
    tagCount: images.reduce((count, image) => count + (image.tags?.length ?? 0), 0),
    images
  };
}

// Sidebar indicator: none (not configured), ok, or error with the reason.
export async function readRegistryCacheHealth({ url = registryCacheStatsUrl(), fetchImpl, timeoutMs = 2500 } = {}) {
  if (!url) return { status: 'none' };
  try {
    const health = await getJson(`${url}/healthz`, { fetchImpl, timeoutMs });
    return health.ok ? { status: 'ok' } : { status: 'error', error: 'The Docker cache registry does not respond' };
  } catch (error) {
    return { status: 'error', error: error?.name === 'TimeoutError' ? 'Docker cache stats service timed out' : (error?.message || 'Docker cache unreachable') };
  }
}
