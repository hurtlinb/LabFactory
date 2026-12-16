// Maximum age of a ready VM (migration 040, user decision 2026-12-16): a ready VM older than
// windows_pool_settings.max_ready_age_days is destroyed and replaced (Windows Server evaluation
// that cannot activate offline). Real PostgreSQL (isolated schema) + simulated Proxmox.
// Enabled by WINDOWS_POOL_TEST_DATABASE_URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createPoolProxmox } from '../lib/windowsPool/proxmox.js';
import { createPoolManager } from '../lib/windowsPool/manager.js';
import { createPoolRequest, reservePoolRequest } from '../lib/windowsPool/reservation.js';
import { fakeProxmox } from './helpers/windowsPoolFakeProxmox.js';

const url = process.env.WINDOWS_POOL_TEST_DATABASE_URL;
const quiet = { error() {}, warn() {}, info() {} };

test('Windows pool: maximum age of a ready VM', { skip: !url }, async t => {
  const { Pool } = await import('pg');
  const schema = 'wpool_maxage_' + randomUUID().replaceAll('-', '');
  const admin = new Pool({ connectionString: url });
  await admin.query('CREATE SCHEMA ' + schema);
  const db = new Pool({ connectionString: url, options: '-c search_path=' + schema, max: 20 });
  try {
    await db.query(`CREATE TABLE vm_templates (id UUID PRIMARY KEY, language TEXT); CREATE TABLE lab_deployments (id UUID PRIMARY KEY, last_job_id TEXT);`);
    for (const file of ['032-windows-pool.sql', '035-windows-pool-replacements.sql', '036-windows-pool-simplified-activation.sql', '037-windows-pool-global-placement.sql',
      '040-windows-pool-max-ready-age.sql', '040-windows-pool-max-ready-age.sql']) { // 040 replayed: idempotent
      await db.query(await fs.readFile(new URL(`../db/migrations/${file}`, import.meta.url), 'utf8'));
    }
    await db.query(`UPDATE windows_pool_settings SET paused = false, node = 'pve-b', storage = 'ceph-pool', max_parallel_preparations = 4`);
    await db.query(`UPDATE windows_pool_operation_limits SET max_active = 4 WHERE category = 'clone'`);
    const tpl = randomUUID();
    await db.query(`INSERT INTO vm_templates VALUES ($1, 'en')`, [tpl]);
    await db.query(`INSERT INTO windows_pool_templates (template_id, enabled, ready_target, max_capacity, max_parallel_preparations, node, storage, source_template_vmid)
                    VALUES ($1, true, 3, 8, 4, 'pve-b', 'ceph-pool', 147)`, [tpl]);
    const px = fakeProxmox({ cloneMs: 20 });
    const manager = createPoolManager({ db, proxmox: createPoolProxmox(px.request, { taskPollMs: 5, guestPollMs: 5 }), holder: 'maxage', log: quiet,
      options: { firstProbeDelayMs: 0, probeIntervalMs: 15, retryBackoffMs: [20, 40], cloneTimeoutMs: 5_000, powerTimeoutMs: 5_000 } });
    const states = async () => Object.fromEntries((await db.query(`SELECT state, COUNT(*)::int AS n FROM windows_pool_vms WHERE state <> 'deleted' GROUP BY 1`)).rows.map(r => [r.state, r.n]));
    const until = async (predicate, timeoutMs = 20_000) => {
      const deadline = Date.now() + timeoutMs;
      while (!(await predicate())) {
        if (Date.now() > deadline) throw new Error('Condition not reached in time: ' + JSON.stringify(await states()));
        await manager.tick(); await sleep(15);
      }
      await manager.drain();
    };
    const readyIds = async () => (await db.query(`SELECT id FROM windows_pool_vms WHERE state = 'ready' ORDER BY id`)).rows.map(r => r.id);
    const age = (ids, days) => db.query(`UPDATE windows_pool_vms SET created_at = NOW() - make_interval(days => $2) WHERE id = ANY($1::uuid[])`, [ids, days]);
    await until(async () => (await states()).ready === 3);

    await t.test('no limit (NULL, default): old ready VMs are kept', async () => {
      await age(await readyIds(), 30);
      await manager.tick(); await manager.drain();
      assert.equal((await states()).ready, 3);
      assert.equal((await db.query(`SELECT COUNT(*)::int AS n FROM windows_pool_vm_events WHERE detail->>'code' = 'MAX_AGE'`)).rows[0].n, 0);
    });

    await t.test('limit set: only the ready VMs older than the limit are replaced', async () => {
      const [young, ...old] = await readyIds();
      await age([young], 2);
      await age(old, 9);
      await db.query('UPDATE windows_pool_settings SET max_ready_age_days = 8');
      await manager.tick(); // until() checks before ticking: the stock is already at 3 ready VMs
      assert.equal((await db.query(`SELECT COUNT(*)::int AS n FROM windows_pool_vms WHERE state <> 'ready' AND id = ANY($1::uuid[])`, [old])).rows[0].n, 2,
        'the two old VMs leave the stock on the first tick');
      await until(async () => { const s = await states(); return s.ready === 3 && !s.deleting && !s.creating && !s.preparing; });
      const now = await readyIds();
      assert.ok(now.includes(young), 'the young VM is kept');
      assert.ok(old.every(id => !now.includes(id)), 'the old VMs are gone');
      const expired = (await db.query(`SELECT pool_vm_id, detail FROM windows_pool_vm_events WHERE detail->>'code' = 'MAX_AGE' ORDER BY pool_vm_id`)).rows;
      assert.deepEqual(expired.map(e => e.pool_vm_id).sort(), [...old].sort());
      assert.equal(expired[0].detail.maxReadyAgeDays, 8);
      assert.deepEqual((await db.query(`SELECT DISTINCT error_code FROM windows_pool_vms WHERE id = ANY($1::uuid[])`, [old])).rows.map(r => r.error_code), ['MAX_AGE']);
      for (const id of old) {
        const vmid = (await db.query('SELECT vmid FROM windows_pool_vms WHERE id = $1', [id])).rows[0].vmid;
        assert.ok(!px.guests.has(vmid), `VM ${vmid} destroyed on the Proxmox side`);
      }
    });

    await t.test('reserved VMs (labs) are never touched; applied even while the pool is suspended', async () => {
      const lab = randomUUID();
      await db.query('INSERT INTO lab_deployments VALUES ($1, NULL)', [lab]);
      const request = await createPoolRequest(db, { deploymentId: lab, kind: 'deploy', demand: [{ templateId: tpl, count: 1 }] });
      assert.equal((await reservePoolRequest(db, request.id)).status, 'reserved');
      await db.query(`UPDATE windows_pool_vms SET created_at = NOW() - interval '20 days' WHERE state IN ('ready', 'reserved')`);
      await db.query('UPDATE windows_pool_settings SET paused = true');
      await manager.tick(); await manager.drain();
      const s = await states();
      assert.equal(s.reserved, 1, 'the VM reserved by a lab stays');
      assert.ok(!s.ready, `expired ready VMs destroyed even while suspended: ${JSON.stringify(s)}`);
    });
  } finally {
    await db.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});
