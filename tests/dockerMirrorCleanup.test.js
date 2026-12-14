// The Docker Hub cache is only used during the customization, then removed from the lab VMs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runCustomization, DOCKER_MIRROR_CLEANUP_STEP } from '../lib/runCustomization.js';

const jobMock = () => ({ data: { readinessFailedVmids: [] }, async updateData(data) { this.data = structuredClone(data); }, async updateProgress() {} });
const block = { id: 'b1', name: 'Pull images', yaml: '- name: noop\n  ansible.builtin.debug:\n    msg: ok\n' };

async function customize(t, { linuxTargets, mirrors = ['http://cache:30500'], failOn = () => false, job = jobMock() }) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'mirror-cleanup-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const events = [];
  const runCommand = async (_command, args) => {
    const host = args[args.indexOf('--limit') + 1];
    const label = `${host}:${args.includes('--tags') ? args[args.indexOf('--tags') + 1] : 'linux'}`;
    events.push(label);
    if (failOn(label)) throw Object.assign(new Error('FAILED ' + label), { stdout: 'FAILED ' + label });
  };
  const runTaskBlock = async ({ target, syntaxOnly }) => {
    if (!syntaxOnly) events.push(`task:${target.vmid}`);
    if (!syntaxOnly && failOn(`task:${target.vmid}`)) throw new Error('task failed');
    return { output: 'ok' };
  };
  const result = runCustomization({
    job, windowsTargets: [], linuxTargets, directory, inventoryPath: 'inventory.yml',
    extraVars: { linux_default_username: 'u', docker_registry_mirrors: mirrors, docker_insecure_registries: [] },
    ansibleDir: 'ansible', runCommand, reconnect: async () => {}, buildProbeInventory: () => '', probePlaybook: '', runTaskBlock
  });
  return { events, result, job };
}

const lin = (vmid, extra = {}) => ({ vmid, name: 'L' + vmid, installDocker: true, ...extra });

test('cache removed after the custom tasks, only on VMs that install Docker', async t => {
  const { events, result, job } = await customize(t, {
    linuxTargets: [lin(1, { ansibleTasks: [block] }), lin(2, { installDocker: false })]
  });
  await result;
  assert.ok(events.indexOf('linux_vm_1:docker_mirror_cleanup') > events.indexOf('task:1'), 'after the custom tasks');
  assert.ok(!events.includes('linux_vm_2:docker_mirror_cleanup'), 'not on a VM without Docker');
  assert.ok(job.data.customizationResults[1].completedSteps.includes(DOCKER_MIRROR_CLEANUP_STEP));
  assert.equal(job.data.customizationResults[1].status, 'succeeded');
});

test('no cleanup when no cache is configured', async t => {
  const { events, result } = await customize(t, { linuxTargets: [lin(1)], mirrors: [] });
  await result;
  assert.deepEqual(events, ['linux_vm_1:linux']);
});

test('cache removed even when a custom task failed; a failed cleanup fails the VM', async t => {
  const failed = await customize(t, { linuxTargets: [lin(1, { ansibleTasks: [block] })], failOn: label => label === 'task:1' });
  await assert.rejects(failed.result, /task failed/);
  assert.ok(failed.events.includes('linux_vm_1:docker_mirror_cleanup'));

  const cleanupFailed = await customize(t, { linuxTargets: [lin(1)], failOn: label => label.endsWith(':docker_mirror_cleanup') });
  await assert.rejects(cleanupFailed.result, /FAILED linux_vm_1:docker_mirror_cleanup/);
  assert.equal(cleanupFailed.job.data.customizationResults[1].status, 'failed');
});

test('resume: the cleanup is not run twice', async t => {
  const job = jobMock();
  job.data.customizationResults = { 1: { vmid: 1, name: 'L1', status: 'succeeded', completedSteps: ['linux', DOCKER_MIRROR_CLEANUP_STEP] } };
  const { events, result } = await customize(t, { linuxTargets: [lin(1)], job });
  await result;
  assert.deepEqual(events, []);
});
