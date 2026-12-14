import test from 'node:test';
import assert from 'node:assert/strict';
import { dockerRegistryMirrors } from '../lib/dockerRegistryMirrors.js';

test('no mirror configured gives empty lists', () => {
  assert.deepEqual(dockerRegistryMirrors(undefined), { docker_registry_mirrors: [], docker_insecure_registries: [] });
  assert.deepEqual(dockerRegistryMirrors('  , '), { docker_registry_mirrors: [], docker_insecure_registries: [] });
});

test('http mirrors are also declared as insecure registries', () => {
  assert.deepEqual(dockerRegistryMirrors(' http://10.16.0.21:30500/ , https://mirror.gcr.io '), {
    docker_registry_mirrors: ['http://10.16.0.21:30500', 'https://mirror.gcr.io'],
    docker_insecure_registries: ['10.16.0.21:30500']
  });
});

test('invalid, duplicate or credential-carrying entries are ignored', () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.deepEqual(dockerRegistryMirrors('not a url,ftp://x,https://u:p@host,https://host,https://host/'), {
      docker_registry_mirrors: ['https://host'],
      docker_insecure_registries: []
    });
  } finally {
    console.warn = warn;
  }
});
