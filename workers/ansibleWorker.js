import { finishDeploymentDuration, safelyRecordDuration } from '../lib/deploymentDurations.js';
import { runReadinessCommand } from '../lib/readinessConcurrency.js';
import { activeAnsibleTasks, guestPasswordFor } from '../lib/ansibleTasks.js';
import { acquireJobLocks, recoverDeploymentJobs, workerConcurrency } from '../lib/jobConcurrency.js';
import { runAnsibleTaskBlock } from '../lib/runAnsibleTasks.js';
import { dockerRegistryMirrors } from '../lib/dockerRegistryMirrors.js';
import { getFileUploads, resolveFileUpload } from '../lib/blueprintFiles.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { DelayedError, Queue, Worker } from 'bullmq';
import { Pool } from 'pg';
import { promises as fs } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { runCommand } from '../lib/runCommand.js';
import { runCustomization, createLocalLimiter, customizationConcurrency } from '../lib/runCustomization.js';
import { createLeaseLimiter } from '../lib/windowsPool/leases.js';
import { hostname as osHostname } from 'node:os';
import { commandFailure, isTransientConnectionError } from '../lib/customizationRecovery.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Customization Ansible commands (lot P4d): global 'customize' budget shared by every
// worker replica and every lab (windows_pool_operation_limits), instead of 5 per lab hardcoded.
// Local fallback (CUSTOMIZATION_CONCURRENCY, default 5) if the migration is not applied.
let customizationLimiterInstance = null;
const customizationLimiter = fn => {
  customizationLimiterInstance ??= createLeaseLimiter({
    pool: dbPool, category: 'customize', holder: `${osHostname()}:${process.pid}`,
    fallback: createLocalLimiter(customizationConcurrency(process.env.CUSTOMIZATION_CONCURRENCY))
  });
  return customizationLimiterInstance(fn);
};
const ansibleDir = path.resolve(__dirname, '../ansible');
const isWindowsOsType = osType => ['windows11', 'windows-server'].includes(String(osType ?? '').trim());
const isLinuxOsType = osType => !isWindowsOsType(osType);
const getWindowsAdminUsername = language =>
  (String(language ?? '').trim().toLowerCase() === 'fr' ? 'Administrateur' : 'Administrator');
const dbPool = new Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgresql://labfactory:labfactory@localhost:5432/labfactory'
});

const WINDOWS_RECONNECT_WAIT_TIMEOUT_MS = 30 * 60 * 1000;
const WINDOWS_RECONNECT_ATTEMPT_TIMEOUT_SECONDS = 45;
const RECONNECT_RETRY_BACKOFF_STEPS = [
  { afterMs: 0, delayMs: 5000 },
  { afterMs: 60 * 1000, delayMs: 15000 },
  { afterMs: 5 * 60 * 1000, delayMs: 30000 }
];
const computeReconnectRetryDelayMs = elapsedMs => {
  let delayMs = RECONNECT_RETRY_BACKOFF_STEPS[0].delayMs;
  for (const step of RECONNECT_RETRY_BACKOFF_STEPS) {
    if (elapsedMs >= step.afterMs) {
      delayMs = step.delayMs;
    }
  }
  return delayMs;
};

const windowsReconnectCheckPlaybook = `- name: Wait for Windows guests to reconnect after reboot
  hosts: windows_reconnect_targets
  gather_facts: false
  tasks:
    - name: Ping WinRM
      ansible.windows.win_ping:
`;

const buildWindowsReconnectInventory = (target, password) => `all:
  children:
    windows_reconnect_targets:
      hosts:
        vm_${target.vmid}:
          ansible_host: ${JSON.stringify(target.ipAddress)}
          ansible_user: ${JSON.stringify(String(target.windowsAdminUsername ?? '').trim() || getWindowsAdminUsername(target.language))}
          ansible_password: ${JSON.stringify(password)}
          ansible_connection: winrm
          ansible_port: 5986
          ansible_winrm_scheme: https
          ansible_winrm_transport: basic
          ansible_winrm_server_cert_validation: ignore
          ansible_winrm_operation_timeout_sec: 8
          ansible_winrm_read_timeout_sec: 12
`;

// Each Windows VM gets its own independent ansible-playbook invocation, retried on its own
// schedule — no shared process, round, or timeout window with any other VM. A slow or hanging
// Attempts share a worker-wide concurrency limit; retry backoff holds no slot.
const waitForWindowsHostReconnect = async ({ target, password, signal }) => {
  const startedAt = Date.now();
  let lastError = null;

  while (Date.now() - startedAt < WINDOWS_RECONNECT_WAIT_TIMEOUT_MS) {
    if (signal?.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new Error('Windows reconnect wait aborted');
    }

    const attemptDir = path.join(tmpdir(), `labfactory-windows-reconnect-${target.vmid}-${process.pid}-${Date.now()}`);
    await fs.mkdir(attemptDir, { recursive: true });
    const inventoryPath = path.join(attemptDir, 'inventory.yml');
    const playbookPath = path.join(attemptDir, 'playbook.yml');

    try {
      await fs.writeFile(inventoryPath, buildWindowsReconnectInventory(target, password), { encoding: 'utf8', mode: 0o600 });
      await fs.writeFile(playbookPath, windowsReconnectCheckPlaybook, 'utf8');

      await runReadinessCommand(
        'timeout',
        [`${WINDOWS_RECONNECT_ATTEMPT_TIMEOUT_SECONDS}s`, 'ansible-playbook', '--inventory', inventoryPath, playbookPath],
        { cwd: ansibleDir, env: { ...process.env }, signal }
      );
      return;
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code !== 124 && !isTransientConnectionError(commandFailure(error))) throw new Error(commandFailure(error));
      lastError = error;
    } finally {
      await fs.rm(attemptDir, { recursive: true, force: true });
    }

    await delay(computeReconnectRetryDelayMs(Date.now() - startedAt), undefined, { signal });
  }

  throw new Error(
    `Timed out waiting for Windows guest ${target.name} to reconnect after reboot${lastError ? `: ${commandFailure(lastError)}` : ''}`
  );
};

export const ansibleQueueName = 'ansible-workflows';

const updateDeploymentStatus = async (deploymentId, status, details = {}) => {
  if (!deploymentId) return false;
  const expectedRunId = details.runId == null ? null : String(details.runId);
  const result = await dbPool.query(
    `UPDATE lab_deployments
     SET
       status = $2,
       last_action = $3,
       last_job_id = $4,
       last_run_id = $5,
       updated_at = NOW()
     WHERE id = $1
       AND ($6::text IS NULL OR last_run_id = $6)
     RETURNING id`,
    [deploymentId, status, details.action ?? 'customize', details.jobId ?? null, details.runId ?? null, expectedRunId]
  );
  return result.rowCount > 0;
};

const safeUpdateDeploymentStatus = async (deploymentId, status, details = {}) => {
  try {
    const updated = await updateDeploymentStatus(deploymentId, status, details);
    if (!updated && deploymentId) {
      console.warn(
        `Skipping stale deployment status update to ${status} for ${deploymentId} (runId=${details.runId ?? 'n/a'})`
      );
    }
    return updated;
  } catch (error) {
    console.error(`Unable to update deployment status to ${status} for ${deploymentId}`, error);
    return false;
  }
};

const buildWindowsInventoryHosts = ({ windowsAdminPassword, timezoneTargets, allTargets = [] }) => {
  const hosts = timezoneTargets
    .map((target, index) => {
      const hostName = `vm_${index + 1}`;
      const windowsAdminUsername =
        String(target.windowsAdminUsername ?? '').trim() || getWindowsAdminUsername(target.language);
      const lines = [
        `        ${hostName}:`,
        `          ansible_host: ${target.ipAddress}`,
        `          ansible_user: ${JSON.stringify(windowsAdminUsername)}`,
        `          ansible_password: ${JSON.stringify(guestPasswordFor(target, windowsAdminPassword))}`,
        '          ansible_connection: winrm',
        '          ansible_port: 5986',
        '          ansible_winrm_scheme: https',
        '          ansible_winrm_transport: basic',
        '          ansible_winrm_server_cert_validation: ignore',
        `          target_vm_name: ${JSON.stringify(target.name ?? hostName)}`
      ];
      if (target.stagedFileUploads) {
        lines.push(`          file_uploads: ${JSON.stringify(target.stagedFileUploads)}`);
      }
      if (String(target.timezone ?? '').trim()) {
        lines.push(`          target_timezone: ${JSON.stringify(target.timezone)}`);
      }
      if (String(target.hostname ?? '').trim()) {
        lines.push(`          target_hostname: ${JSON.stringify(target.hostname)}`);
      }
      if (target.secondDiskSizeGb) {
        lines.push(`          second_disk_size_gb: ${Number(target.secondDiskSizeGb)}`);
        lines.push(`          second_disk_configure: ${Boolean(target.secondDiskConfigure)}`);
      }
      if (String(target.domainRole ?? '').trim()) {
        lines.push(`          domain_role: ${JSON.stringify(target.domainRole)}`);
      }
      if (String(target.domainName ?? '').trim()) {
        lines.push(`          domain_name: ${JSON.stringify(target.domainName)}`);
      }
      if (target.domainRole === 'member' && target.domainName && target.ipAddress) {
        const subnet = target.ipAddress.split('.').slice(0, 3).join('.');
        const dc = allTargets.find(t =>
          t.domainRole === 'controller' &&
          t.domainName === target.domainName &&
          t.ipAddress?.startsWith(subnet + '.')
        );
        if (dc?.ipAddress) {
          lines.push(`          domain_controller_ip: ${JSON.stringify(dc.ipAddress)}`);
          const dcAdminUsername = String(dc.windowsAdminUsername ?? '').trim() || getWindowsAdminUsername(dc.language);
          lines.push(`          domain_admin_username: ${JSON.stringify(dcAdminUsername)}`);
        }
      }
      return lines.join('\n');
    })
    .join('\n');

  return `    windows_timezone_targets:
      hosts:
${hosts}`;
};

const buildLinuxInventoryHosts = ({ linuxUser, linuxPassword, timezoneTargets }) => {
  const hosts = timezoneTargets
    .map((target, index) => {
      const hostName = `linux_vm_${index + 1}`;
      const lines = [
        `        ${hostName}:`,
        `          ansible_host: ${target.ipAddress}`,
        `          ansible_user: ${JSON.stringify(linuxUser)}`,
        '          ansible_connection: ssh',
        '          ansible_ssh_common_args: "-o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null"',
        '          ansible_become: true',
        `          ansible_password: ${JSON.stringify(guestPasswordFor(target, linuxPassword))}`,
        `          ansible_become_password: ${JSON.stringify(guestPasswordFor(target, linuxPassword))}`,
        `          target_vm_name: ${JSON.stringify(target.name ?? hostName)}`
      ];
      if (target.stagedFileUploads) {
        lines.push(`          file_uploads: ${JSON.stringify(target.stagedFileUploads)}`);
      }
      if (String(target.timezone ?? '').trim()) {
        lines.push(`          target_timezone: ${JSON.stringify(target.timezone)}`);
      }
      if (String(target.hostname ?? '').trim()) {
        lines.push(`          target_hostname: ${JSON.stringify(target.hostname)}`);
      }
      if (target.installDocker) {
        lines.push(`          install_docker: true`);
      }
      if (target.secondDiskSizeGb) {
        lines.push(`          second_disk_size_gb: ${Number(target.secondDiskSizeGb)}`);
        lines.push(`          second_disk_configure: ${Boolean(target.secondDiskConfigure)}`);
      }
      return lines.join('\n');
    })
    .join('\n');

  return `    linux_timezone_targets:
      hosts:
${hosts}`;
};

export function startAnsibleWorker(connection) {
  const activeAbortControllers = new Map();
  const ansibleQueue = new Queue(ansibleQueueName, { connection });

  const worker = new Worker(
    ansibleQueueName,
    async (job, token) => {
      const abortController = new AbortController();
      activeAbortControllers.set(String(job.id), abortController);
      const deploymentLabel = job.data.deploymentNumber ? `#${job.data.deploymentNumber}` : String(job.data.deploymentId ?? job.id);
      const blueprintWindowsAdminPassword = String(job.data?.blueprint?.windowsAdminPassword ?? '').trim() || null;
      const extraVars = {
        lab_instance_id: job.data.labInstanceId ?? 'lab-demo',
        deployment_id: job.data.deploymentId ?? null,
        run_id: job.data.runId,
        terraform_status: 'apply-complete',
        timezone_targets: Array.isArray(job.data.timezoneTargets) ? job.data.timezoneTargets : [],
        linux_default_username: String(job.data.linuxDefaultUsername ?? '').trim() || 'ubuntu',
        windows_admin_password: String(job.data.windowsAdminPassword ?? '').trim() || null,
        ...dockerRegistryMirrors()
      };

      let fileStagingDirectory;
      let lease;
      try {
        if (job.name === 'validate-ansible-tasks') {
          if (Date.now() > job.data.expiresAt) throw new Error('Validation expired; please validate again');
          const result = await runAnsibleTaskBlock({ block: job.data.block, syntaxOnly: true, signal: abortController.signal });
          return { valid: true, image: result.image, message: 'Ansible syntax valid. Runtime prerequisites are not checked.' };
        }
        lease = await acquireJobLocks(dbPool, job, token, abortController);
        lease.assertHeld();
        console.log(`Ansible job ${job.id} started for deployment ${deploymentLabel} (customize)`);
        if (extraVars.windows_admin_password !== blueprintWindowsAdminPassword) {
          throw new Error('Ansible customization password does not match blueprint windowsAdminPassword');
        }
        const windowsTimezoneTargets = extraVars.timezone_targets.filter(
          target =>
            target &&
            target.ipAddress &&
            (activeAnsibleTasks(target).length || getFileUploads(target).length || target.timezone || target.hostname || target.domainRole || (target.secondDiskSizeGb && target.secondDiskConfigure)) &&
            ['windows11', 'windows-server'].includes(String(target.osType ?? ''))
        );
        const linuxTimezoneTargets = extraVars.timezone_targets.filter(
          target =>
            target &&
            target.ipAddress &&
            (activeAnsibleTasks(target).length || getFileUploads(target).length || target.timezone || target.hostname || target.installDocker || (target.secondDiskSizeGb && target.secondDiskConfigure)) &&
            isLinuxOsType(target.osType)
        );
        if (!windowsTimezoneTargets.length && !linuxTimezoneTargets.length) {
          await safeUpdateDeploymentStatus(job.data.deploymentId, 'deployed', {
            action: 'customize',
            jobId: String(job.id),
            runId: job.data.runId
          });
          return { status: 'ansible-skipped' };
        }

        fileStagingDirectory = await fs.mkdtemp(path.join(tmpdir(), 'labfactory-files-'));
        for (const target of [...windowsTimezoneTargets, ...linuxTimezoneTargets]) {
          target.stagedFileUploads = [];
          for (const file of getFileUploads(target)) {
            target.stagedFileUploads.push(await resolveFileUpload(dbPool, job.data.deploymentId, file, target.osType));
          }
        }
        const inventoryPath = path.join(fileStagingDirectory, 'inventory.yml');
        const inventoryParts = [];

        if (windowsTimezoneTargets.length) {
          if (windowsTimezoneTargets.some(target => !guestPasswordFor(target, extraVars.windows_admin_password).trim())) {
            throw new Error('windows_admin_password is required for Windows timezone customization');
          }
          inventoryParts.push(
            buildWindowsInventoryHosts({
              windowsAdminPassword: extraVars.windows_admin_password,
              timezoneTargets: windowsTimezoneTargets,
              allTargets: extraVars.timezone_targets
            })
          );
        }

        if (linuxTimezoneTargets.length) {
          const linuxUser = extraVars.linux_default_username;
          const linuxPassword = extraVars.windows_admin_password;

          if (!linuxUser) {
            throw new Error('linux_default_username is required for Linux guest customization');
          }
          if (linuxTimezoneTargets.some(target => !guestPasswordFor(target, linuxPassword).trim())) {
            throw new Error('A lab password is required for Linux guest customization');
          }

          inventoryParts.push(
            buildLinuxInventoryHosts({
              linuxUser,
              linuxPassword,
              timezoneTargets: linuxTimezoneTargets
            })
          );
        }

        await fs.writeFile(
          inventoryPath,
          `all:\n  children:\n${inventoryParts.join('\n')}\n`,
          { encoding: 'utf8', mode: 0o600 }
        );

        const statusClaimed = await safeUpdateDeploymentStatus(job.data.deploymentId, 'customizing', {
          action: 'customize',
          jobId: String(job.id),
          runId: job.data.runId
        });
        if (!statusClaimed) {
          await fs.rm(inventoryPath, { force: true });
          console.log(`Skipping stale Ansible job ${job.id} for deployment ${deploymentLabel} (customize)`);
          return { status: 'stale-job-skipped' };
        }

        await runCustomization({
          job, windowsTargets: windowsTimezoneTargets, linuxTargets: linuxTimezoneTargets,
          directory: fileStagingDirectory, inventoryPath, extraVars, ansibleDir, runCommand,
          reconnect: waitForWindowsHostReconnect, buildProbeInventory: buildWindowsReconnectInventory,
          probePlaybook: windowsReconnectCheckPlaybook, signal: abortController.signal,
          limit: customizationLimiter
        });

        lease.assertHeld();
        await safeUpdateDeploymentStatus(job.data.deploymentId, 'deployed', {
          action: 'customize',
          jobId: String(job.id),
          runId: job.data.runId
        });

        await safelyRecordDuration(finishDeploymentDuration, dbPool, job);
        console.log(`Ansible job ${job.id} finished for deployment ${deploymentLabel} (customize)`);
        return { status: 'ansible-done' };
      } catch (error) {
        if (error instanceof DelayedError) throw error;
        console.error(`Ansible job ${job.id} failed for deployment ${deploymentLabel} (customize)`, error);
        if (job.data.deploymentId) await safeUpdateDeploymentStatus(job.data.deploymentId, 'failed', {
          action: 'customize',
          jobId: String(job.id),
          runId: job.data.runId
        });
        if (job.name === 'validate-ansible-tasks') throw new Error(commandFailure(error));
        throw error;
      } finally {
        activeAbortControllers.delete(String(job.id));
        try {
          if (fileStagingDirectory) await fs.rm(fileStagingDirectory, { recursive: true, force: true });
        } finally { await lease?.release(); }
      }
    },
    // Arbitrary task blocks must not be replayed automatically after a lost worker lock.
    { connection, concurrency: workerConcurrency(process.env.ANSIBLE_JOB_CONCURRENCY, 2), maxStalledCount: 0 }
  );

  worker.on('stalled', async (jobId) => {
    try {
      const stalledJob = await ansibleQueue.getJob(jobId);
      const deploymentId = stalledJob?.data?.deploymentId;
      if (deploymentId) {
        await safeUpdateDeploymentStatus(deploymentId, 'failed', {
          action: 'customize',
          jobId: String(jobId),
          runId: stalledJob?.data?.runId
        });
        console.warn(`[stalled] Ansible job ${jobId} → deployment ${deploymentId} marqué failed`);
      }
    } catch (err) {
      console.error(`[stalled] Impossible de traiter le job stalled ${jobId}:`, err);
    }
  });

  worker.cancelActiveJobs = async () => {
    for (const controller of activeAbortControllers.values()) {
      controller.abort(new Error('Job cancelled from dashboard clear history action'));
    }
  };

  return worker;
}

export async function resetStalledAnsibleDeployments(connection) {
  const queue = new Queue(ansibleQueueName, { connection });
  try {
    const count = await recoverDeploymentJobs(dbPool, queue, ['customizing'], 'customize');
    if (count) console.log(`[startup] Recovered ${count} abandoned deployment(s)`);
  } catch (error) {
    console.error('[startup] Unable to recover abandoned deployments:', error);
  } finally { await queue.close(); }
}
