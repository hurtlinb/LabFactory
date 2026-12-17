import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { promises as fs } from 'node:fs';
import path from 'node:path';

// Uploads are staged without touching the blueprint, then attached by the blueprint save.
// The test dashboard runs without authentication: its staging owner is "anonymous".
test('HTTP staged uploads, attachment on save, legacy resave, individual replacement/removal and blueprint deletion', {
  skip: !process.env.BLUEPRINT_FILES_TEST_API_URL || !process.env.BLUEPRINT_FILES_TEST_STORAGE || !process.env.BLUEPRINT_FILES_TEST_DATABASE_URL
}, async () => {
  const { Pool } = await import('pg');
  const db = new Pool({ connectionString: process.env.BLUEPRINT_FILES_TEST_DATABASE_URL });
  const blueprintId = randomUUID(), courseId = randomUUID(), vmId = randomUUID(), templateId = randomUUID();
  const email = blueprintId + '@example.test';
  const directory = path.join(process.env.BLUEPRINT_FILES_TEST_STORAGE, blueprintId);
  const staging = path.join(process.env.BLUEPRINT_FILES_TEST_STORAGE, 'staging', createHash('sha256').update('anonymous').digest('hex'));
  const base = '/api/blueprints/' + blueprintId;
  const api = async (url, options = {}) => {
    const response = await fetch(process.env.BLUEPRINT_FILES_TEST_API_URL + url, options);
    return { status: response.status, body: await response.json() };
  };
  const stage = (name, body, headers = {}) => api('/api/blueprint-files/staging?' + new URLSearchParams({ name, directory: '/opt/lab/test' }), {
    method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', ...headers }, body, ...(body instanceof Readable ? { duplex: 'half' } : {})
  });
  try {
    await db.query('INSERT INTO teachers(email) VALUES ($1)', [email]);
    await db.query('INSERT INTO courses(id,course_number) VALUES ($1,$2)', [courseId, Math.floor(Math.random() * 1000000000)]);
    await db.query("INSERT INTO vm_templates(id,name,proxmox_template_vmid,os_type) VALUES ($1,$2,9002,'ubuntu')", [templateId, templateId]);
    await db.query("INSERT INTO lab_blueprints(id,name,course_id,windows_admin_password,teacher_email) VALUES ($1,'Upload test',$2,'Test-Password-123!',$3)", [blueprintId, courseId, email]);
    await db.query("INSERT INTO lab_blueprint_vms(id,blueprint_id,template_id,name) VALUES ($1,$2,$3,'linux-test')", [vmId, blueprintId, templateId]);
    const chunk = Buffer.alloc(1024 * 1024, 0xa5);
    async function* chunks() { for (let i = 0; i < 300; i++) yield chunk; }
    let result = await stage('large-test.bin', Readable.from(chunks()), { 'Content-Length': String(300 * 1024 * 1024) });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const first = result.body;
    assert.equal(first.size, 300 * 1024 * 1024);
    assert.equal((await fs.stat(path.join(staging, first.id))).size, first.size);
    let blueprint = (await api(base)).body;
    assert.deepEqual(blueprint.vms[0].config.fileUploads ?? [], [], 'staging an upload does not touch the blueprint');
    await assert.rejects(fs.access(path.join(directory, first.id)), { code: 'ENOENT' });

    const payload = { name: blueprint.name, courseId, windowsAdminPassword: blueprint.windowsAdminPassword,
      vms: [{ id: vmId, templateId, name: 'linux-test', config: { fileUploads: [first] } }] };
    const save = () => api(base, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    result = await save();
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(result.body.vms[0].config.fileUploads.map(file => file.id), [first.id]);
    assert.equal((await fs.stat(path.join(directory, first.id))).size, first.size, 'the save attaches the staged file');
    await assert.rejects(fs.access(path.join(staging, first.id)), { code: 'ENOENT' });

    // Simulate a blueprint created before multi-file support.
    await db.query('UPDATE lab_blueprint_vms SET config = $2 WHERE id = $1', [vmId, { fileUpload: first }]);
    blueprint = (await api(base)).body;
    assert.equal(JSON.stringify(blueprint).includes('contentBase64'), false);
    payload.vms[0].config = { fileUpload: first };
    result = await save();
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(result.body.vms[0].config.fileUploads.map(file => file.id), [first.id]);
    assert.equal(result.body.vms[0].config.fileUpload, undefined);

    const added = await Promise.all([stage('another.bin', 'another file'), stage('another.bin', 'another file')]);
    added.forEach(response => assert.equal(response.status, 200, JSON.stringify(response.body)));
    payload.vms[0].config = { fileUploads: [first, { ...added[0].body, directory: '/opt/second' }, { ...added[1].body, directory: '/opt/third' }] };
    assert.equal((await save()).status, 200);
    let files = (await api(base)).body.vms[0].config.fileUploads;
    assert.equal(files.length, 3);
    const inventory = await api('/api/maintenance/files');
    assert.equal(inventory.status, 200);
    const storedFiles = inventory.body.files.filter(file => file.blueprintId === blueprintId);
    assert.equal(storedFiles.length, 3);
    assert.equal(storedFiles.reduce((sum, file) => sum + file.size, 0), 300 * 1024 * 1024 + 24);
    assert.ok(storedFiles.every(file => file.blueprintName === 'Upload test'));
    assert.ok(inventory.body.availableBytes > 0);

    payload.vms[0].config = { fileUploads: [...files, { ...first, id: randomUUID() }] };
    assert.equal((await save()).status, 400, 'a reference to an unknown upload is refused');

    result = await stage('large-test.bin', Buffer.from([0, 255, 128, 10]));
    assert.equal(result.status, 200, JSON.stringify(result.body));
    const replacement = result.body;
    payload.vms[0].config = { fileUploads: files.map(file => file.id === first.id ? replacement : file) };
    assert.equal((await save()).status, 200);
    await assert.rejects(fs.access(path.join(directory, first.id)), { code: 'ENOENT' });
    assert.deepEqual(await fs.readFile(path.join(directory, replacement.id)), Buffer.from([0, 255, 128, 10]));
    payload.vms[0].config.fileUploads = payload.vms[0].config.fileUploads.filter(file => file.id !== replacement.id);
    assert.equal((await save()).status, 200);
    await assert.rejects(fs.access(path.join(directory, replacement.id)), { code: 'ENOENT' });
    for (const response of added) await fs.access(path.join(directory, response.body.id));
    files = (await api(base)).body.vms[0].config.fileUploads;
    assert.equal(files.length, 2);

    result = await stage('delete-with-blueprint.bin', 'delete with blueprint');
    payload.vms[0].config.fileUploads = [...files, result.body];
    assert.equal((await save()).status, 200);
    assert.equal((await api(base, { method: 'DELETE' })).status, 200);
    await assert.rejects(fs.access(directory), { code: 'ENOENT' });
  } finally {
    await api(base, { method: 'DELETE' });
    await db.query('DELETE FROM lab_blueprints WHERE id = $1', [blueprintId]);
    await db.query('DELETE FROM vm_templates WHERE id = $1', [templateId]);
    await db.query('DELETE FROM courses WHERE id = $1', [courseId]);
    await db.query('DELETE FROM teachers WHERE email = $1', [email]);
    await db.end();
  }
});
