import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchRegistryCacheStats, readRegistryCacheHealth, registryCacheStatsUrl, summarizeProxy } from '../lib/registryCache.js';

const fakeFetch = routes => async url => {
  const route = routes[url];
  if (!route) throw new Error('unexpected ' + url);
  if (route instanceof Error) throw route;
  return { ok: (route.status ?? 200) < 400, status: route.status ?? 200, json: async () => route.body };
};

test('stats URL comes from REGISTRY_CACHE_STATS_URL', () => {
  assert.equal(registryCacheStatsUrl({}), null);
  assert.equal(registryCacheStatsUrl({ REGISTRY_CACHE_STATS_URL: ' http://registry-cache-stats:5002/ ' }), 'http://registry-cache-stats:5002');
});

test('proxy counters are summarized, hit ratio on layers', () => {
  assert.deepEqual(summarizeProxy({
    blob: { hits: 3, misses: 1, requests: 4, pulled_bytes: 100, pushed_bytes: 400 },
    manifest: { hits: 0, misses: 2, requests: 2, pulled_bytes: 10, pushed_bytes: 20 }
  }), { requests: 6, hits: 3, misses: 3, layerHitRatio: 0.75, pulledFromHubBytes: 110, servedBytes: 420 });
  assert.equal(summarizeProxy({}).layerHitRatio, null);
});

test('stats: not configured, then images and tags counted', async () => {
  assert.deepEqual(await fetchRegistryCacheStats({ url: null }), { configured: false });
  const stats = await fetchRegistryCacheStats({
    url: 'http://s', refresh: true,
    fetchImpl: fakeFetch({ 'http://s/stats?refresh=1': { body: {
      ok: true, collectedAt: 'now', proxy: {}, storage: { usedBytes: 5 },
      images: [{ repository: 'library/nginx', tags: [{ tag: 'latest' }, { tag: '1.27' }] }, { repository: 'library/alpine', tags: [{ tag: '3.21' }] }]
    } } })
  });
  assert.equal(stats.configured, true);
  assert.equal(stats.imageCount, 2);
  assert.equal(stats.tagCount, 3);
  assert.deepEqual(stats.storage, { usedBytes: 5 });
  await assert.rejects(fetchRegistryCacheStats({ url: 'http://s', fetchImpl: fakeFetch({ 'http://s/stats': { status: 500 } }) }), /HTTP 500/);
});

test('health: none, ok, registry down, service unreachable', async () => {
  assert.deepEqual(await readRegistryCacheHealth({ url: null }), { status: 'none' });
  assert.deepEqual(await readRegistryCacheHealth({ url: 'http://s', fetchImpl: fakeFetch({ 'http://s/healthz': { body: { ok: true } } }) }), { status: 'ok' });
  assert.equal((await readRegistryCacheHealth({ url: 'http://s', fetchImpl: fakeFetch({ 'http://s/healthz': { body: { ok: false } } }) })).status, 'error');
  const down = await readRegistryCacheHealth({ url: 'http://s', fetchImpl: fakeFetch({ 'http://s/healthz': new Error('ECONNREFUSED') }) });
  assert.deepEqual(down, { status: 'error', error: 'ECONNREFUSED' });
});
