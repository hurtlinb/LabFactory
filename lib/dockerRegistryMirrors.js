// Docker Hub pull-through cache(s) configured in the lab VMs' /etc/docker/daemon.json.
// DOCKER_REGISTRY_MIRRORS: comma-separated URLs, e.g. "http://10.16.0.21:30500".
// An http:// mirror must also be declared as an insecure registry (host:port),
// otherwise dockerd refuses it.
export function dockerRegistryMirrors(value = process.env.DOCKER_REGISTRY_MIRRORS) {
  const mirrors = [];
  const insecure = [];
  for (const entry of String(value ?? '').split(',').map(item => item.trim()).filter(Boolean)) {
    let url;
    try {
      url = new URL(entry);
    } catch {
      console.warn(`Ignoring invalid DOCKER_REGISTRY_MIRRORS entry: ${entry}`);
      continue;
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      console.warn(`Ignoring DOCKER_REGISTRY_MIRRORS entry (http(s) URL without credentials expected): ${entry}`);
      continue;
    }
    const normalized = `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
    if (mirrors.includes(normalized)) continue;
    mirrors.push(normalized);
    if (url.protocol === 'http:' && !insecure.includes(url.host)) insecure.push(url.host);
  }
  return { docker_registry_mirrors: mirrors, docker_insecure_registries: insecure };
}
