import 'dotenv/config';
import { transferDeploymentMetadata } from '../lib/deploymentOwner.js';
import { importHistoricalDeploymentDurations } from '../lib/deploymentDurations.js';
import { getVmSnapshot, startVmSnapshotAction, getVmSnapshotTask } from '../lib/vmSnapshots.js';
import { getAnsibleTasks, activeAnsibleTasks, validateTaskBlock, collectionCatalog, parseTaskYaml } from '../lib/ansibleTasks.js';
import { INSUFFICIENT_STORAGE_MESSAGE, isInsufficientStorageError, getBlueprintFileStorage, getFileUploads, validateFileUpload, persistFileUpload, receiveBlueprintFile, lockBlueprintFiles, cleanupBlueprintFiles, cleanupOrphanedBlueprintFiles, maxBlueprintFileBytes, blueprintFileDirectory } from '../lib/blueprintFiles.js';
import express from 'express';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createClient } from 'redis';
import { Pool } from 'pg';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { redisConnectionOptions } from '../config/redis.js';
import { initializeOidcAuth } from './auth.js';
import {
  sanitizeSettingsInput,
  defaultTerraformSettings,
  readTerraformEnvSettings,
  assertRequiredTerraformEnvSettings
} from '../lib/terraformSettings.js';
import { fetchActiveAssignments, overlayAssignments, purgeDeploymentPoolRecords } from '../lib/windowsPool/deployment.js';
import {
  PoolAdminError, getPoolOverview, getVmTimeline, updatePoolSettings, setTemplatePool,
  syncTemplateModel, purgeTemplatePoolHistory, updateOperationLimit, destroyQuarantinedVm, cancelDeploymentPoolRequests
} from '../lib/windowsPool/admin.js';
import { createHttpRequest, createPoolProxmox, templateDiskStorage } from '../lib/windowsPool/proxmox.js';
import { ownershipMarker } from '../lib/windowsPool/vmidAllocator.js';
import { activeAnnouncement, readAnnouncement, validateAnnouncement, writeAnnouncement } from '../lib/siteAnnouncement.js';
import { fetchRegistryCacheStats, readRegistryCacheHealth } from '../lib/registryCache.js';
import { readLabUsageSettings, recordLabUse, runningSinceFromResources, validateLabUsageSettings, writeLabUsageSettings } from '../lib/labUsage.js';

const require = createRequire(import.meta.url);
const { Queue, QueueEvents } = require('bullmq');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageJson = require(path.resolve(__dirname, '../package.json'));

const app = express();
const port = Number(process.env.PORT || 3000);
const connection = redisConnectionOptions();
const queueNames = {
  terraform: 'terraform-workflows',
  ansible: 'ansible-workflows'
};
const queues = Object.fromEntries(
  Object.entries(queueNames).map(([key, name]) => [key, new Queue(name, { connection })])
);
const queueRetention = {
  removeOnComplete: 50,
  removeOnFail: 50
};

const redisClient = createClient({
  disableOfflineQueue: true,
  socket: { host: connection.host, port: connection.port },
  password: connection.password
});
redisClient.on('error', error => console.error('Dashboard Redis connection error', error.message));

const dbPool = new Pool({
  connectionString: process.env.DATABASE_URL ?? 'postgresql://labfactory:labfactory@localhost:5432/labfactory'
});

const settingsDir = path.resolve(__dirname, '../config');
const terraformSettingsPath = path.join(settingsDir, 'terraform-settings.json');
const terraformSettingsSamplePath = path.join(settingsDir, 'terraform-settings.sample.json');
const windowsTimezonesPath = path.join(settingsDir, 'windows-timezones.json');
const linuxTimezonesPath = path.join(settingsDir, 'linux-timezones.json');
const migrationsDir = path.resolve(__dirname, '../db/migrations');
const execFileAsync = promisify(execFile);
const fallbackWindowsTimezones = [
  {
    id: 'W. Europe Standard Time',
    label: '(UTC+01:00) Amsterdam, Berlin, Berne, Rome, Stockholm, Vienna'
  }
];
const fallbackLinuxTimezones = [
  {
    id: 'Europe/Zurich',
    label: 'Europe/Zurich'
  }
];

const wrapAsync =
  handler =>
  (req, res) =>
    Promise.resolve(handler(req, res)).catch(err => {
      if (isInsufficientStorageError(err)) {
        res.status(507).json({ error: INSUFFICIENT_STORAGE_MESSAGE });
        return;
      }
      if (err?.code === 'VALIDATION') {
        res.status(400).json({ error: err.message });
        return;
      }
      if (err?.code === 'P0001' && String(err?.message ?? '').includes('blueprint is locked')) {
        res.status(409).json({ error: 'blueprint is locked because it is used by an existing deployment' });
        return;
      }
      console.error('Unhandled request error', err);
      res.status(500).json({ error: 'internal server error' });
    });

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const parsePositiveNumber = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};
const PROXMOX_VM_RESOURCE_TIMEOUT_MS = 8000;
const PROXMOX_VM_RESOURCE_MAX_ATTEMPTS = 3;
const PROXMOX_VM_RESOURCE_RETRY_DELAYS_MS = [500, 1500];
const PROXMOX_VM_RESOURCE_LOG_INTERVAL_MS = 60_000;
const ORPHANED_DISK_CLEANUP_POOL = String(process.env.PROXMOX_ORPHANED_DISK_POOL || 'ceph-pool').trim();
const ORPHANED_DISK_CLEANUP_TIMEOUT_MS = parsePositiveNumber(
  process.env.PROXMOX_ORPHANED_DISK_CLEANUP_TIMEOUT_MS,
  300_000
);
const ORPHANED_DISK_CLEANUP_TASK_RETRY_MS = 1000;
let lastProxmoxVmResourceErrorLog = {
  at: 0,
  key: ''
};
let orphanedDiskCleanupRunning = false;

const createErrorWithCode = (message, code) => {
  const error = new Error(message);
  error.code = code;
  return error;
};

const isRetriableNetworkError = error =>
  ['ECONNRESET', 'ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ECONNREFUSED', 'EPIPE'].includes(error?.code ?? '');

const logProxmoxVmResourceFetchError = (context, error) => {
  const now = Date.now();
  const errorCode = error?.code ?? 'UNKNOWN';
  const errorMessage = error?.message ?? 'Unknown error';
  const logKey = `${context}:${errorCode}:${errorMessage}`;

  if (lastProxmoxVmResourceErrorLog.key === logKey && now - lastProxmoxVmResourceErrorLog.at < PROXMOX_VM_RESOURCE_LOG_INTERVAL_MS) {
    return;
  }

  lastProxmoxVmResourceErrorLog = {
    at: now,
    key: logKey
  };

  console.warn(`Unable to fetch Proxmox VM resources for ${context} (${errorCode}): ${errorMessage}`);
};

const parseWindowsTimezoneList = rawOutput => {
  const lines = String(rawOutput ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const result = [];

  for (let index = 0; index < lines.length; index += 2) {
    const label = lines[index];
    const id = lines[index + 1] ?? '';
    if (label && id) {
      result.push({ id, label });
    }
  }

  return result;
};

const loadWindowsTimezones = async () => {
  try {
    const { stdout } = await execFileAsync('tzutil.exe', ['/l']);
    const parsed = parseWindowsTimezoneList(stdout);
    if (parsed.length) {
      return parsed;
    }
  } catch {
    // Fallback to the cached tzutil output below.
  }

  try {
    const raw = await fs.readFile(windowsTimezonesPath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length ? parsed : fallbackWindowsTimezones;
  } catch {
    return fallbackWindowsTimezones;
  }
};

const loadLinuxTimezones = async () => {
  try {
    const raw = await fs.readFile(linuxTimezonesPath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length ? parsed : fallbackLinuxTimezones;
  } catch {
    return fallbackLinuxTimezones;
  }
};

const templateSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().trim().optional().default(''),
  osType: z.enum(['windows11', 'windows-server', 'ubuntu', 'other']),
  language: z.enum(['fr', 'en']).optional().default('en'),
  proxmoxTemplateVmid: z.number().int().positive(),
  fullClone: z.boolean().optional().default(false),
});

const blueprintVmSchema = z
  .object({
    id: z.string().uuid().optional(),
    templateId: z.string().uuid(),
    name: z.string().trim().optional().default(''),
    ipLastOctet: z.number().int().min(1).max(254).nullable().optional(),
    config: z.record(z.string(), z.unknown()).optional().default({})
  })
  .superRefine((vm, ctx) => {
    try { getAnsibleTasks(vm.config); } catch (error) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['config', 'ansibleTasks'], message: error.message });
    }
    try {
      const files = getFileUploads(vm.config);
      for (const file of files) validateFileUpload(file);
      if (new Set(files.map(file => file.id)).size !== files.length) throw new Error('Duplicate uploaded file reference');
    } catch (error) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['config', 'fileUploads'], message: error.message });
    }
    if (vm.config?.customNameEnabled === true && !String(vm.name ?? '').trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['name'],
        message: 'name is required when custom naming is enabled'
      });
    }
    if (vm.config?.secondDiskSizeGb !== undefined) {
      const secondDiskSizeGb = vm.config.secondDiskSizeGb;
      if (!Number.isInteger(secondDiskSizeGb) || secondDiskSizeGb < 1 || secondDiskSizeGb > 16384) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['config', 'secondDiskSizeGb'],
          message: 'secondDiskSizeGb must be an integer between 1 and 16384'
        });
      }
    }
    if (vm.config?.secondDiskConfigure !== undefined && typeof vm.config.secondDiskConfigure !== 'boolean') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['config', 'secondDiskConfigure'],
        message: 'secondDiskConfigure must be a boolean'
      });
    }
  });

const blueprintSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().trim().optional().default(''),
  status: z.enum(['draft', 'ready', 'archived']).optional().default('draft'),
  courseId: z.string().uuid(),
  windowsAdminPassword: z.string().optional().default(''),
  guestPasswordMode: z.enum(['shared', 'per-workstation']).optional().default('shared'),
  linuxDefaultUsername: z.string().trim().optional().default('ubuntu'),
  vms: z.array(blueprintVmSchema).min(1)
});

const classroomSchema = z
  .object({
    name: z.string().trim().min(1),
    workstationCount: z.number().int().positive(),
    startingVlan: z.number().int().positive(),
    startingSubnet: z.string().trim().min(1),
    networkGateway: z.string().trim().min(1),
    networkVlanMask: z.enum(['/24', '/25', '/26', '/27', '/28', '/29', '/30']),
    incrementVlan: z.boolean().optional().default(true)
  })
  .refine(
    data => {
      const subnet = String(data.startingSubnet).trim();
      const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\.0)?$/.exec(subnet);
      if (!match) return false;
      const octets = match.slice(1).map(Number);
      if (octets.some(part => part < 0 || part > 255)) return false;
      return octets[2] + data.workstationCount - 1 <= 255;
    },
    {
      message: 'startingSubnet must be like 10.0.200.0 and its third octet range must stay within 255',
      path: ['startingSubnet']
    }
  )
  .refine(
    data => {
      const subnet = String(data.startingSubnet).trim();
      const subnetMatch = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\.0)?$/.exec(subnet);
      const gatewayMatch = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(data.networkGateway).trim());
      if (!subnetMatch || !gatewayMatch) return false;
      const subnetParts = subnetMatch.slice(1).map(Number);
      const gatewayParts = gatewayMatch.slice(1).map(Number);
      if (gatewayParts.some(part => part < 0 || part > 255)) return false;
      if (gatewayParts[0] !== subnetParts[0] || gatewayParts[1] !== subnetParts[1] || gatewayParts[2] !== subnetParts[2]) {
        return false;
      }
      const subnetSize = getSubnetSizeFromMask(data.networkVlanMask);
      if (subnetSize == null) return false;
      const gatewayHostOctet = gatewayParts[3];
      const offsetInSubnet = gatewayHostOctet % subnetSize;
      return offsetInSubnet > 0 && offsetInSubnet < subnetSize - 1;
    },
    {
      message: 'gateway must be a valid IP inside the starting subnet and compatible with the selected VLAN mask',
      path: ['networkGateway']
    }
  );

const courseSchema = z.object({
  courseNumber: z.number().int().positive(),
  description: z.string().trim().optional().default('')
});

const deploymentCreateSchema = z.object({
  blueprintId: z.string().uuid(),
  classroomId: z.string().uuid(),
  testMode: z.boolean().default(false)
});

const parseVlanMaskBits = mask => {
  const match = /^\/(\d{1,2})$/.exec(String(mask || '').trim());
  if (!match) return null;
  const bits = Number(match[1]);
  if (bits < 24 || bits > 30) return null;
  return bits;
};

const getSubnetSizeFromMask = mask => {
  const bits = parseVlanMaskBits(mask);
  if (bits == null) return null;
  return 2 ** (32 - bits);
};

const getSubnetBaseOctet = (ipLastOctet, mask) => {
  const subnetSize = getSubnetSizeFromMask(mask);
  if (subnetSize == null || ipLastOctet == null) return null;
  return Math.floor(ipLastOctet / subnetSize) * subnetSize;
};

const getGatewayOctet = (ipLastOctet, mask, gatewayHostOffset) => {
  const subnetSize = getSubnetSizeFromMask(mask);
  const subnetBase = getSubnetBaseOctet(ipLastOctet, mask);
  const offset = Number(gatewayHostOffset);
  if (subnetSize == null || subnetBase == null || !Number.isInteger(offset) || offset < 1 || offset >= subnetSize - 1) {
    return null;
  }
  return subnetBase + offset;
};

const isIpLastOctetCompatibleWithMask = (ipLastOctet, mask, gatewayHostOffset = 1) => {
  if (ipLastOctet == null) return true;
  const subnetSize = getSubnetSizeFromMask(mask);
  if (subnetSize == null) return true;
  const offsetInSubnet = ipLastOctet % subnetSize;
  if (offsetInSubnet === 0 || offsetInSubnet === subnetSize - 1) return false;
  const gatewayOctet = getGatewayOctet(ipLastOctet, mask, gatewayHostOffset);
  return gatewayOctet == null ? true : ipLastOctet !== gatewayOctet;
};

const getGatewayHostOctetFromIp = gatewayIp => {
  const parts = String(gatewayIp ?? '')
    .trim()
    .split('.')
    .map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return parts[3];
};

const isWindowsOsType = osType => ['windows11', 'windows-server'].includes(String(osType ?? '').trim());
const isLinuxOsType = osType => !isWindowsOsType(osType);
const getWindowsAdminUsername = language => (String(language ?? '').trim().toLowerCase() === 'fr' ? 'Administrateur' : 'Administrator');

const isVmCustomNameEnabled = vm => {
  if (typeof vm?.config?.customNameEnabled === 'boolean') {
    return vm.config.customNameEnabled;
  }
  return String(vm?.name ?? '').trim().length > 0;
};

const resolveVmCustomHostname = vm => {
  if (isVmCustomNameEnabled(vm) && String(vm?.name ?? '').trim()) {
    return String(vm.name).trim();
  }
  return null;
};

const resolveVmHostnameToken = (vm, fallbackToken) => {
  if (isVmCustomNameEnabled(vm) && String(vm?.name ?? '').trim()) {
    return sanitizeVmName(vm.name);
  }
  return sanitizeVmName(fallbackToken);
};

const validateBlueprintVmIpLastOctetsForClassroom = async ({ payload, classroom }) => {
  const mask = classroom.networkVlanMask || '/24';
  const gatewayHostOffset = getGatewayHostOctetFromIp(classroom.networkGateway) || 1;
  const invalidVm = payload.vms.find(vm => !isIpLastOctetCompatibleWithMask(vm.ipLastOctet, mask, gatewayHostOffset));
  if (invalidVm) {
    throw new Error(
      `VM "${invalidVm.name}" has an IP last octet incompatible with VLAN mask ${mask} and gateway ${classroom.networkGateway}`
    );
  }
};

const validateBlueprintGuestPassword = async payload => {
  const templateIds = [...new Set(payload.vms.map(vm => vm.templateId))];
  if (!templateIds.length) {
    return;
  }

  const result = await dbPool.query(
    `SELECT id, os_type
       FROM vm_templates
      WHERE id = ANY($1::uuid[])`,
    [templateIds]
  );

  const osTypesById = new Map(result.rows.map(row => [row.id, row.os_type]));
  const hasWindowsVm = payload.vms.some(vm => isWindowsOsType(osTypesById.get(vm.templateId)));
  const hasLinuxCustomization = payload.vms.some(vm => {
    const osType = String(osTypesById.get(vm.templateId) ?? '').trim();
    if (!isLinuxOsType(osType)) {
      return false;
    }
    return Boolean(resolveVmCustomHostname(vm) || String(vm.config?.timezone ?? '').trim() || vm.config?.dockerInstall || getFileUploads(vm.config).length || activeAnsibleTasks(vm.config).length);
  });

  if (payload.guestPasswordMode !== 'per-workstation' && (hasWindowsVm || hasLinuxCustomization) && !String(payload.windowsAdminPassword ?? '').trim()) {
    throw createErrorWithCode(
      'A lab guest password is required when the blueprint contains a Windows VM or Linux customization.',
      'VALIDATION'
    );
  }
};

const validateTerraformNetworkSettings = settings => {
  const mask = settings.network_vlan_mask || '/24';
  const subnetSize = getSubnetSizeFromMask(mask);
  if (subnetSize == null) {
    throw new Error('network_vlan_mask must be between /24 and /30');
  }

  const gatewayHostOffset = Number(settings.network_vlan_gateway_host_offset);
  if (!Number.isInteger(gatewayHostOffset) || gatewayHostOffset < 1 || gatewayHostOffset >= subnetSize - 1) {
    throw new Error(`network_vlan_gateway_host_offset must be between 1 and ${subnetSize - 2} for mask ${mask}`);
  }
};

const ensureTerraformSettingsFile = async () => {
  try {
    await fs.access(terraformSettingsPath);
  } catch {
    try {
      await fs.copyFile(terraformSettingsSamplePath, terraformSettingsPath);
    } catch {
      await fs.mkdir(settingsDir, { recursive: true });
      await fs.writeFile(terraformSettingsPath, JSON.stringify(defaultTerraformSettings, null, 2));
    }
  }
};

const readTerraformSettings = async () => {
  await ensureTerraformSettingsFile();
  const content = await fs.readFile(terraformSettingsPath, 'utf8');
  return JSON.parse(content);
};

const readPublicTerraformSettings = async () => {
  const settings = await readTerraformSettings();
  return { ...defaultTerraformSettings, ...sanitizeSettingsInput(settings) };
};

const writeTerraformSettings = async settings => {
  await fs.mkdir(settingsDir, { recursive: true });
  await fs.writeFile(terraformSettingsPath, JSON.stringify(settings, null, 2));
};

const requestJson = ({ url, method = 'GET', headers = {}, rejectUnauthorized = true, timeoutMs = 0, body = null }) =>
  new Promise((resolve, reject) => {
    const target = new URL(url);
    const transport = target.protocol === 'https:' ? https : http;
    const requestHeaders = { ...headers };
    const requestBody = body == null ? null : typeof body === 'string' ? body : JSON.stringify(body);
    if (requestBody != null && !Object.keys(requestHeaders).some(header => header.toLowerCase() === 'content-length')) {
      requestHeaders['Content-Length'] = Buffer.byteLength(requestBody);
    }
    const request = transport.request(
      target,
      {
        method,
        headers: requestHeaders,
        rejectUnauthorized
      },
      response => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', chunk => {
          body += chunk;
        });
        response.on('end', () => {
          if ((response.statusCode ?? 500) >= 400) {
            const detail = body.trim() || response.statusMessage?.trim() || 'Empty error response';
            const error = new Error(`HTTP ${response.statusCode}: ${detail}`);
            error.statusCode = response.statusCode;
            error.statusMessage = response.statusMessage;
            error.responseBody = body;
            reject(error);
            return;
          }
          try {
            resolve(body ? JSON.parse(body) : {});
          } catch (error) {
            reject(error);
          }
        });
      }
    );
    request.on('error', reject);
    if (timeoutMs > 0) {
      request.setTimeout(timeoutMs, () => {
        request.destroy(createErrorWithCode(`Request timed out after ${timeoutMs}ms`, 'ETIMEDOUT'));
      });
    }
    request.end(requestBody ?? undefined);
  });

const proxmoxRequestOptions = envSettings => ({
  headers: {
    Authorization: `PVEAPIToken=${envSettings.proxmox_api_token_id}=${envSettings.proxmox_api_token_secret}`
  },
  rejectUnauthorized: !envSettings.proxmox_tls_insecure
});

const parseNodeList = value => {
  const values = Array.isArray(value) ? value : String(value ?? '').split(',');
  return [...new Set(values.map(item => String(item).trim()).filter(Boolean))];
};

const getStorageVolumeName = volid => {
  const withoutStorage = String(volid ?? '').split(':').slice(1).join(':');
  return withoutStorage.split('/').filter(Boolean).pop() ?? '';
};

const parseVmidFromVolume = volume => {
  const explicitVmid = Number(volume?.vmid);
  if (Number.isInteger(explicitVmid) && explicitVmid > 0) {
    return explicitVmid;
  }

  const imageName = getStorageVolumeName(volume?.volid);
  const match = /^vm-(\d+)-/.exec(imageName);
  const parsed = Number(match?.[1]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
};

const isStorageImageVolume = volume => {
  const content = String(volume?.content ?? '').trim().toLowerCase();
  return !content || content === 'images';
};

const buildProxmoxApiUrl = (envSettings, apiPath) =>
  new URL(
    String(apiPath ?? '').replace(/^\/+/, ''),
    `${envSettings.proxmox_api_url.replace(/\/+$/, '')}/`
  );

const requestProxmoxJson = async (envSettings, apiPath, options = {}) => {
  const body = options.body ?? null;
  const headers = {
    ...proxmoxRequestOptions(envSettings).headers,
    ...(body == null ? {} : { 'Content-Type': 'application/json' }),
    ...(options.headers ?? {})
  };
  return requestJson({
    url: buildProxmoxApiUrl(envSettings, apiPath),
    method: options.method ?? 'GET',
    headers,
    rejectUnauthorized: !envSettings.proxmox_tls_insecure,
    timeoutMs: options.timeoutMs ?? 0,
    body
  });
};

const isQemuResource = resource => {
  const type = String(resource?.type ?? '').trim().toLowerCase();
  const id = String(resource?.id ?? '').trim().toLowerCase();
  return type === 'qemu' || id.startsWith('qemu/');
};

const fetchQemuConfigs = async (envSettings, resources) => {
  const configs = [];
  for (const resource of resources.filter(isQemuResource)) {
    const node = String(resource?.node ?? '').trim();
    const vmid = Number(resource?.vmid);
    if (!node || !Number.isInteger(vmid)) {
      continue;
    }
    const payload = await requestProxmoxJson(
      envSettings,
      `nodes/${encodeURIComponent(node)}/qemu/${vmid}/config`,
      { timeoutMs: ORPHANED_DISK_CLEANUP_TIMEOUT_MS }
    );
    configs.push({
      node,
      vmid,
      config: payload?.data ?? {}
    });
  }

  return configs;
};

const fetchProxmoxNodeNames = async envSettings => {
  const payload = await requestProxmoxJson(
    envSettings,
    'nodes',
    { timeoutMs: ORPHANED_DISK_CLEANUP_TIMEOUT_MS }
  );
  return (Array.isArray(payload?.data) ? payload.data : [])
    .map(node => String(node?.node ?? '').trim())
    .filter(Boolean);
};

const fetchStorageContent = async (envSettings, node, storage) => {
  const payload = await requestProxmoxJson(
    envSettings,
    `nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(storage)}/content`,
    { timeoutMs: ORPHANED_DISK_CLEANUP_TIMEOUT_MS }
  );
  return Array.isArray(payload?.data) ? payload.data : [];
};

const deleteStorageVolume = async (envSettings, node, storage, volid) => {
  const payload = await requestProxmoxJson(
    envSettings,
    `nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(storage)}/content/${encodeURIComponent(volid)}`,
    {
      method: 'DELETE',
      timeoutMs: ORPHANED_DISK_CLEANUP_TIMEOUT_MS
    }
  );
  return payload?.data ?? null;
};

const fetchProxmoxTaskStatus = async (envSettings, node, upid) => {
  const payload = await requestProxmoxJson(
    envSettings,
    `nodes/${node}/tasks/${encodeURIComponent(upid)}/status`,
    { timeoutMs: ORPHANED_DISK_CLEANUP_TIMEOUT_MS }
  );
  return payload?.data ?? {};
};

const waitForProxmoxTask = async (envSettings, node, upid) => {
  const normalizedUpid = String(upid ?? '').trim();
  if (!normalizedUpid) {
    return;
  }

  const startedAt = Date.now();
  while (Date.now() - startedAt < ORPHANED_DISK_CLEANUP_TIMEOUT_MS) {
    const status = await fetchProxmoxTaskStatus(envSettings, node, normalizedUpid);
    const state = String(status?.status ?? '').trim().toLowerCase();
    if (state === 'stopped') {
      const exitStatus = String(status?.exitstatus ?? '').trim();
      if (!exitStatus || exitStatus.toUpperCase() === 'OK') {
        return;
      }
      const error = new Error(`Proxmox task ${normalizedUpid} failed with exit status ${exitStatus}`);
      error.exitStatus = exitStatus;
      error.upid = normalizedUpid;
      throw error;
    }
    await sleep(ORPHANED_DISK_CLEANUP_TASK_RETRY_MS);
  }

  throw new Error(`Timed out waiting for Proxmox task ${normalizedUpid} on node ${node}`);
};

const cleanOrphanedDisksOnProxmoxNode = async () => {
  const envSettings = readTerraformEnvSettings();
  assertRequiredTerraformEnvSettings(envSettings);
  const configuredNodes = parseNodeList(envSettings.proxmox_nodes);
  const fallbackNodes = configuredNodes.length ? configuredNodes : parseNodeList(envSettings.proxmox_node);
  if (!fallbackNodes.length) {
    throw new Error('No Proxmox node configured for orphaned disk cleanup');
  }
  if (!ORPHANED_DISK_CLEANUP_POOL) {
    throw new Error('No Proxmox RBD pool configured for orphaned disk cleanup');
  }

  const resources = await fetchClusterVmResources({ context: 'orphaned disk cleanup VM inventory' });
  const existingVmids = new Set(
    resources
      .map(resource => Number(resource?.vmid))
      .filter(vmid => Number.isInteger(vmid) && vmid > 0)
  );
  const qemuConfigs = await fetchQemuConfigs(envSettings, resources);
  const configTexts = qemuConfigs.map(({ config }) => JSON.stringify(config));
  const discoveredNodes = await fetchProxmoxNodeNames(envSettings);
  const resourceNodes = resources
    .map(resource => String(resource?.node ?? '').trim())
    .filter(Boolean);
  const targetNodes = [...new Set([
    ...(discoveredNodes.length ? discoveredNodes : fallbackNodes),
    ...resourceNodes
  ])];
  const errors = [];
  const storageContentByNode = [];
  // The Ceph pool is shared: one successful inventory is sufficient.
  // Try other nodes only on failure, without concurrent RBD inventories.
  for (const node of targetNodes) {
    try {
      const volumes = await fetchStorageContent(envSettings, node, ORPHANED_DISK_CLEANUP_POOL);
      storageContentByNode.push({ node, volumes });
      break;
    } catch (error) {
      errors.push({ node, reason: error?.message || 'storage inventory failed' });
    }
  }
  const skippedVolumes = [];
  const candidateVolumes = [];
  const seenVolumes = new Set();

  for (const { node, volumes } of storageContentByNode) {
    for (const volume of volumes) {
      const volid = String(volume?.volid ?? '').trim();
      if (!volid.startsWith(`${ORPHANED_DISK_CLEANUP_POOL}:`) || !isStorageImageVolume(volume)) {
        continue;
      }
      // The Ceph pool is shared: each node can report the same image.
      if (seenVolumes.has(volid)) continue;
      seenVolumes.add(volid);

      const imageName = getStorageVolumeName(volid);
      if (!imageName) {
        skippedVolumes.push({ node, volid, reason: 'missing image name' });
        continue;
      }

      const vmid = parseVmidFromVolume(volume);
      if (vmid != null && existingVmids.has(vmid)) {
        skippedVolumes.push({ node, volid, reason: `VMID ${vmid} still exists` });
        continue;
      }

      if (configTexts.some(configText => configText.includes(imageName) || configText.includes(volid))) {
        skippedVolumes.push({ node, volid, reason: 'referenced by a VM config' });
        continue;
      }

      candidateVolumes.push({ node, volid });
    }
  }

  const deletedVolumes = [];
  const absentVolumes = [];
  for (const { node, volid } of candidateVolumes) {
    try {
      const taskId = await deleteStorageVolume(envSettings, node, ORPHANED_DISK_CLEANUP_POOL, volid);
      await waitForProxmoxTask(envSettings, node, taskId);
      deletedVolumes.push(volid);
    } catch (error) {
      const message = error?.exitStatus || error?.message || 'delete failed';
      if (/still has watchers|image has watchers|watcher/i.test(message)) {
        skippedVolumes.push({ node, volid, reason: 'image still has watchers' });
        continue;
      }
      // Only accept an explicit missing-image error, not a generic HTTP 404.
      if (/\b(?:image|volume)\b.*(?:does not exist|not found|no such file)|error opening image.*\(2\)/i.test(message)) {
        absentVolumes.push(volid);
        continue;
      }
      errors.push({ node, volid, reason: message });
    }
  }

  const stdoutLines = [
    ...deletedVolumes.map(volid => `Suppression de ${volid}`),
    ...skippedVolumes.map(volume => `Ignored ${volume.volid} sur ${volume.node}: ${volume.reason}`),
    ...absentVolumes.map(volid => `Already absent: ${volid}`),
    ...errors.map(error => `Error on ${error.node}${error.volid ? ` (${error.volid})` : ''}: ${error.reason}`),
    `Clean orphaned disks ${errors.length ? 'incomplete' : 'completed'}: ${deletedVolumes.length} deleted, ${skippedVolumes.length} ignored, ${errors.length} errors`
  ];

  return {
    node: targetNodes[0],
    nodes: targetNodes,
    pool: ORPHANED_DISK_CLEANUP_POOL,
    deletedVolumes,
    skippedVolumes,
    absentVolumes,
    errors,
    complete: errors.length === 0,
    stdout: stdoutLines.join('\n'),
    stderr: ''
  };
};

const runMigrations = async () => {
  await dbPool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const appliedResult = await dbPool.query('SELECT filename FROM schema_migrations');
  const applied = new Set(appliedResult.rows.map(row => row.filename));
  const files = (await fs.readdir(migrationsDir)).filter(file => file.endsWith('.sql')).sort();
  for (const file of files) {
    if (applied.has(file)) {
      continue;
    }

    const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
    const client = await dbPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
};

const mapTemplate = row => ({
  id: row.id,
  name: row.name,
  description: row.description ?? '',
  osType: row.os_type,
  language: row.language ?? 'en',
  proxmoxTemplateVmid: row.proxmox_template_vmid,
  fullClone: Boolean(row.full_clone),
  // Windows pool (VM Models page): activation and number of ready VMs; null = never configured.
  windowsPool: row.pool_enabled == null ? null : {
    enabled: Boolean(row.pool_enabled), readyTarget: Number(row.pool_ready_target ?? 0), ready: Number(row.pool_ready ?? 0)
  },
  createdAt: row.created_at?.toISOString?.() ?? row.created_at,
  updatedAt: row.updated_at?.toISOString?.() ?? row.updated_at
});

const mapBlueprintSummary = row => ({
  id: row.id,
  name: row.name,
  description: row.description ?? '',
  status: row.status,
  course: row.course_id
    ? {
        id: row.course_id,
        courseNumber: Number(row.course_number ?? 0),
        description: row.course_description ?? ''
      }
    : null,
  teacherEmail: row.teacher_email ?? '',
  teacher: {
    email: row.teacher_email ?? '',
    initials: row.teacher_initials ?? null,
    firstName: row.teacher_first_name ?? null,
    lastName: row.teacher_last_name ?? null,
    displayName:
      row.teacher_display_name ||
      [row.teacher_first_name, row.teacher_last_name].filter(Boolean).join(' ').trim() ||
      row.teacher_email ||
      ''
  },
  vmCount: Number(row.vm_count ?? 0),
  previewVms: row.preview_vms ?? [],
  averageDeploymentMs: row.average_deployment_ms == null ? null : Number(row.average_deployment_ms),
  deploymentDurationSamples: Number(row.deployment_duration_samples ?? 0),
  deploymentCount: Number(row.deployment_count ?? 0),
  guestPasswordMode: row.guest_password_mode === 'per-workstation' ? 'per-workstation' : 'shared',
  isLocked: Number(row.deployment_count ?? 0) > 0,
  createdAt: row.created_at?.toISOString?.() ?? row.created_at,
  updatedAt: row.updated_at?.toISOString?.() ?? row.updated_at
});

const lifecycleStatusFromAction = action => {
  if (['deploy', 'destroy', 'start', 'stop'].includes(action)) return 'queued';
  return 'idle';
};

const sanitizeVmName = input =>
  String(input ?? 'lab-vm')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63) || 'lab-vm';

const deriveTeacherInitials = teacher => {
  const explicitInitials = String(teacher?.initials ?? '').trim();
  if (explicitInitials) return explicitInitials;

  const lastName = String(teacher?.lastName ?? '').trim();
  const firstName = String(teacher?.firstName ?? '').trim();
  const fromNames = (firstName.slice(0, 1) + lastName.slice(0, 2)).toUpperCase();
  if (fromNames) return fromNames;

  const fromDisplayName = String(teacher?.displayName ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map(part => part[0])
    .join('')
    .toUpperCase();
  if (fromDisplayName) return fromDisplayName;

  return 'xx';
};

const buildVmNamePrefix = ({ course, teacher }) => {
  const courseNumber = Number(course?.courseNumber ?? 0);
  const teacherInitials = deriveTeacherInitials(teacher);
  return sanitizeVmName(`${courseNumber || '0'}-${teacherInitials}`);
};

const sanitizeVmTag = input =>
  String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);

const buildTeacherTag = teacher => sanitizeVmTag(deriveTeacherInitials(teacher));

const computeBlueprintBaseVmid = blueprintId => {
  const compact = String(blueprintId).replace(/-/g, '').slice(0, 8);
  const offset = Number.parseInt(compact, 16) % 5000;
  return 10000 + offset * 10;
};

const mapLifecycle = row => ({
  blueprintId: row.blueprint_id,
  status: row.status,
  lastAction: row.last_action,
  lastJobId: row.last_job_id,
  lastRunId: row.last_run_id,
  updatedAt: row.updated_at?.toISOString?.() ?? row.updated_at
});

const mapClassroom = row => ({
  id: row.id,
  name: row.name,
  workstationCount: Number(row.workstation_count),
  startingVlan: Number(row.starting_vlan),
  startingSubnet: row.starting_subnet,
  networkGateway: row.network_gateway,
  networkVlanMask: row.network_vlan_mask,
  incrementVlan: row.increment_vlan !== false,
  vlans: Array.from({ length: Number(row.workstation_count) }, (_, index) =>
    row.increment_vlan === false ? Number(row.starting_vlan) : Number(row.starting_vlan) + index
  ),
  subnetOctets: Array.from({ length: Number(row.workstation_count) }, (_, index) => {
    const [first, second, third] = String(row.starting_subnet)
      .split('.')
      .slice(0, 3)
      .map(Number);
    return `${first}.${second}.${third + index}.0`;
  }),
  createdAt: row.created_at?.toISOString?.() ?? row.created_at,
  updatedAt: row.updated_at?.toISOString?.() ?? row.updated_at
});

const mapTeacher = row => ({
  email: row.email,
  initials: row.initials ?? null,
  firstName: row.first_name ?? null,
  lastName: row.last_name ?? null,
  displayName:
    row.display_name ||
    [row.first_name, row.last_name].filter(Boolean).join(' ').trim() ||
    row.email,
  roles: Array.isArray(row.roles) ? row.roles : [],
  createdAt: row.created_at?.toISOString?.() ?? row.created_at,
  updatedAt: row.updated_at?.toISOString?.() ?? row.updated_at
});

const mapCourse = row => ({
  id: row.id,
  courseNumber: Number(row.course_number),
  description: row.description ?? '',
  createdAt: row.created_at?.toISOString?.() ?? row.created_at,
  updatedAt: row.updated_at?.toISOString?.() ?? row.updated_at
});

const mapDeployment = row => ({
  id: row.id,
  deploymentNumber: Number(row.deployment_number ?? 0),
  testMode: row.test_mode === true,
  teacherEmail: row.teacher_email ?? '',
  teacher: {
    email: row.teacher_email ?? '',
    initials: row.teacher_initials ?? null,
    firstName: row.teacher_first_name ?? null,
    lastName: row.teacher_last_name ?? null,
    displayName:
      row.teacher_display_name ||
      [row.teacher_first_name, row.teacher_last_name].filter(Boolean).join(' ').trim() ||
      row.teacher_email ||
      ''
  },
  status: row.status,
  lastAction: row.last_action,
  lastJobId: row.last_job_id,
  lastRunId: row.last_run_id,
  createdAt: row.created_at?.toISOString?.() ?? row.created_at,
  updatedAt: row.updated_at?.toISOString?.() ?? row.updated_at,
  lastUsedAt: row.last_used_at?.toISOString?.() ?? row.last_used_at ?? null,
  blueprint: {
    id: row.blueprint_id,
    name: row.blueprint_name,
    description: row.blueprint_description ?? '',
    course: row.course_id
      ? {
          id: row.course_id,
          courseNumber: Number(row.course_number ?? 0),
          description: row.course_description ?? ''
        }
      : null
  },
  classroom: {
    id: row.classroom_id,
    name: row.classroom_name,
    workstationCount: Number(row.workstation_count ?? 0),
    startingVlan: Number(row.starting_vlan ?? 0),
    startingSubnet: row.starting_subnet ?? '10.0.200.0',
    incrementVlan: row.increment_vlan !== false
  },
  totalVmCount: (row.test_mode ? 1 : Number(row.workstation_count ?? 0)) * Number(row.blueprint_vm_count ?? 0)
});

const generateGuestPassword = () => {
  const uppercase = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lowercase = 'abcdefghjkmnpqrstuvwxyz';
  const digits = '123456789';
  const randomCharacter = characters => characters[randomBytes(1)[0] % characters.length];
  return [
    ...Array.from({ length: 3 }, () => randomCharacter(lowercase)),
    ...Array.from({ length: 3 }, () => randomCharacter(digits)),
    ...Array.from({ length: 2 }, () => randomCharacter(uppercase))
  ].join('');
};

const isGeneratedGuestPassword = password =>
  (/^[a-z]{3}[1-9]{3}[A-Z]{2}$/.test(String(password ?? '')) &&
    !/[iloIO]/.test(password)) ||
  (/^[A-Za-z0-9]{18}$/.test(String(password ?? '')) &&
    /[A-Z]/.test(password) &&
    /[a-z]/.test(password) &&
    /\d/.test(password));

const normalizeWorkstationPasswords = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .map(([workstation, password]) => [String(workstation), String(password ?? '').trim()])
      .filter(([, password]) => isGeneratedGuestPassword(password))
  );
};

const ensureDeploymentWorkstationPasswords = async (deployment, classroom, passwordMode) => {
  if (passwordMode !== 'per-workstation') return {};
  const existing = normalizeWorkstationPasswords(deployment.workstationPasswords);
  const passwords = { ...existing };
  for (let index = 0; index < (deployment.testMode ? 1 : classroom.workstationCount); index += 1) {
    const workstation = String(index + 1).padStart(2, '0');
    if (!passwords[workstation]) passwords[workstation] = generateGuestPassword();
  }
  await dbPool.query(
    'UPDATE lab_deployments SET workstation_passwords = $2::jsonb, updated_at = NOW() WHERE id = $1',
    [deployment.id, JSON.stringify(passwords)]
  );
  deployment.workstationPasswords = passwords;
  return passwords;
};

const deploymentBusyStatuses = new Set(['queued', 'waiting_for_pool', 'deploying', 'customizing', 'starting', 'stopping', 'destroying']);
const workstationRedeployableStatuses = new Set(['running', 'failed']);

const parseVmidsToSet = value =>
  new Set(
    (Array.isArray(value) ? value : [])
      .map(vmid => Number(vmid))
      .filter(vmid => Number.isInteger(vmid))
  );

const resolveWorkstationNumberFromVmId = vmId => {
  const match = String(vmId ?? '').match(/^(\d+)-/);
  return match?.[1] ?? null;
};

const deriveTargetWorkstationNumbers = (vmPlan, targetVmids) => {
  if (!(targetVmids instanceof Set) || !targetVmids.size) {
    return [];
  }

  return [...new Set(
    vmPlan.vms
      .filter(vm => targetVmids.has(Number(vm.vmid)))
      .map(vm => resolveWorkstationNumberFromVmId(vm.id))
      .filter(Boolean)
  )].sort((left, right) => Number(left) - Number(right));
};

const deriveDeploymentProgress = async ({
  deployment,
  vmPlan,
  resourceByVmid,
  readyVmids = new Set(),
  startedVmids = new Set(),
  failedVmids = new Set(),
  operationTargetVmids = null
}) => {
  const vmStates = await buildDeploymentVmRuntimeStates({
    deployment,
    vmPlan,
    resourceByVmid,
    readyVmids,
    startedVmids,
    failedVmids,
    operationTargetVmids
  });
  const progressVmStates =
    shouldUseGuestReadinessProgress(deployment.status) && operationTargetVmids instanceof Set && operationTargetVmids.size > 0
      ? vmStates.filter(({ vm }) => operationTargetVmids.has(Number(vm.vmid)))
      : vmStates;
  const totalVmCount = vmStates.length;
  const createdCount = progressVmStates.filter(({ resource }) => Boolean(resource)).length;
  const startedCount = progressVmStates.filter(({ guestStarted }) => guestStarted).length;
  const readyCount = progressVmStates.filter(({ guestReady }) => guestReady).length;
  const customizedCount = ['deployed', 'running', 'stopped', 'mixed'].includes(deployment.status)
    ? totalVmCount
    : readyCount;

  return {
    totalVmCount,
    createdCount,
    startedCount,
    readyCount,
    customizedCount
  };
};

const fetchBlueprintById = async blueprintId => {
  const blueprintResult = await dbPool.query(
    `SELECT
      b.id,
      b.name,
      b.description,
      b.course_id,
      b.teacher_email,
      b.windows_admin_password,
      b.guest_password_mode,
      b.linux_default_username,
      b.status,
      b.created_at,
      b.updated_at,
      c.course_number,
      c.description AS course_description,
      t.initials AS teacher_initials,
      t.first_name AS teacher_first_name,
      t.last_name AS teacher_last_name,
      t.display_name AS teacher_display_name,
      COUNT(v.id) AS vm_count,
      (
        SELECT COUNT(*)::int
        FROM lab_deployments d
        WHERE d.blueprint_id = b.id
      ) AS deployment_count
     FROM lab_blueprints b
     LEFT JOIN courses c ON c.id = b.course_id
     LEFT JOIN teachers t ON t.email = b.teacher_email
     LEFT JOIN lab_blueprint_vms v ON v.blueprint_id = b.id
     WHERE b.id = $1
     GROUP BY b.id, c.id, c.course_number, c.description, t.email, t.initials, t.first_name, t.last_name, t.display_name`,
    [blueprintId]
  );

  if (!blueprintResult.rowCount) {
    return null;
  }

  const vmResult = await dbPool.query(
    `SELECT
      v.id,
      v.name,
      v.vm_order,
      v.config,
        t.id AS template_id,
        t.name AS template_name,
        t.description AS template_description,
        t.os_type,
        t.language,
        t.proxmox_template_vmid,
        t.full_clone
      FROM lab_blueprint_vms v
     INNER JOIN vm_templates t ON t.id = v.template_id
     WHERE v.blueprint_id = $1
     ORDER BY v.vm_order ASC, v.created_at ASC`,
    [blueprintId]
  );

  const blueprint = mapBlueprintSummary(blueprintResult.rows[0]);
  return {
    ...blueprint,
    windowsAdminPassword: blueprintResult.rows[0].windows_admin_password ?? '',
    guestPasswordMode: blueprintResult.rows[0].guest_password_mode === 'per-workstation' ? 'per-workstation' : 'shared',
    linuxDefaultUsername: blueprintResult.rows[0].linux_default_username ?? 'ubuntu',
    vms: vmResult.rows.map(row => ({
      id: row.id,
      name: row.name,
      order: row.vm_order,
      ipLastOctet: Number.isInteger(row.config?.ipLastOctet) ? row.config.ipLastOctet : null,
      config: row.config ?? {},
      template: {
        id: row.template_id,
        name: row.template_name,
        description: row.template_description ?? '',
        osType: row.os_type,
        language: row.language ?? 'en',
        proxmoxTemplateVmid: row.proxmox_template_vmid,
        fullClone: Boolean(row.full_clone)
      }
    }))
  };
};

const upsertLifecycleState = async ({ blueprintId, action, status, jobId = null, runId = null }) => {
  const result = await dbPool.query(
    `INSERT INTO lab_blueprint_lifecycle
      (blueprint_id, status, last_action, last_job_id, last_run_id, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (blueprint_id)
     DO UPDATE SET
       status = EXCLUDED.status,
       last_action = EXCLUDED.last_action,
       last_job_id = EXCLUDED.last_job_id,
       last_run_id = EXCLUDED.last_run_id,
       updated_at = NOW()
     RETURNING *`,
    [blueprintId, status, action, jobId, runId]
  );
  return mapLifecycle(result.rows[0]);
};

const buildTerraformBlueprintPayload = blueprint => {
  const baseVmid = computeBlueprintBaseVmid(blueprint.id);
  const labName = sanitizeVmName(blueprint.name);
  const namePrefix = buildVmNamePrefix({ course: blueprint.course, teacher: blueprint.teacher });
  const teacherTag = buildTeacherTag(blueprint.teacher);
  return {
    id: blueprint.id,
    name: blueprint.name,
    description: blueprint.description ?? '',
    windowsAdminPassword: blueprint.windowsAdminPassword ?? '',
    linuxDefaultUsername: blueprint.linuxDefaultUsername ?? 'ubuntu',
    vms: blueprint.vms.map((vm, index) => {
      const hostnameToken = resolveVmHostnameToken(vm, `vm-${String(index + 1).padStart(2, '0')}`);
      return {
        id: vm.id,
        name: sanitizeVmName(`${namePrefix}-${labName}-${hostnameToken}`),
        tags: teacherTag || null,
        hostname: resolveVmCustomHostname(vm),
        vmid: baseVmid + index,
        osType: vm.template.osType,
        language: vm.template.language ?? 'en',
        windowsAdminUsername: getWindowsAdminUsername(vm.template.language),
        templateId: vm.template.id,
        cloneSource: String(vm.template.proxmoxTemplateVmid),
        fullClone: Boolean(vm.template.fullClone),
        ipLastOctet: vm.ipLastOctet ?? null,
        customNameEnabled: isVmCustomNameEnabled(vm),
        timezone: String(vm.config?.timezone ?? '').trim() || null,
        fileUploads: getFileUploads(vm.config),
        ansibleTasks: getAnsibleTasks(vm.config),
        installDocker: Boolean(vm.config?.dockerInstall)
      };
    })
  };
};

const fetchClassroomById = async classroomId => {
  const result = await dbPool.query('SELECT * FROM classrooms WHERE id = $1', [classroomId]);
  if (!result.rowCount) return null;
  return mapClassroom(result.rows[0]);
};

const fetchDeploymentById = async deploymentId => {
  const result = await dbPool.query(
    `SELECT
       d.*,
       b.name AS blueprint_name,
       b.description AS blueprint_description,
       b.course_id,
       bc.course_number,
       bc.description AS course_description,
       t.initials AS teacher_initials,
       t.first_name AS teacher_first_name,
       t.last_name AS teacher_last_name,
       t.display_name AS teacher_display_name,
       c.name AS classroom_name,
       c.workstation_count,
       c.starting_vlan,
       c.increment_vlan,
       c.starting_subnet,
       (
         SELECT COUNT(*)
         FROM lab_blueprint_vms v
         WHERE v.blueprint_id = d.blueprint_id
       ) AS blueprint_vm_count
     FROM lab_deployments d
     INNER JOIN lab_blueprints b ON b.id = d.blueprint_id
     LEFT JOIN courses bc ON bc.id = b.course_id
     LEFT JOIN teachers t ON t.email = d.teacher_email
     INNER JOIN classrooms c ON c.id = d.classroom_id
     WHERE d.id = $1`,
    [deploymentId]
  );
  if (!result.rowCount) return null;
  const deployment = mapDeployment(result.rows[0]);
  deployment.workstationPasswords = normalizeWorkstationPasswords(result.rows[0].workstation_passwords);
  return deployment;
};

const countDeploymentsUsingBlueprint = async blueprintId => {
  const result = await dbPool.query(
    'SELECT COUNT(*)::int AS deployment_count FROM lab_deployments WHERE blueprint_id = $1',
    [blueprintId]
  );
  return Number(result.rows[0]?.deployment_count ?? 0);
};

const countDeploymentsUsingTemplate = async templateId => {
  const result = await dbPool.query(
    `SELECT COUNT(DISTINCT d.id)::int AS deployment_count
       FROM lab_deployments d
       INNER JOIN lab_blueprint_vms v ON v.blueprint_id = d.blueprint_id
      WHERE v.template_id = $1`,
    [templateId]
  );
  return Number(result.rows[0]?.deployment_count ?? 0);
};

const fetchCourseById = async courseId => {
  const result = await dbPool.query(
    `SELECT id, course_number, description, created_at, updated_at
       FROM courses
      WHERE id = $1`,
    [courseId]
  );
  if (!result.rowCount) return null;
  return mapCourse(result.rows[0]);
};

const updateDeploymentState = async ({ deploymentId, action, status, jobId = null, runId = null, requireNotBusy = false }) => {
  const busyStatuses = Array.from(deploymentBusyStatuses);
  const result = await dbPool.query(
    `UPDATE lab_deployments
     SET
       status = $2,
       last_action = $3,
       last_job_id = $4,
       last_run_id = $5,
       updated_at = NOW()
     WHERE id = $1
       AND ($6::boolean = false OR NOT (status = ANY($7::text[])))
     RETURNING id`,
    [deploymentId, status, action, jobId, runId, requireNotBusy, busyStatuses]
  );
  if (!result.rowCount) return null;
  return fetchDeploymentById(result.rows[0].id);
};

const buildTerraformDeploymentPayload = ({ deploymentId, blueprint, classroom, testMode = false, teacher = null, workstationPasswords = {} }) => {
  const baseVmid = computeBlueprintBaseVmid(deploymentId);
  const labName = sanitizeVmName(blueprint.name);
  const effectiveTeacher = teacher ?? blueprint.teacher;
  const namePrefix = buildVmNamePrefix({ course: blueprint.course, teacher: effectiveTeacher });
  const teacherTag = buildTeacherTag(effectiveTeacher);
  const vms = [];
  const [subnetOctet1, subnetOctet2, startingSubnetOctet3] = String(classroom.startingSubnet)
    .split('.')
    .slice(0, 3)
    .map(Number);

  for (let workstationIndex = 0; workstationIndex < (testMode ? 1 : classroom.workstationCount); workstationIndex += 1) {
    const workstationNumber = String(workstationIndex + 1).padStart(2, '0');
    const vlanTag = classroom.incrementVlan === false
      ? classroom.startingVlan
      : classroom.startingVlan + workstationIndex;
    const subnetThirdOctet = startingSubnetOctet3 + workstationIndex;

    for (const [vmIndex, vm] of blueprint.vms.entries()) {
      const hostnameToken = resolveVmHostnameToken(vm, `vm-${String(vmIndex + 1).padStart(2, '0')}`);
      vms.push({
        id: `${workstationNumber}-${vm.id}`,
        name: sanitizeVmName(`${namePrefix}-${labName}-${workstationNumber}-${hostnameToken}`),
        tags: teacherTag || null,
        hostname: resolveVmCustomHostname(vm),
        vmid: baseVmid + vms.length,
        osType: vm.template.osType,
        language: vm.template.language ?? 'en',
        windowsAdminUsername: getWindowsAdminUsername(vm.template.language),
        templateId: vm.template.id,
        cloneSource: String(vm.template.proxmoxTemplateVmid),
        fullClone: Boolean(vm.template.fullClone),
        ipLastOctet: vm.ipLastOctet ?? null,
        customNameEnabled: isVmCustomNameEnabled(vm),
        timezone: String(vm.config?.timezone ?? '').trim() || null,
        domainRole: String(vm.config?.domainRole ?? '').trim() || null,
        domainName: String(vm.config?.domainName ?? '').trim() || null,
        fileUploads: getFileUploads(vm.config),
        ansibleTasks: getAnsibleTasks(vm.config),
        installDocker: Boolean(vm.config?.dockerInstall),
        secondDiskSizeGb: vm.config?.secondDiskSizeGb ? Number(vm.config.secondDiskSizeGb) : null,
        secondDiskConfigure: vm.config?.secondDiskConfigure !== false,
        subnetBase: `${subnetOctet1}.${subnetOctet2}.${subnetThirdOctet}.0`,
        subnetThirdOctet,
        vlanTag,
        windowsAdminPassword: blueprint.guestPasswordMode === 'per-workstation'
          ? String(workstationPasswords[workstationNumber] ?? '').trim()
          : String(blueprint.windowsAdminPassword ?? '').trim()
      });
    }
  }

  return {
    id: deploymentId,
    name: blueprint.name,
    classroomName: classroom.name,
    description: blueprint.description ?? '',
    windowsAdminPassword: blueprint.windowsAdminPassword ?? '',
    guestPasswordMode: blueprint.guestPasswordMode ?? 'shared',
    linuxDefaultUsername: blueprint.linuxDefaultUsername ?? 'ubuntu',
    networkGateway: classroom.networkGateway,
    networkVlanMask: classroom.networkVlanMask,
    vms
  };
};

// Windows pool (lot P5): EFFECTIVE plan of a lab = computed plan + active assignments.
// The slots served by the pool carry their real VMID (outside the computed range),
// `manager: 'windows-pool'` and `poolVmId`. Every lab route goes through here: a pool VM is
// never confused with a computed VMID (which may belong to nobody, or to another VM).
const buildEffectiveDeploymentPayload = async args => {
  const payload = buildTerraformDeploymentPayload(args);
  const assignments = await fetchActiveAssignments(dbPool, args.deploymentId);
  return assignments.length ? { ...payload, vms: overlayAssignments(payload.vms, assignments) } : payload;
};

// Before a sensitive operation (reset IP/password, snapshot, guest action) on a pool VM:
// the Proxmox VM must carry the ownership marker of ITS pool VM. Returns an error or null.
const checkPoolVmOwnership = async (envSettings, node, vm) => {
  if (vm?.manager !== 'windows-pool') return null;
  try {
    const config = await requestProxmoxJson(envSettings, `nodes/${encodeURIComponent(node)}/qemu/${Number(vm.vmid)}/config`);
    const description = String(config?.data?.description ?? config?.description ?? '');
    return description.includes(ownershipMarker(vm.poolVmId)) ? null
      : `VM ${vm.vmid} no longer carries the ownership marker of its pool slot: operation refused`;
  } catch (error) {
    return `Unable to verify the ownership of VM ${vm.vmid}: ${error.message}`;
  }
};

const fetchClusterVmResources = async ({ context = 'Proxmox VM resources request' } = {}) => {
  const envSettings = readTerraformEnvSettings();
  assertRequiredTerraformEnvSettings(envSettings);
  let lastError;

  for (let attempt = 1; attempt <= PROXMOX_VM_RESOURCE_MAX_ATTEMPTS; attempt += 1) {
    try {
      const payload = await requestJson({
        url: new URL('cluster/resources?type=vm', `${envSettings.proxmox_api_url.replace(/\/+$/, '')}/`),
        method: 'GET',
        timeoutMs: PROXMOX_VM_RESOURCE_TIMEOUT_MS,
        ...proxmoxRequestOptions(envSettings)
      });
      return Array.isArray(payload?.data) ? payload.data : [];
    } catch (error) {
      lastError = error;
      if (!isRetriableNetworkError(error) || attempt >= PROXMOX_VM_RESOURCE_MAX_ATTEMPTS) {
        break;
      }
      await sleep(PROXMOX_VM_RESOURCE_RETRY_DELAYS_MS[attempt - 1] ?? PROXMOX_VM_RESOURCE_RETRY_DELAYS_MS.at(-1) ?? 1000);
    }
  }

  logProxmoxVmResourceFetchError(context, lastError);
  throw lastError;
};

const inferDeploymentVmStatus = ({ deploymentStatus, vm, resource, guestStarted = false, guestReady = false, guestFailed = false }) => {
  if (!resource) {
    if (guestFailed) return 'failed';
    // Windows pool (P4b): the lab waits for ready VMs before any creation.
    if (deploymentStatus === 'waiting_for_pool') return 'waiting_for_pool';
    if (['queued', 'deploying'].includes(deploymentStatus)) return 'cloning';
    if (deploymentStatus === 'destroying') return 'destroying';
    if (deploymentStatus === 'destroyed') return 'destroyed';
    return 'missing';
  }

  if (resource.status === 'stopped') {
    return 'stopped';
  }

  if (resource.status === 'running') {
    if (guestFailed) {
      return 'failed';
    }
    if (shouldUseGuestReadinessProgress(deploymentStatus) && vm.isTrackedGuestReadiness !== false) {
      if (guestReady) {
        return 'ready';
      }
      if (!guestStarted) {
        return deploymentStatus === 'starting' ? 'starting' : 'waiting for guest start';
      }
      if (deploymentStatus === 'starting') return 'waiting for guest agent';
      return isWindowsOsType(vm.osType) ? 'waiting for cloudbase-init' : 'waiting for cloud-init';
    }
    if (deploymentStatus === 'customizing') {
      if (vm.isTrackedGuestReadiness === false) {
        return 'ready';
      }
      return guestReady ? 'ready' : 'waiting for reboot';
    }
    if (deploymentStatus === 'failed') {
      if (vm.isTrackedGuestReadiness === false) {
        return 'ready';
      }
      return guestReady ? 'ready' : 'failed';
    }
    if (deploymentStatus === 'starting') {
      return 'starting';
    }
    return 'ready';
  }

  return resource.status ?? 'unknown';
};

const buildDeploymentVmIpAddress = vm => {
  if (vm.ipLastOctet == null || !vm.subnetBase) {
    return 'dhcp';
  }

  const parts = String(vm.subnetBase).split('.');
  if (parts.length !== 4) {
    return 'n/a';
  }

  return `${parts[0]}.${parts[1]}.${parts[2]}.${Number(vm.ipLastOctet)}`;
};

const shouldUseGuestReadinessProgress = deploymentStatus =>
  ['queued', 'deploying', 'starting'].includes(deploymentStatus);

// Broader than shouldUseGuestReadinessProgress: also covers 'customizing' and 'failed', which have
// their own per-VM progress source (the Ansible reconnect job, or the last readiness/reconnect
// progress recorded before the job failed) and their own status label in inferDeploymentVmStatus —
// kept separate from shouldUseGuestReadinessProgress so that function's "waiting for
// cloudbase-init/cloud-init" branch doesn't swallow those cases.
const usesPerVmProgressTracking = deploymentStatus =>
  shouldUseGuestReadinessProgress(deploymentStatus) || ['customizing', 'failed'].includes(deploymentStatus);

const resolveReadinessAction = deployment => {
  const action = String(deployment?.lastAction ?? '').trim();
  if (['deploy', 'start'].includes(action)) {
    return action;
  }

  if (action && action !== 'refresh') {
    return null;
  }

  if (deployment?.status === 'starting') {
    return 'start';
  }

  if (['queued', 'deploying'].includes(deployment?.status)) {
    return 'deploy';
  }

  return null;
};

const initialDeploymentStatusForAction = action => {
  if (action === 'start') return 'starting';
  if (action === 'stop') return 'stopping';
  if (action === 'destroy') return 'destroying';
  return 'queued';
};

const emptyReadinessProgress = ({ jobState = null, hasActiveJob = false } = {}) => ({
  jobState,
  hasActiveJob,
  hasProgress: false,
  isComplete: false,
  readyVmids: new Set(),
  startedVmids: new Set(),
  failedVmids: new Set(),
  targetVmids: null,
  pool: null
});

const fetchDeploymentReadinessProgress = async deployment => {
  if (!deployment.lastJobId) {
    return emptyReadinessProgress();
  }

  try {
    const job = await queues.terraform.getJob(String(deployment.lastJobId));
    const jobState = job ? await job.getState().catch(() => null) : null;
    const hasActiveJob = Boolean(job) && !['completed', 'failed'].includes(String(jobState ?? ''));
    if (!resolveReadinessAction(deployment)) {
      return emptyReadinessProgress({ jobState, hasActiveJob });
    }

    const progress = job?.progress;
    const targetVmids = Array.isArray(progress?.targetVmids) ? parseVmidsToSet(progress.targetVmids) : null;
    const readyVmids = parseVmidsToSet(progress?.readyVmids);
    const startedVmids = parseVmidsToSet(progress?.startedVmids);
    const failedVmids = parseVmidsToSet(progress?.failedVmids);
    for (const vmid of readyVmids) {
      startedVmids.add(vmid);
    }
    const hasProgress = progress?.type === 'guest-readiness' && targetVmids instanceof Set && targetVmids.size > 0;
    return {
      jobState,
      hasActiveJob,
      hasProgress,
      isComplete: hasProgress && [...targetVmids].every(vmid => readyVmids.has(vmid) || failedVmids.has(vmid)),
      readyVmids,
      startedVmids,
      failedVmids,
      targetVmids,
      // Windows pool: { total, assigned, active } (VMs transferred from the pool).
      pool: progress?.pool && Number(progress.pool.total) > 0
        ? { total: Number(progress.pool.total), assigned: Number(progress.pool.assigned) || 0, active: Boolean(progress.pool.active) }
        : null
    };
  } catch (error) {
    console.warn(`Unable to fetch Terraform readiness progress for deployment ${deployment.id}`, error);
    return emptyReadinessProgress();
  }
};

// Same shape as fetchDeploymentReadinessProgress (readyVmids/startedVmids/targetVmids) so callers
// can use either interchangeably — but sourced from the Ansible job's reconnect-after-reboot
// progress instead of the Terraform job's guest-readiness progress. ansibleWorker.js already sets
// lastJobId to its own job id once it claims the 'customizing' status, so this is always the right
// job to query while a deployment is in that state.
const fetchAnsibleCustomizationProgress = async deployment => {
  if (!deployment.lastJobId) {
    return emptyReadinessProgress();
  }

  try {
    const job = await queues.ansible.getJob(String(deployment.lastJobId));
    const jobState = job ? await job.getState().catch(() => null) : null;
    const hasActiveJob = Boolean(job) && !['completed', 'failed'].includes(String(jobState ?? ''));

    const progress = job?.progress;
    const targetVmids = Array.isArray(progress?.targetVmids) ? parseVmidsToSet(progress.targetVmids) : null;
    const reconnectedVmids = parseVmidsToSet(progress?.reconnectedVmids);
    const failedVmids = new Set([
      ...parseVmidsToSet(progress?.failedVmids),
      ...parseVmidsToSet(job?.data?.readinessFailedVmids)
    ]);
    const hasProgress = ['customization-reconnect', 'customization-steps'].includes(progress?.type) && targetVmids instanceof Set && targetVmids.size > 0;
    return {
      results: progress?.type === 'customization-steps' ? progress.results : null,
      canResume: jobState === 'failed' && progress?.type === 'customization-steps' && job?.data?.runId === deployment.lastRunId,
      jobState,
      hasActiveJob,
      hasProgress,
      isComplete: hasProgress && [...targetVmids].every(vmid => reconnectedVmids.has(vmid)),
      readyVmids: reconnectedVmids,
      startedVmids: reconnectedVmids,
      failedVmids,
      targetVmids
    };
  } catch (error) {
    console.warn(`Unable to fetch Ansible customization progress for deployment ${deployment.id}`, error);
    return emptyReadinessProgress();
  }
};

const resolveDeploymentDisplayStatus = (status, readinessProgress) =>
  readinessProgress?.jobState === 'waiting' ? `${status} - queued` : status;

const applyReadinessStatusOverride = (deployment, status, readinessProgress) => {
  const action = resolveReadinessAction(deployment);
  if (!action) {
    return status;
  }

  const isReadinessPending =
    readinessProgress?.hasActiveJob ||
    (readinessProgress?.hasProgress && !readinessProgress.isComplete);
  if (!isReadinessPending) {
    return status;
  }

  if (['failed', 'destroyed', 'stopped', 'stopping', 'destroying'].includes(status)) {
    return status;
  }

  return action === 'start' ? 'starting' : 'deploying';
};

const buildDeploymentVmRuntimeStates = async ({
  deployment,
  vmPlan,
  resourceByVmid,
  readyVmids = new Set(),
  startedVmids = new Set(),
  failedVmids = new Set(),
  operationTargetVmids = null
}) => {
  return vmPlan.vms.map(vm => {
    const resource = resourceByVmid.get(Number(vm.vmid)) ?? null;
    const isKnownReady = readyVmids.has(Number(vm.vmid));
    const isKnownFailed = failedVmids.has(Number(vm.vmid));
    const isKnownStarted = isKnownReady || startedVmids.has(Number(vm.vmid));
    const isTrackedGuestReadiness =
      !usesPerVmProgressTracking(deployment.status)
      || !(operationTargetVmids instanceof Set)
      || operationTargetVmids.has(Number(vm.vmid));
    const isFinishedDeploymentReady =
      ['deployed', 'running', 'mixed'].includes(deployment.status) &&
      resource?.status === 'running';
    const guestStarted =
      isFinishedDeploymentReady ||
      (
        resource?.status === 'running' &&
        (
          !usesPerVmProgressTracking(deployment.status)
          || !isTrackedGuestReadiness
          || isKnownStarted
        )
      );
    return {
      vm: {
        ...vm,
        isTrackedGuestReadiness
      },
      resource,
      guestStarted,
      guestReady: isKnownReady || isFinishedDeploymentReady,
      guestFailed: isKnownFailed
    };
  });
};

const fetchDeploymentRows = async () => {
  const result = await dbPool.query(
    `SELECT
       d.*,
       b.name AS blueprint_name,
       b.description AS blueprint_description,
       b.course_id,
       bc.course_number,
       bc.description AS course_description,
       t.initials AS teacher_initials,
       t.first_name AS teacher_first_name,
       t.last_name AS teacher_last_name,
       t.display_name AS teacher_display_name,
       c.name AS classroom_name,
       c.workstation_count,
       c.starting_vlan,
       c.increment_vlan,
       c.starting_subnet,
       (
         SELECT COUNT(*)
         FROM lab_blueprint_vms v
         WHERE v.blueprint_id = d.blueprint_id
       ) AS blueprint_vm_count
     FROM lab_deployments d
     INNER JOIN lab_blueprints b ON b.id = d.blueprint_id
     LEFT JOIN courses bc ON bc.id = b.course_id
     LEFT JOIN teachers t ON t.email = d.teacher_email
     INNER JOIN classrooms c ON c.id = d.classroom_id
     ORDER BY LOWER(b.name) ASC, LOWER(c.name) ASC, d.created_at ASC`
  );
  return result.rows;
};

const upsertTeacher = async user => {
  const email = String(user?.email ?? '').trim().toLowerCase();
  if (!email) {
    throw createErrorWithCode('authenticated user email is required to create a deployment', 'VALIDATION');
  }

  const firstName = String(user?.firstName ?? '').trim() || null;
  const lastName = String(user?.lastName ?? '').trim() || null;
  const initials =
    String(user?.initials ?? '').trim() ||
    (lastName && firstName ? (firstName.slice(0, 1) + lastName.slice(0, 2)).toUpperCase() : null);
  const displayName =
    String(user?.name ?? '').trim() ||
    [firstName, lastName].filter(Boolean).join(' ').trim() ||
    email;
  const roles = Array.isArray(user?.roles) ? user.roles : [];

  await dbPool.query(
    `INSERT INTO teachers
      (email, initials, first_name, last_name, display_name, roles, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())
     ON CONFLICT (email)
     DO UPDATE SET
       initials = COALESCE(NULLIF(EXCLUDED.initials, ''), teachers.initials),
       first_name = COALESCE(NULLIF(EXCLUDED.first_name, ''), teachers.first_name),
       last_name = COALESCE(NULLIF(EXCLUDED.last_name, ''), teachers.last_name),
       display_name = COALESCE(NULLIF(EXCLUDED.display_name, ''), teachers.display_name),
       roles = EXCLUDED.roles,
       updated_at = NOW()`,
    [email, initials, firstName, lastName, displayName, roles]
  );

  return email;
};

const TRANSIENT_DEPLOYMENT_STATUSES = new Set([
  'queued',
  'waiting_for_pool',
  'deploying',
  'customizing',
  'starting',
  'stopping',
  'destroying'
]);

const resetTransientLifecycleStates = async () => {
  const transientStatuses = Array.from(TRANSIENT_DEPLOYMENT_STATUSES);

  await dbPool.query(
    `UPDATE lab_deployments
     SET
       status = 'failed',
       last_action = 'cancelled',
       updated_at = NOW()
     WHERE status = ANY($1::text[])`,
    [transientStatuses]
  );

  await dbPool.query(
    `UPDATE lab_blueprint_lifecycle
     SET
       status = 'failed',
       last_action = 'cancelled',
       updated_at = NOW()
     WHERE status = ANY($1::text[])`,
    [transientStatuses]
  );
};

const deriveDeploymentStatusFromResources = (
  currentStatus,
  expectedVmids,
  resourceByVmid,
  { reconcileTransient = false, reconcileFailed = false } = {}
) => {
  if (!(resourceByVmid instanceof Map)) {
    return currentStatus;
  }

  if (currentStatus === 'failed' && !reconcileFailed) {
    return currentStatus;
  }

  const states = expectedVmids
    .map(vmid => resourceByVmid.get(Number(vmid))?.status ?? null)
    .filter(Boolean);

  if (!states.length) {
    // Missing VMs do not mean destruction is complete: the worker still cleans
    // up storage before removing the deployment record.
    if (TRANSIENT_DEPLOYMENT_STATUSES.has(currentStatus)) {
      return currentStatus;
    }
    if (['idle', 'failed', 'destroyed'].includes(currentStatus)) {
      return currentStatus;
    }
    return 'destroyed';
  }

  const allRunning = states.length === expectedVmids.length && states.every(state => state === 'running');
  const allStopped = states.length === expectedVmids.length && states.every(state => state === 'stopped');
  const allVisibleStopped = states.every(state => state === 'stopped');

  if (currentStatus === 'stopping' && allVisibleStopped) return 'stopped';
  if (reconcileTransient && ['queued', 'deploying', 'customizing'].includes(currentStatus) && allRunning) return 'running';
  if (reconcileTransient && ['queued', 'deploying', 'customizing'].includes(currentStatus) && (allStopped || allVisibleStopped)) return 'stopped';

  if (TRANSIENT_DEPLOYMENT_STATUSES.has(currentStatus)) {
    return currentStatus;
  }

  if (allRunning) return 'running';
  if (allStopped || allVisibleStopped) return 'stopped';

  return 'mixed';
};

const persistBlueprint = async (blueprintId, payload, teacherEmail) => {
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    await lockBlueprintFiles(client, blueprintId);
    await client.query(
      `INSERT INTO lab_blueprints (id, name, description, course_id, teacher_email, status, windows_admin_password, guest_password_mode, linux_default_username, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
       ON CONFLICT (id)
       DO UPDATE SET
         name = EXCLUDED.name,
         description = EXCLUDED.description,
         course_id = EXCLUDED.course_id,
         windows_admin_password = EXCLUDED.windows_admin_password,
         guest_password_mode = EXCLUDED.guest_password_mode,
         linux_default_username = EXCLUDED.linux_default_username,
         status = EXCLUDED.status,
         updated_at = NOW()`,
      [
        blueprintId,
        payload.name,
        payload.description,
        payload.courseId,
        teacherEmail,
        payload.status,
        String(payload.windowsAdminPassword ?? '').trim(),
        payload.guestPasswordMode,
        String(payload.linuxDefaultUsername ?? '').trim() || 'ubuntu'
      ]
    );

    const uploads = new Map();
    for (const vm of payload.vms) {
      const files = getFileUploads(vm.config);
      if (!files.length) continue;
      const template = await client.query('SELECT os_type FROM vm_templates WHERE id = $1', [vm.templateId]);
      if (!template.rowCount) throw createErrorWithCode('Template not found', 'VALIDATION');
      const retained = [];
      for (const file of files) retained.push(await persistFileUpload(client, blueprintId, file, template.rows[0].os_type));
      uploads.set(vm, retained);
    }
    await client.query('DELETE FROM lab_blueprint_vms WHERE blueprint_id = $1', [blueprintId]);
    for (const [index, vm] of payload.vms.entries()) {
      const config = {
        ...(vm.config ?? {}),
        ...(vm.ipLastOctet == null ? {} : { ipLastOctet: vm.ipLastOctet })
      };
      delete config.fileUpload;
      config.fileUploads = uploads.get(vm) || [];
      await client.query(
        `INSERT INTO lab_blueprint_vms
          (id, blueprint_id, template_id, name, vm_order, config, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())`,
        [vm.id ?? uuidv4(), blueprintId, vm.templateId, vm.name, index, config]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  await cleanupBlueprintFiles(dbPool, blueprintId);
  return fetchBlueprintById(blueprintId);
};

const auth = await initializeOidcAuth(app, { redisClient });

const normalizeEmail = value => String(value ?? '').trim().toLowerCase();
const getRequestUser = req => req.auth?.user ?? req.session?.user ?? null;
const requestHasRole = (req, role) => Array.isArray(getRequestUser(req)?.roles) && getRequestUser(req).roles.includes(role);
const isRequestAdmin = req => !auth.enabled || requestHasRole(req, auth.ROLES.ADMIN);
const isDeploymentCreator = (req, deployment) => {
  if (!auth.enabled) return true;
  const userEmail = normalizeEmail(getRequestUser(req)?.email);
  const ownerEmail = normalizeEmail(deployment?.teacherEmail);
  return Boolean(userEmail && ownerEmail && userEmail === ownerEmail);
};
const canManageDeployment = (req, deployment) => isRequestAdmin(req) || isDeploymentCreator(req, deployment);
const denyDeploymentManagement = res => {
  res.status(403).json({ error: 'deployment can only be deployed or deleted by its creator or an admin' });
};

app.use(auth.attachUser);
app.use(express.json({ limit: '2mb' }));
app.use(auth.requireAuth);
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/app-info', (req, res) => {
  res.json({
    name: packageJson.name ?? 'LabFactory',
    // APP_VERSION: set by the dev build from the git tags (package.json may lag behind a tag).
    version: process.env.APP_VERSION || packageJson.version || '0.0.0',
    buildTag: process.env.BUILD_TAG ?? null,
    env: process.env.NODE_ENV ?? 'production',
    auth: auth.describeSession(req)
  });
});

// Site-wide banner: every authenticated user reads the active one, admins configure it.
app.get('/api/announcement', wrapAsync(async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ announcement: activeAnnouncement(await readAnnouncement(dbPool)) });
}));

app.get('/api/settings/announcement', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), wrapAsync(async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await readAnnouncement(dbPool));
}));

app.put('/api/settings/announcement', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), wrapAsync(async (req, res) => {
  const { value, errors } = validateAnnouncement(req.body);
  if (errors) return res.status(400).json({ error: Object.values(errors).flat()[0], errors });
  const user = getRequestUser(req);
  res.json(await writeAnnouncement(dbPool, value, user?.email ?? user?.name ?? null));
}));

// Lab usage: the "probably forgotten" threshold is read by every Labs user (lab cards),
// and configured by admins on the Maintenance page.
app.get('/api/settings/lab-usage', auth.requireRole(auth.ROLE_GROUPS.LABS), wrapAsync(async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await readLabUsageSettings(dbPool));
}));

app.put('/api/settings/lab-usage', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), wrapAsync(async (req, res) => {
  const { value, errors } = validateLabUsageSettings(req.body);
  if (errors) return res.status(400).json({ error: Object.values(errors).flat()[0], errors });
  const user = getRequestUser(req);
  res.json(await writeLabUsageSettings(dbPool, value, user?.email ?? user?.name ?? null));
}));

const changelogPath = path.resolve(__dirname, '../CHANGELOG.md');
app.get('/api/changelog', async (_req, res) => {
  try {
    const content = await fs.readFile(changelogPath, 'utf8');
    res.json({ content });
  } catch {
    res.status(404).json({ error: 'Changelog not found' });
  }
});

app.get(
  '/api/health',
  wrapAsync(async (_req, res) => {
    let postgres = { ok: true };
    let proxmox = { ok: true };
    let redis = { ok: true };

    try {
      await dbPool.query('SELECT 1');
    } catch (error) {
      postgres = {
        ok: false,
        error: error?.message ?? 'Unable to connect to PostgreSQL'
      };
    }

    try {
      await fetchClusterVmResources({ context: 'proxmox status check' });
    } catch (error) {
      proxmox = {
        ok: false,
        error: error?.message ?? 'Unable to connect to Proxmox'
      };
    }

    try {
      await redisClient.ping();
    } catch (error) {
      redis = {
        ok: false,
        error: error?.message ?? 'Unable to connect to Redis'
      };
    }

    const workers = Object.fromEntries(
      await Promise.all(
        Object.keys(queueNames).map(async workerName => {
          try {
            const state = await redisClient.hGetAll(`worker:${workerName}`);
            return [workerName, state.status || 'unknown'];
          } catch {
            return [workerName, 'unknown'];
          }
        })
      )
    );

    // Windows pool worker: same Redis heartbeat as the queue workers, not a BullMQ queue.
    const poolWorker = await redisClient.hGetAll('worker:windows-pool').then(state => state.status || 'unknown').catch(() => 'unknown');
    const [pool, registryCache] = await Promise.all([readPoolHealth(poolWorker), readRegistryCacheHealth()]);
    res.json({ postgres, proxmox, redis, workers, pool, registryCache });
  })
);

// Sidebar "Pool" indicator: ok = every enabled template has its ready VMs (current revision),
// filling = some are still being prepared, paused = pool suspended, error = worker not running,
// none = no enabled template. detail: one line per enabled template.
const readPoolHealth = async workerStatus => {
  try {
    const settings = (await dbPool.query('SELECT paused FROM windows_pool_settings WHERE id')).rows[0];
    const templates = (await dbPool.query(
      `SELECT t.name, p.ready_target,
              (SELECT COUNT(*)::int FROM windows_pool_vms v
                WHERE v.template_id = p.template_id AND v.revision = p.revision AND v.state = 'ready') AS ready
         FROM windows_pool_templates p JOIN vm_templates t ON t.id = p.template_id
        WHERE p.enabled ORDER BY t.name`)).rows;
    const detail = templates.map(t => `${t.name}: ${t.ready}/${t.ready_target} ready`);
    if (!templates.length) return { status: 'none', detail: ['No template uses the pool'] };
    if (settings?.paused) return { status: 'paused', detail: ['Pool suspended', ...detail] };
    if (workerStatus && workerStatus !== 'running') return { status: 'error', detail: [`Pool worker: ${workerStatus}`, ...detail] };
    return { status: templates.every(t => t.ready >= t.ready_target) ? 'ok' : 'filling', detail };
  } catch (error) {
    if (error?.code === '42P01') return { status: 'none', detail: ['Windows pool not installed'] };
    return { status: 'error', detail: [error?.message ?? 'Unable to read the pool state'] };
  }
};

app.get(
  '/api/timezones',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const [windows, linux] = await Promise.all([
      loadWindowsTimezones(),
      loadLinuxTimezones()
    ]);
    res.json({ windows, linux });
  })
);

app.post('/api/ansible-tasks/validate', auth.requireRole(auth.ROLE_GROUPS.LABS), wrapAsync(async (req, res) => {
  const block = req.body?.block;
  if (block && typeof block === 'object' && !Array.isArray(block) && req.body.variablesYaml !== undefined) block.variables = parseTaskYaml(req.body.variablesYaml || '{}');
  const parsed = validateTaskBlock(block);
  const details = { collections: parsed.collections, catalog: collectionCatalog.collections, variables: parsed.variables };
  if (req.body.checkSyntax === false) return res.json({ valid: true, ...details });
  const events = new QueueEvents(queueNames.ansible, { connection });
  let job;
  try {
    await events.waitUntilReady();
    job = await queues.ansible.add('validate-ansible-tasks', {
      block, expiresAt: Date.now() + 60000
    }, { attempts: 1, removeOnComplete: 50, removeOnFail: 50 });
    const result = await job.waitUntilFinished(events, 55000);
    res.json({ ...result, ...details });
  } catch (error) {
    // A waiting validation must not start much later after the editor has timed out.
    if (job) await job.remove().catch(() => {});
    res.status(422).json({ error: error.message });
  } finally { await events.close(); }
}));

app.get(
  '/api/classrooms',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const result = await dbPool.query('SELECT * FROM classrooms ORDER BY name ASC');
    res.json(result.rows.map(mapClassroom));
  })
);

app.post(
  '/api/classrooms',
  auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY),
  wrapAsync(async (req, res) => {
    const parsed = classroomSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
      return;
    }

    const result = await dbPool.query(
      `INSERT INTO classrooms
        (id, name, workstation_count, starting_vlan, increment_vlan, starting_subnet, network_gateway, network_vlan_gateway_host_offset, network_vlan_mask, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
       RETURNING *`,
      [
        uuidv4(),
        parsed.data.name,
        parsed.data.workstationCount,
        parsed.data.startingVlan,
        parsed.data.incrementVlan ?? true,
        parsed.data.startingSubnet,
        parsed.data.networkGateway,
        getGatewayHostOctetFromIp(parsed.data.networkGateway),
        parsed.data.networkVlanMask
      ]
    );

    res.status(201).json(mapClassroom(result.rows[0]));
  })
);

app.put(
  '/api/classrooms/:id',
  auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY),
  wrapAsync(async (req, res) => {
    const parsed = classroomSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
      return;
    }

    const result = await dbPool.query(
      `UPDATE classrooms
          SET name = $2,
              workstation_count = $3,
              starting_vlan = $4,
              increment_vlan = $5,
              starting_subnet = $6,
              network_gateway = $7,
              network_vlan_gateway_host_offset = $8,
              network_vlan_mask = $9,
              updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [
        req.params.id,
        parsed.data.name,
        parsed.data.workstationCount,
        parsed.data.startingVlan,
        parsed.data.incrementVlan ?? true,
        parsed.data.startingSubnet,
        parsed.data.networkGateway,
        getGatewayHostOctetFromIp(parsed.data.networkGateway),
        parsed.data.networkVlanMask
      ]
    );

    if (!result.rowCount) {
      res.status(404).json({ error: 'classroom not found' });
      return;
    }

    res.json(mapClassroom(result.rows[0]));
  })
);

app.delete(
  '/api/classrooms/:id',
  auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY),
  wrapAsync(async (req, res) => {
    const result = await dbPool.query('DELETE FROM classrooms WHERE id = $1 RETURNING id', [req.params.id]);
    if (!result.rowCount) {
      res.status(404).json({ error: 'classroom not found' });
      return;
    }
    res.json({ ok: true, id: result.rows[0].id });
  })
);

app.get(
  '/api/teachers',
  auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY),
  wrapAsync(async (_req, res) => {
    const result = await dbPool.query(
      `SELECT email, initials, first_name, last_name, display_name, roles, created_at, updated_at
         FROM teachers
        ORDER BY
          LOWER(COALESCE(display_name, CONCAT_WS(' ', first_name, last_name), email)) ASC,
          LOWER(email) ASC`
    );
    res.json(result.rows.map(mapTeacher));
  })
);

app.get(
  '/api/courses',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (_req, res) => {
    const result = await dbPool.query(
      `SELECT id, course_number, description, created_at, updated_at
         FROM courses
        ORDER BY course_number ASC`
    );
    res.json(result.rows.map(mapCourse));
  })
);

app.post(
  '/api/courses',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const parsed = courseSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
      return;
    }

    try {
      const result = await dbPool.query(
        `INSERT INTO courses
          (id, course_number, description, created_at, updated_at)
         VALUES ($1, $2, $3, NOW(), NOW())
         RETURNING id, course_number, description, created_at, updated_at`,
        [uuidv4(), parsed.data.courseNumber, parsed.data.description]
      );
      res.status(201).json(mapCourse(result.rows[0]));
    } catch (error) {
      if (error?.code === '23505') {
        res.status(409).json({ error: 'module number already exists' });
        return;
      }
      throw error;
    }
  })
);

app.put('/api/courses/:id', auth.requireRole(auth.ROLE_GROUPS.LABS), wrapAsync(async (req, res) => {
  const parsed = courseSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
  try {
    const result = await dbPool.query(`UPDATE courses SET course_number = $2, description = $3, updated_at = NOW()
      WHERE id = $1 RETURNING id, course_number, description, created_at, updated_at`,
    [req.params.id, parsed.data.courseNumber, parsed.data.description]);
    if (!result.rowCount) return res.status(404).json({ error: 'module not found' });
    res.json(mapCourse(result.rows[0]));
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'module number already exists' });
    throw error;
  }
}));

app.delete(
  '/api/courses/:id',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    try {
      const result = await dbPool.query('DELETE FROM courses WHERE id = $1 RETURNING id', [req.params.id]);
      if (!result.rowCount) {
        res.status(404).json({ error: 'module not found' });
        return;
      }
      res.json({ ok: true, id: result.rows[0].id });
    } catch (error) {
      if (error?.code === '23503') {
        res.status(409).json({ error: 'module is used by an existing blueprint' });
        return;
      }
      throw error;
    }
  })
);

app.get(
  '/api/lifecycle/deployments',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const rows = await fetchDeploymentRows();
    let resourceByVmid = null;
    try {
      const resources = await fetchClusterVmResources({ context: 'lifecycle deployments list' });
      resourceByVmid = new Map(resources.map(resource => [Number(resource.vmid), resource]));
    } catch {
      // The deployments list remains usable without live Proxmox data for this refresh cycle.
    }

    const deployments = [];
    const runningDeploymentIds = [];
    for (const row of rows) {
      const deployment = mapDeployment(row);
      const blueprint = await fetchBlueprintById(deployment.blueprint.id);
      const classroom = await fetchClassroomById(deployment.classroom.id);
      const vmPlan = await buildEffectiveDeploymentPayload({ deploymentId: deployment.id, testMode: deployment.testMode, blueprint, classroom, teacher: deployment.teacher });
      const readinessProgress = await fetchDeploymentReadinessProgress(deployment);
      const customizationProgress = (deployment.lastAction === 'customize' && ['customizing', 'failed', 'deployed', 'running', 'stopped', 'mixed'].includes(deployment.status))
        ? await fetchAnsibleCustomizationProgress(deployment)
        : null;
      const vmProgressSource = customizationProgress ?? readinessProgress;
      const derivedDeploymentStatus = deriveDeploymentStatusFromResources(
        deployment.status,
        vmPlan.vms.map(vm => vm.vmid),
        resourceByVmid
      );
      const effectiveDeploymentStatus = applyReadinessStatusOverride(
        deployment,
        derivedDeploymentStatus,
        readinessProgress
      );
      const runtimeDeployment = {
        ...deployment,
        status: effectiveDeploymentStatus
      };
      // Since when the lab runs: start of its oldest running VM (Proxmox uptime).
      const runningSince = resourceByVmid ? runningSinceFromResources(vmPlan.vms.map(vm => vm.vmid), resourceByVmid) : null;
      if (runningSince) runningDeploymentIds.push(deployment.id);
      deployments.push({
        ...runtimeDeployment,
        runningSince,
        lastUsedAt: runningSince ? new Date().toISOString() : deployment.lastUsedAt,
        hasExistingVms: resourceByVmid ? vmPlan.vms.some(vm => resourceByVmid.has(Number(vm.vmid))) : null,
        customizationResults: customizationProgress?.results ?? null,
        canResumeCustomization: deployment.status === 'failed' && Boolean(customizationProgress?.canResume) && canManageDeployment(req, deployment),
        displayStatus: resolveDeploymentDisplayStatus(effectiveDeploymentStatus, readinessProgress),
        poolProgress: ['queued', 'waiting_for_pool', 'deploying'].includes(effectiveDeploymentStatus) ? (readinessProgress?.pool ?? null) : null,
        ...(await deriveDeploymentProgress({
          deployment: runtimeDeployment,
          vmPlan,
          resourceByVmid: resourceByVmid ?? new Map(),
          readyVmids: vmProgressSource.readyVmids,
          startedVmids: vmProgressSource.startedVmids,
          failedVmids: vmProgressSource.failedVmids,
          operationTargetVmids: vmProgressSource.targetVmids
        }))
      });
    }

    // A lab with running VMs is in use: keep its last use up to date (throttled writes).
    try {
      await recordLabUse(dbPool, runningDeploymentIds, { throttle: true });
    } catch (error) {
      console.warn('Unable to update the last use of running labs', error);
    }

    res.json(deployments);
  })
);

app.put('/api/lifecycle/deployments/:id/owner', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), wrapAsync(async (req, res) => {
  const parsed = z.object({ teacherEmail: z.string().trim().email() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'A valid owner email is required' });
  const teacherEmail = normalizeEmail(parsed.data.teacherEmail);
  const teacher = await dbPool.query('SELECT * FROM teachers WHERE email = $1', [teacherEmail]);
  if (!teacher.rowCount) return res.status(400).json({ error: 'Select an existing user' });
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query('SELECT id, status FROM lab_deployments WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!locked.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'deployment not found' });
    }
    if (deploymentBusyStatuses.has(locked.rows[0].status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Wait for the current lab operation to finish before changing its owner' });
    }
    const deployment = await fetchDeploymentById(req.params.id);
    const blueprint = await fetchBlueprintById(deployment.blueprint.id);
    const classroom = await fetchClassroomById(deployment.classroom.id);
    const args = { deploymentId: deployment.id, testMode: deployment.testMode, blueprint, classroom };
    const previousVms = (await buildEffectiveDeploymentPayload({ ...args, teacher: deployment.teacher })).vms;
    const nextVms = (await buildEffectiveDeploymentPayload({ ...args, teacher: mapTeacher(teacher.rows[0]) })).vms;
    const env = readTerraformEnvSettings();
    assertRequiredTerraformEnvSettings(env);
    await transferDeploymentMetadata({
      request: (path, options) => requestProxmoxJson(env, path, { ...options, timeoutMs: 15000 }),
      resources: await fetchClusterVmResources({ context: 'change deployment owner' }),
      previousVms, nextVms,
      persist: async () => {
        await client.query('UPDATE lab_deployments SET teacher_email = $2, updated_at = NOW() WHERE id = $1', [deployment.id, teacherEmail]);
        await client.query('COMMIT');
      }
    });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
  res.json(await fetchDeploymentById(req.params.id));
}));

app.post(
  '/api/lifecycle/deployments/refresh-state',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const deploymentId = req.body?.deploymentId;
    let rows = await fetchDeploymentRows();
    if (deploymentId !== undefined) {
      if (typeof deploymentId !== 'string') return res.status(400).json({ error: 'Invalid deployment ID' });
      rows = rows.filter(row => String(row.id) === deploymentId);
      if (!rows.length) return res.status(404).json({ error: 'deployment not found' });
      if (!['deployed', 'running', 'stopped', 'mixed', 'failed'].includes(mapDeployment(rows[0]).status)) {
        return res.status(409).json({ error: 'Only inactive operations can be refreshed individually' });
      }
    }
    const resources = await fetchClusterVmResources({ context: 'lifecycle deployments refresh-state' });
    const resourceByVmid = new Map(resources.map(resource => [Number(resource.vmid), resource]));
    const refreshed = [];

    for (const row of rows) {
      const deployment = mapDeployment(row);
      if (deploymentBusyStatuses.has(deployment.status)) continue;
      const blueprint = await fetchBlueprintById(deployment.blueprint.id);
      const classroom = await fetchClassroomById(deployment.classroom.id);
      const vmids = (await buildEffectiveDeploymentPayload({
        deploymentId: deployment.id, testMode: deployment.testMode,
        blueprint,
        classroom,
        teacher: deployment.teacher
      })).vms.map(vm => vm.vmid);

      const reconciledStatus = deriveDeploymentStatusFromResources(
        deployment.status,
        vmids,
        resourceByVmid,
        { reconcileFailed: true }
      );

      await dbPool.query(
        `UPDATE lab_deployments
         SET
           status = $2,
           last_action = CASE WHEN $3::boolean THEN last_action ELSE 'refresh' END,
           updated_at = NOW()
         WHERE id = $1 AND status = $4 AND last_run_id IS NOT DISTINCT FROM $5`,
        [deployment.id, reconciledStatus, deploymentBusyStatuses.has(deployment.status), deployment.status, deployment.lastRunId]
      );

      const next = await fetchDeploymentById(deployment.id);
      if (next) {
        refreshed.push(next);
      }
    }

    res.json({ ok: true, deployments: refreshed });
  })
);

app.post(
  '/api/lifecycle/deployments',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const parsed = deploymentCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
      return;
    }

    const blueprint = await fetchBlueprintById(parsed.data.blueprintId);
    if (!blueprint) {
      res.status(404).json({ error: 'blueprint not found' });
      return;
    }

    const classroom = await fetchClassroomById(parsed.data.classroomId);
    if (!classroom) {
      res.status(404).json({ error: 'classroom not found' });
      return;
    }

    await validateBlueprintVmIpLastOctetsForClassroom({ payload: blueprint, classroom });

    const teacherEmail = await upsertTeacher(req.session?.user);

    const deploymentInsert = await dbPool.query(
      `INSERT INTO lab_deployments
        (id, blueprint_id, classroom_id, teacher_email, test_mode, status, last_action, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'idle', 'prepare', NOW(), NOW())
       RETURNING id`,
      [uuidv4(), blueprint.id, classroom.id, teacherEmail, parsed.data.testMode]
    );

    const deploymentId = deploymentInsert.rows[0].id;
    const deployment = await fetchDeploymentById(deploymentId);

    res.status(201).json({
      ok: true,
      deployment
    });
  })
);

app.get(
  '/api/lifecycle/deployments/:id/vms',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const deployment = await fetchDeploymentById(req.params.id);
    if (!deployment) {
      res.status(404).json({ error: 'deployment not found' });
      return;
    }

    const blueprint = await fetchBlueprintById(deployment.blueprint.id);
    const classroom = await fetchClassroomById(deployment.classroom.id);
    const vmPlan = await buildEffectiveDeploymentPayload({
      deploymentId: deployment.id, testMode: deployment.testMode,
      blueprint,
      classroom,
      teacher: deployment.teacher,
      workstationPasswords: deployment.workstationPasswords
    });

    let resourceByVmid = null;
    try {
      const resources = await fetchClusterVmResources();
      resourceByVmid = new Map(resources.map(resource => [Number(resource.vmid), resource]));
    } catch (error) {
      console.error(`Unable to fetch Proxmox VM resources for deployment ${deployment.id}`, error);
    }

    const readinessProgress = await fetchDeploymentReadinessProgress(deployment);
    const customizationProgress = (deployment.lastAction === 'customize' && ['customizing', 'failed', 'deployed', 'running', 'stopped', 'mixed'].includes(deployment.status))
      ? await fetchAnsibleCustomizationProgress(deployment)
      : null;
    const vmProgressSource = customizationProgress ?? readinessProgress;
    const derivedDeploymentStatus = deriveDeploymentStatusFromResources(
      deployment.status,
      vmPlan.vms.map(vm => vm.vmid),
      resourceByVmid
    );
    const effectiveDeploymentStatus = applyReadinessStatusOverride(
      deployment,
      derivedDeploymentStatus,
      readinessProgress
    );
    const runtimeDeployment = {
      ...deployment,
      status: effectiveDeploymentStatus
    };

    const vmStates = await buildDeploymentVmRuntimeStates({
      deployment: runtimeDeployment,
      vmPlan,
      resourceByVmid: resourceByVmid ?? new Map(),
      readyVmids: vmProgressSource.readyVmids,
      startedVmids: vmProgressSource.startedVmids,
      failedVmids: vmProgressSource.failedVmids,
      operationTargetVmids: vmProgressSource.targetVmids
    });
    const activeWorkstationNumbers = deriveTargetWorkstationNumbers(vmPlan, vmProgressSource.targetVmids);
    const snapshots = new Map();
    const snapshotEnv = readTerraformEnvSettings();
    // Bound inventory concurrency for large deployments.
    let snapshotIndex = 0;
    await Promise.all(Array.from({ length: Math.min(4, vmStates.length) }, async () => {
      while (snapshotIndex < vmStates.length) {
        const { vm, resource } = vmStates[snapshotIndex++];
        if (!resource?.node || !isQemuResource(resource)) continue;
        try {
          snapshots.set(Number(vm.vmid), await getVmSnapshot(
            (apiPath, options) => requestProxmoxJson(snapshotEnv, apiPath, { ...options, timeoutMs: 10000 }), resource
          ));
        } catch {
          snapshots.set(Number(vm.vmid), { error: 'Snapshot status unavailable' });
        }
      }
    }));


    res.set('Cache-Control', 'no-store');
    res.json({
      deployment: {
        id: deployment.id,
        deploymentNumber: deployment.deploymentNumber,
        status: effectiveDeploymentStatus,
        lastAction: deployment.lastAction,
        teacher: deployment.teacher,
        teacherEmail: deployment.teacherEmail,
        blueprintName: deployment.blueprint.name,
        testMode: deployment.testMode,
        classroomName: deployment.classroom.name,
        canManageSnapshots: canManageDeployment(req, deployment) && !deploymentBusyStatuses.has(effectiveDeploymentStatus),
        canRedeployWorkstations: workstationRedeployableStatuses.has(effectiveDeploymentStatus) && canManageDeployment(req, deployment),
        busy: deploymentBusyStatuses.has(effectiveDeploymentStatus),
        activeWorkstationNumbers
      },
      vms: vmStates.map(({ vm, resource, guestStarted, guestReady, guestFailed }) => {
        return {
          id: vm.id,
          name: vm.name,
          vmid: vm.vmid,
          workstationNumber: resolveWorkstationNumberFromVmId(vm.id),
          osType: vm.osType,
          vlanTag: vm.vlanTag,
          ipAddress: buildDeploymentVmIpAddress(vm),
          username: isWindowsOsType(vm.osType)
            ? getWindowsAdminUsername(vm.language)
            : String(blueprint.linuxDefaultUsername ?? 'ubuntu').trim() || 'ubuntu',
          password: vm.windowsAdminPassword ?? '',
          state: inferDeploymentVmStatus({
            deploymentStatus: effectiveDeploymentStatus,
            vm,
            resource,
            guestStarted,
            guestReady,
            guestFailed
          }),
          guestStarted,
          guestReady,
          customization: customizationProgress?.results?.find(result => Number(result.vmid) === Number(vm.vmid)) ?? null,
          snapshot: snapshots.get(Number(vm.vmid)) ?? null,
          proxmoxStatus: resource?.status ?? null,
          node: resource?.node ?? null
        };
      })
    });
  })
);

const csvCell = value => {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

app.get(
  '/api/lifecycle/deployments/:id/vms.csv',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const deployment = await fetchDeploymentById(req.params.id);
    if (!deployment) {
      res.status(404).json({ error: 'deployment not found' });
      return;
    }
    const blueprint = await fetchBlueprintById(deployment.blueprint.id);
    const classroom = await fetchClassroomById(deployment.classroom.id);
    const vmPlan = await buildEffectiveDeploymentPayload({
      deploymentId: deployment.id, testMode: deployment.testMode,
      blueprint,
      classroom,
      teacher: deployment.teacher,
      workstationPasswords: deployment.workstationPasswords
    });
    let resourceByVmid = new Map();
    try {
      const resources = await fetchClusterVmResources({ context: `CSV export deployment ${deployment.id}` });
      resourceByVmid = new Map(resources.map(resource => [Number(resource.vmid), resource]));
    } catch (error) {
      console.error(`Unable to fetch Proxmox VM resources for CSV export ${deployment.id}`, error);
    }
    const rows = [
      ['Deployment', 'Classroom', 'Workplace', 'VM name', 'VMID', 'OS', 'Username', 'Password', 'IP address', 'VLAN', 'Proxmox node'],
      ...vmPlan.vms.map(vm => {
        const resource = resourceByVmid.get(Number(vm.vmid));
        return [
          deployment.deploymentNumber,
          deployment.classroom.name,
          resolveWorkstationNumberFromVmId(vm.id),
          vm.name,
          vm.vmid,
          vm.osType,
          isWindowsOsType(vm.osType)
            ? getWindowsAdminUsername(vm.language)
            : String(blueprint.linuxDefaultUsername ?? 'ubuntu').trim() || 'ubuntu',
          vm.windowsAdminPassword,
          buildDeploymentVmIpAddress(vm),
          vm.vlanTag,
          resource?.node ?? ''
        ];
      })
    ];
    const csv = `\uFEFF${rows.map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="lab-${deployment.deploymentNumber}-vms.csv"`,
      'Cache-Control': 'no-store'
    });
    res.send(csv);
  })
);

// Poll Proxmox tasks separately to avoid holding HTTP requests open.
for (const method of ['get', 'post']) {
  app[method](
    '/api/lifecycle/deployments/:id/vms/:vmid/snapshot',
    auth.requireRole(auth.ROLE_GROUPS.LABS),
    wrapAsync(async (req, res) => {
      const vmid = Number(req.params.vmid);
      if (!Number.isInteger(vmid) || vmid <= 0) return res.status(400).json({ error: 'invalid vmid' });
      const deployment = await fetchDeploymentById(req.params.id);
      if (!deployment) return res.status(404).json({ error: 'deployment not found' });
      if (!canManageDeployment(req, deployment)) return denyDeploymentManagement(res);
      if (method === 'post' && deploymentBusyStatuses.has(deployment.status)) {
        return res.status(409).json({ error: 'deployment already has an operation in progress' });
      }
      const blueprint = await fetchBlueprintById(deployment.blueprint.id);
      const classroom = await fetchClassroomById(deployment.classroom.id);
      const plan = await buildEffectiveDeploymentPayload({ deploymentId: deployment.id, testMode: deployment.testMode, blueprint, classroom, teacher: deployment.teacher });
      if (!plan.vms.some(vm => Number(vm.vmid) === vmid)) return res.status(404).json({ error: 'VM not found in deployment plan' });
      try {
        const resources = await fetchClusterVmResources({ context: 'VM snapshot' });
        const resource = resources.find(vm => Number(vm.vmid) === vmid && isQemuResource(vm));
        if (!resource?.node) return res.status(404).json({ error: 'VM not found in Proxmox cluster' });
        const env = readTerraformEnvSettings();
        assertRequiredTerraformEnvSettings(env);
        const ownershipError = await checkPoolVmOwnership(env, resource.node, plan.vms.find(vm => Number(vm.vmid) === vmid));
        if (ownershipError) return res.status(409).json({ error: ownershipError });
        const request = (apiPath, options) => requestProxmoxJson(env, apiPath, { ...options, timeoutMs: 15000 });
        res.set('Cache-Control', 'no-store');
        if (method === 'get') return res.json(await getVmSnapshotTask(request, resource, req.query.task));
        return res.status(202).json(await startVmSnapshotAction(request, resource, req.body?.action));
      } catch (error) {
        return res.status([400, 409].includes(error.statusCode) ? error.statusCode : 502).json({ error: error.message });
      }
    })
  );
}

app.post(
  '/api/lifecycle/deployments/:id/vms/:vmid/reset-ip',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const vmid = Number(req.params.vmid);
    if (!Number.isInteger(vmid) || vmid <= 0) {
      res.status(400).json({ error: 'invalid vmid' });
      return;
    }

    const deployment = await fetchDeploymentById(req.params.id);
    if (!deployment) {
      res.status(404).json({ error: 'deployment not found' });
      return;
    }

    const blueprint = await fetchBlueprintById(deployment.blueprint.id);
    const classroom = await fetchClassroomById(deployment.classroom.id);
    const vmPlan = await buildEffectiveDeploymentPayload({ deploymentId: deployment.id, testMode: deployment.testMode, blueprint, classroom, teacher: deployment.teacher });

    const targetVm = vmPlan.vms.find(vm => Number(vm.vmid) === vmid);
    if (!targetVm) {
      res.status(404).json({ error: 'VM not found in deployment plan' });
      return;
    }

    const targetIp = buildDeploymentVmIpAddress(targetVm);
    if (targetIp === 'dhcp' || targetIp === 'n/a') {
      res.status(400).json({ error: 'VM does not have a static IP configured' });
      return;
    }

    const envSettings = readTerraformEnvSettings();
    assertRequiredTerraformEnvSettings(envSettings);

    let vmResource;
    try {
      const resources = await fetchClusterVmResources({ context: `reset-ip vmid ${vmid}` });
      vmResource = resources.find(r => Number(r.vmid) === vmid);
    } catch {
      res.status(502).json({ error: 'Unable to reach Proxmox cluster' });
      return;
    }

    if (!vmResource) {
      res.status(404).json({ error: 'VM not found in Proxmox cluster' });
      return;
    }
    if (vmResource.status !== 'running') {
      res.status(409).json({ error: 'VM must be running to reset IP' });
      return;
    }

    // Windows pool (P5): sensitive operation only on the VM that carries the marker of its slot.
    const ownershipError = await checkPoolVmOwnership(envSettings, vmResource.node, targetVm);
    if (ownershipError) {
      res.status(409).json({ error: ownershipError });
      return;
    }

    const node = vmResource.node;
    const maskBits = parseVlanMaskBits(classroom.networkVlanMask ?? '/24') ?? 24;
    // Match deployment's per-workplace gateway, including subnets smaller than /24.
    const subnetSize = 2 ** (32 - maskBits);
    const ipParts = targetIp.split('.').map(Number);
    const gatewayHost = Number(String(classroom.networkGateway).split('.').at(-1));
    const gatewayOctet = Math.floor(ipParts[3] / subnetSize) * subnetSize + gatewayHost % subnetSize;
    const gateway = [...ipParts.slice(0, 3), gatewayOctet].join('.');
    const osType = String(targetVm.osType ?? '');
    const isWindows = ['windows11', 'windows-server'].includes(osType);

    let command;
    if (isWindows) {
      const psScript = [
        `$ErrorActionPreference = 'Stop'`,
        `$idx = (Get-NetAdapter | Where-Object {$_.Status -eq 'Up'} | Select-Object -First 1).ifIndex`,
        `if ($null -eq $idx) { throw 'No active network adapter found' }`,
        `Set-NetIPInterface -InterfaceIndex $idx -AddressFamily IPv4 -Dhcp Disabled`,
        `Get-NetIPAddress -AddressFamily IPv4 | Where-Object {$_.InterfaceIndex -eq $idx} | Remove-NetIPAddress -Confirm:$false`,
        `Get-NetRoute -AddressFamily IPv4 | Where-Object {$_.InterfaceIndex -eq $idx -and $_.DestinationPrefix -eq '0.0.0.0/0'} | Remove-NetRoute -Confirm:$false`,
        `New-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 -IPAddress '${targetIp}' -PrefixLength ${maskBits} -DefaultGateway '${gateway}' | Out-Null`,
        `Set-DnsClientServerAddress -InterfaceIndex $idx -ServerAddresses ('195.186.4.162', '195.186.4.163')`,
        `$iface = Get-NetIPInterface -InterfaceIndex $idx -AddressFamily IPv4`,
        `$address = Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 | Where-Object {$_.IPAddress -eq '${targetIp}' -and $_.PrefixLength -eq ${maskBits}}`,
        `if ($iface.Dhcp -ne 'Disabled' -or -not $address) { throw 'Static IPv4 configuration verification failed' }`,
      ].join('; ');
      command = ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', `try { ${psScript} } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }`];
    } else {
      const bashScript = [
        `set -e`,
        `IFACE=$(ip -o link show | awk '$2~/^e/{gsub(":","", $2); print $2; exit}')`,
        `NETPLAN_FILE=$(grep -rl "$IFACE" /etc/netplan/ 2>/dev/null | grep '\\.yaml$' | head -1 || true)`,
        `if [ -z "$NETPLAN_FILE" ]; then NETPLAN_FILE=$(ls /etc/netplan/*.yaml 2>/dev/null | head -1 || true); fi`,
        `if [ -z "$NETPLAN_FILE" ]; then NETPLAN_FILE=/etc/netplan/50-cloud-init.yaml; fi`,
        `printf 'network:\\n  version: 2\\n  ethernets:\\n    %s:\\n      dhcp4: no\\n      addresses: [${targetIp}/${maskBits}]\\n      routes:\\n        - to: default\\n          via: ${gateway}\\n      nameservers:\\n        addresses: [195.186.4.162, 195.186.4.163]\\n' "$IFACE" > "$NETPLAN_FILE"`,
        `chmod 600 "$NETPLAN_FILE"`,
        `netplan apply`,
      ].join('; ');
      command = ['/bin/bash', '-c', bashScript];
    }

    let pid;
    try {
      const execPayload = await requestProxmoxJson(
        envSettings,
        `nodes/${encodeURIComponent(node)}/qemu/${vmid}/agent/exec`,
        { method: 'POST', body: { command }, timeoutMs: 10000 }
      );
      pid = execPayload?.data?.pid;
    } catch (error) {
      console.error(`Guest agent exec failed for vmid ${vmid}:`, error);
      let detail = error.message;
      try { detail = JSON.parse(error.responseBody)?.errors ?? detail; } catch { /* noop */ }
      res.status(502).json({ error: `Guest agent exec failed: ${detail}` });
      return;
    }

    if (!pid) {
      res.status(502).json({ error: 'Guest agent did not return a PID' });
      return;
    }

    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      await sleep(1500);
      let execStatus;
      try {
        const statusPayload = await requestProxmoxJson(
          envSettings,
          `nodes/${encodeURIComponent(node)}/qemu/${vmid}/agent/exec-status?pid=${pid}`,
          { timeoutMs: 8000 }
        );
        execStatus = statusPayload?.data ?? {};
      } catch {
        continue;
      }

      if (execStatus.exited) {
        const exitCode = execStatus.exitcode ?? execStatus['exit-code'] ?? -1;
        if (exitCode === 0) {
          res.json({ success: true, ip: targetIp });
        } else {
          const details = String(execStatus['err-data'] || execStatus['out-data'] || `Exit code: ${exitCode}`).trim();
          res.status(422).json({ error: 'IP reset command failed', details });
        }
        return;
      }
    }

    res.status(504).json({ error: 'IP reset timed out waiting for command completion' });
  })
);

app.post(
  '/api/lifecycle/deployments/:id/vms/:vmid/reset-password',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const vmid = Number(req.params.vmid);
    if (!Number.isInteger(vmid) || vmid <= 0) {
      res.status(400).json({ error: 'invalid vmid' });
      return;
    }

    const deployment = await fetchDeploymentById(req.params.id);
    if (!deployment) {
      res.status(404).json({ error: 'deployment not found' });
      return;
    }

    const blueprint = await fetchBlueprintById(deployment.blueprint.id);
    const classroom = await fetchClassroomById(deployment.classroom.id);
    const vmPlan = await buildEffectiveDeploymentPayload({
      deploymentId: deployment.id, testMode: deployment.testMode,
      blueprint,
      classroom,
      teacher: deployment.teacher,
      workstationPasswords: deployment.workstationPasswords
    });

    const targetVm = vmPlan.vms.find(vm => Number(vm.vmid) === vmid);
    if (!targetVm) {
      res.status(404).json({ error: 'VM not found in deployment plan' });
      return;
    }

    const password = String(targetVm.windowsAdminPassword ?? vmPlan.windowsAdminPassword ?? '').trim();
    if (!password) {
      res.status(400).json({ error: 'No admin password configured in blueprint' });
      return;
    }

    const envSettings = readTerraformEnvSettings();
    assertRequiredTerraformEnvSettings(envSettings);

    let vmResource;
    try {
      const resources = await fetchClusterVmResources({ context: `reset-password vmid ${vmid}` });
      vmResource = resources.find(r => Number(r.vmid) === vmid);
    } catch {
      res.status(502).json({ error: 'Unable to reach Proxmox cluster' });
      return;
    }

    if (!vmResource) {
      res.status(404).json({ error: 'VM not found in Proxmox cluster' });
      return;
    }
    if (vmResource.status !== 'running') {
      res.status(409).json({ error: 'VM must be running to reset password' });
      return;
    }

    // Windows pool (P5): sensitive operation only on the VM that carries the marker of its slot.
    const ownershipError = await checkPoolVmOwnership(envSettings, vmResource.node, targetVm);
    if (ownershipError) {
      res.status(409).json({ error: ownershipError });
      return;
    }

    const node = vmResource.node;
    const osType = String(targetVm.osType ?? '');
    const isWindows = ['windows11', 'windows-server'].includes(osType);

    let command;
    if (isWindows) {
      const escapedUsername = String(targetVm.windowsAdminUsername ?? 'Administrator').replace(/'/g, "''");
      const escapedPassword = password.replace(/'/g, "''");
      const psScript = `Set-LocalUser -Name '${escapedUsername}' -Password (ConvertTo-SecureString '${escapedPassword}' -AsPlainText -Force)`;
      command = ['powershell.exe', '-NonInteractive', '-Command', psScript];
    } else {
      const linuxUsername = String(vmPlan.linuxDefaultUsername ?? 'ubuntu').trim();
      const b64 = Buffer.from(`${linuxUsername}:${password}`).toString('base64');
      const bashScript = `set -e; printf '%s' '${b64}' | base64 -d | chpasswd`;
      command = ['/bin/bash', '-c', bashScript];
    }

    let pid;
    try {
      const execPayload = await requestProxmoxJson(
        envSettings,
        `nodes/${encodeURIComponent(node)}/qemu/${vmid}/agent/exec`,
        { method: 'POST', body: { command }, timeoutMs: 10000 }
      );
      pid = execPayload?.data?.pid;
    } catch (error) {
      console.error(`Guest agent exec failed for vmid ${vmid}:`, error);
      let detail = error.message;
      try { detail = JSON.parse(error.responseBody)?.errors ?? detail; } catch { /* noop */ }
      res.status(502).json({ error: `Guest agent exec failed: ${detail}` });
      return;
    }

    if (!pid) {
      res.status(502).json({ error: 'Guest agent did not return a PID' });
      return;
    }

    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      await sleep(1500);
      let execStatus;
      try {
        const statusPayload = await requestProxmoxJson(
          envSettings,
          `nodes/${encodeURIComponent(node)}/qemu/${vmid}/agent/exec-status?pid=${pid}`,
          { timeoutMs: 8000 }
        );
        execStatus = statusPayload?.data ?? {};
      } catch {
        continue;
      }

      if (execStatus.exited) {
        const exitCode = execStatus.exitcode ?? execStatus['exit-code'] ?? -1;
        if (exitCode === 0) {
          res.json({ success: true });
        } else {
          const details = String(execStatus['err-data'] || execStatus['out-data'] || `Exit code: ${exitCode}`).trim();
          res.status(422).json({ error: 'Password reset command failed', details });
        }
        return;
      }
    }

    res.status(504).json({ error: 'Password reset timed out waiting for command completion' });
  })
);

app.post(
  '/api/lifecycle/deployments/:id/vms/:vmid/pause-updates',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const vmid = Number(req.params.vmid);
    if (!Number.isInteger(vmid) || vmid <= 0) {
      res.status(400).json({ error: 'invalid vmid' });
      return;
    }

    const deployment = await fetchDeploymentById(req.params.id);
    if (!deployment) {
      res.status(404).json({ error: 'deployment not found' });
      return;
    }

    const blueprint = await fetchBlueprintById(deployment.blueprint.id);
    const classroom = await fetchClassroomById(deployment.classroom.id);
    const vmPlan = await buildEffectiveDeploymentPayload({ deploymentId: deployment.id, testMode: deployment.testMode, blueprint, classroom, teacher: deployment.teacher });

    const targetVm = vmPlan.vms.find(vm => Number(vm.vmid) === vmid);
    if (!targetVm) {
      res.status(404).json({ error: 'VM not found in deployment plan' });
      return;
    }

    if (!isWindowsOsType(targetVm.osType)) {
      res.status(400).json({ error: 'Windows Update pause is only supported for Windows VMs' });
      return;
    }
    if (deploymentBusyStatuses.has(deployment.status)) {
      res.status(409).json({ error: 'deployment already has an operation in progress' });
      return;
    }

    const envSettings = readTerraformEnvSettings();
    assertRequiredTerraformEnvSettings(envSettings);

    let vmResource;
    try {
      const resources = await fetchClusterVmResources({ context: `pause-updates vmid ${vmid}` });
      vmResource = resources.find(r => Number(r.vmid) === vmid);
    } catch {
      res.status(502).json({ error: 'Unable to reach Proxmox cluster' });
      return;
    }

    if (!vmResource) {
      res.status(404).json({ error: 'VM not found in Proxmox cluster' });
      return;
    }
    if (vmResource.status !== 'running') {
      res.status(409).json({ error: 'VM must be running to pause Windows updates' });
      return;
    }

    // Windows pool (P5): sensitive operation only on the VM that carries the marker of its slot.
    const ownershipError = await checkPoolVmOwnership(envSettings, vmResource.node, targetVm);
    if (ownershipError) {
      res.status(409).json({ error: ownershipError });
      return;
    }

    const node = vmResource.node;
    // Standard pause policies: 35 days, then automatic resumption.
    // https://learn.microsoft.com/windows/deployment/update/waas-configure-wufb
    const psScript = [
      "$ErrorActionPreference = 'Stop'",
      "$path = 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\WindowsUpdate'",
      "$start = (Get-Date).ToString('yyyy-MM-dd')",
      "New-Item -Path $path -Force | Out-Null",
      "New-ItemProperty -Path $path -Name 'PauseQualityUpdatesStartTime' -Value $start -PropertyType String -Force | Out-Null",
      ...(targetVm.osType === 'windows11' ? [
        "New-ItemProperty -Path $path -Name 'PauseFeatureUpdatesStartTime' -Value $start -PropertyType String -Force | Out-Null"
      ] : []),
      "if ((Get-ItemPropertyValue -Path $path -Name 'PauseQualityUpdatesStartTime') -ne $start) { throw 'Unable to verify Windows Update pause policy' }"
    ].join('; ');
    const command = ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', psScript];

    let pid;
    try {
      const execPayload = await requestProxmoxJson(
        envSettings,
        `nodes/${encodeURIComponent(node)}/qemu/${vmid}/agent/exec`,
        { method: 'POST', body: { command }, timeoutMs: 10000 }
      );
      pid = execPayload?.data?.pid;
    } catch (error) {
      console.error(`Guest agent exec failed for vmid ${vmid}:`, error);
      let detail = error.message;
      try { detail = JSON.parse(error.responseBody)?.errors ?? detail; } catch { /* noop */ }
      res.status(502).json({ error: `Guest agent exec failed: ${detail}` });
      return;
    }

    if (!pid) {
      res.status(502).json({ error: 'Guest agent did not return a PID' });
      return;
    }

    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      await sleep(1500);
      let execStatus;
      try {
        const statusPayload = await requestProxmoxJson(
          envSettings,
          `nodes/${encodeURIComponent(node)}/qemu/${vmid}/agent/exec-status?pid=${pid}`,
          { timeoutMs: 8000 }
        );
        execStatus = statusPayload?.data ?? {};
      } catch {
        continue;
      }

      if (execStatus.exited) {
        const exitCode = execStatus.exitcode ?? execStatus['exit-code'] ?? -1;
        if (exitCode === 0) {
          res.json({ success: true, days: 35 });
        } else {
          const details = String(execStatus['err-data'] || execStatus['out-data'] || `Exit code: ${exitCode}`).trim();
          res.status(422).json({ error: 'Windows Update pause command failed', details });
        }
        return;
      }
    }

    res.status(504).json({ error: 'Windows Update pause timed out waiting for command completion' });
  })
);

app.post(
  '/api/lifecycle/deployments/:id/workstations/:workstationNumber/redeploy',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const deployment = await fetchDeploymentById(req.params.id);
    if (!deployment) {
      res.status(404).json({ error: 'deployment not found' });
      return;
    }

    if (!canManageDeployment(req, deployment)) {
      denyDeploymentManagement(res);
      return;
    }

    if (deploymentBusyStatuses.has(deployment.status)) {
      res.status(409).json({ error: 'deployment already has an operation in progress' });
      return;
    }

    const blueprint = await fetchBlueprintById(deployment.blueprint.id);
    const classroom = await fetchClassroomById(deployment.classroom.id);
    await ensureDeploymentWorkstationPasswords(deployment, classroom, blueprint.guestPasswordMode);
    const terraformBlueprintPayload = await buildEffectiveDeploymentPayload({
      deploymentId: deployment.id, testMode: deployment.testMode,
      blueprint,
      classroom,
      teacher: deployment.teacher,
      workstationPasswords: deployment.workstationPasswords
    });

    let resourceByVmid = null;
    try {
      const resources = await fetchClusterVmResources({ context: `workstation redeploy deployment ${deployment.id}` });
      resourceByVmid = new Map(resources.map(resource => [Number(resource.vmid), resource]));
    } catch (error) {
      console.error(`Unable to fetch Proxmox VM resources before workstation redeploy for deployment ${deployment.id}`, error);
    }

    const effectiveDeploymentStatus = deriveDeploymentStatusFromResources(
      deployment.status,
      terraformBlueprintPayload.vms.map(vm => vm.vmid),
      resourceByVmid
    );
    if (!workstationRedeployableStatuses.has(effectiveDeploymentStatus)) {
      res.status(409).json({ error: 'workplace redeploy is only available when the lab is running or failed' });
      return;
    }

    const requestedWorkstationNumber = Number(req.params.workstationNumber);
    if (!Number.isInteger(requestedWorkstationNumber) || requestedWorkstationNumber < 1 || requestedWorkstationNumber > classroom.workstationCount) {
      res.status(400).json({ error: 'invalid workplace number' });
      return;
    }

    const workstationNumber = String(requestedWorkstationNumber).padStart(2, '0');
    const workstationVms = terraformBlueprintPayload.vms.filter(vm => resolveWorkstationNumberFromVmId(vm.id) === workstationNumber);
    if (!workstationVms.length) {
      res.status(404).json({ error: 'workplace not found in deployment plan' });
      return;
    }

    const runId = `deployment-${deployment.id}-workstation-${workstationNumber}-${Date.now()}`;
    const updated = await updateDeploymentState({
      deploymentId: deployment.id,
      action: 'deploy',
      status: 'queued',
      jobId: runId,
      runId,
      requireNotBusy: true
    });
    if (!updated) {
      res.status(409).json({ error: 'deployment already has an operation in progress' });
      return;
    }

    const job = await queues.terraform.add(
      'apply',
      {
        action: 'deploy',
        labInstanceId: deployment.id,
        deploymentNumber: deployment.deploymentNumber,
        runId,
        deploymentId: deployment.id,
        blueprint: terraformBlueprintPayload,
        windowsAdminPassword: String(terraformBlueprintPayload.windowsAdminPassword ?? '').trim(),
        linuxDefaultUsername: String(terraformBlueprintPayload.linuxDefaultUsername ?? '').trim() || 'ubuntu',
        replaceVmids: workstationVms.map(vm => Number(vm.vmid)),
        redeployWorkstationNumber: workstationNumber
      },
      {
        attempts: 1,
        jobId: runId,
        ...queueRetention
      }
    );

    res.json({
      ok: true,
      deployment: updated,
      workstationNumber,
      jobId: job.id,
      runId
    });
  })
);

app.post(
  '/api/lifecycle/deployments/:id/resume-customization',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const deployment = await fetchDeploymentById(req.params.id);
    if (!deployment) return res.status(404).json({ error: 'deployment not found' });
    if (!canManageDeployment(req, deployment)) return denyDeploymentManagement(res);
    if (deployment.status !== 'failed' || deployment.lastAction !== 'customize') {
      return res.status(409).json({ error: 'No failed customization to resume' });
    }
    const job = await queues.ansible.getJob(String(deployment.lastJobId));
    if (!job || await job.getState() !== 'failed' || job.data.runId !== deployment.lastRunId || job.data.deploymentId !== deployment.id || !job.data.customizationResults) {
      return res.status(409).json({ error: 'Customization checkpoints are unavailable; this job cannot be resumed' });
    }
    // Compare the original run and job too: a concurrent lifecycle action invalidates this resume.
    const claim = await dbPool.query(
      "UPDATE lab_deployments SET status = 'customizing', updated_at = NOW() WHERE id = $1 AND status = 'failed' AND last_action = 'customize' AND last_job_id = $2 AND last_run_id = $3 RETURNING id",
      [deployment.id, String(job.id), deployment.lastRunId]
    );
    if (!claim.rowCount) return res.status(409).json({ error: 'Deployment changed; refresh before retrying' });
    try {
      await job.retry('failed');
    } catch (error) {
      await dbPool.query("UPDATE lab_deployments SET status = 'failed' WHERE id = $1 AND status = 'customizing' AND last_job_id = $2 AND last_run_id = $3", [deployment.id, String(job.id), deployment.lastRunId]);
      throw error;
    }
    res.json({ ok: true, jobId: job.id, runId: deployment.lastRunId });
  })
);

app.post(
  '/api/lifecycle/deployments/:id/:action',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const action = req.params.action;
    if (!['deploy', 'start', 'stop', 'destroy'].includes(action)) {
      res.status(400).json({ error: 'invalid deployment lifecycle action' });
      return;
    }

    const deployment = await fetchDeploymentById(req.params.id);
    if (!deployment) {
      res.status(404).json({ error: 'deployment not found' });
      return;
    }

    if (['deploy', 'destroy'].includes(action) && !canManageDeployment(req, deployment)) {
      denyDeploymentManagement(res);
      return;
    }

    if (deploymentBusyStatuses.has(deployment.status)) {
      res.status(409).json({ error: 'deployment already has an operation in progress' });
      return;
    }

    const blueprint = await fetchBlueprintById(deployment.blueprint.id);
    const classroom = await fetchClassroomById(deployment.classroom.id);
    if (action === 'deploy') {
      await ensureDeploymentWorkstationPasswords(deployment, classroom, blueprint.guestPasswordMode);
    }
    const runId = `deployment-${deployment.id}-${Date.now()}`;
    const jobName =
      action === 'deploy'
        ? 'apply'
        : action === 'destroy'
          ? 'destroy'
          : action;
    const terraformBlueprintPayload = await buildEffectiveDeploymentPayload({
      deploymentId: deployment.id, testMode: deployment.testMode,
      blueprint,
      classroom,
      teacher: deployment.teacher,
      workstationPasswords: deployment.workstationPasswords
    });
    if (action === 'deploy' || (action === 'destroy' && deployment.status === 'idle')) {
      const resources = await fetchClusterVmResources({ context: 'verify deployment VM presence' });
      const existingVmids = new Set(resources.map(vm => Number(vm.vmid)));
      const hasExistingVms = terraformBlueprintPayload.vms.some(vm => existingVmids.has(Number(vm.vmid)));
      if (action === 'deploy' && hasExistingVms) {
        return res.status(409).json({ error: 'VMs already exist for this lab. Refresh its state, then use Start or Stop.' });
      }
      if (action === 'destroy' && !hasExistingVms) {
        return res.status(409).json({ error: 'deployment has no VMs to destroy' });
      }
    }
    const updated = await updateDeploymentState({
      deploymentId: deployment.id,
      action,
      status: initialDeploymentStatusForAction(action),
      jobId: runId,
      runId,
      requireNotBusy: true
    });
    if (!updated) {
      res.status(409).json({ error: 'deployment already has an operation in progress' });
      return;
    }

    const job = await queues.terraform.add(
      jobName,
      {
        action,
        labInstanceId: deployment.id,
        deploymentNumber: deployment.deploymentNumber,
        runId,
        deploymentId: deployment.id,
        blueprint: terraformBlueprintPayload,
        windowsAdminPassword: String(terraformBlueprintPayload.windowsAdminPassword ?? '').trim(),
        linuxDefaultUsername: String(terraformBlueprintPayload.linuxDefaultUsername ?? '').trim() || 'ubuntu'
      },
      {
        attempts: 1,
        jobId: runId,
        ...queueRetention
      }
    );

    // Deploying, starting or stopping a lab counts as using it.
    if (['deploy', 'start', 'stop'].includes(action)) {
      await recordLabUse(dbPool, [deployment.id]).catch(error => console.warn(`Unable to record the use of lab ${deployment.id}`, error));
    }

    res.json({
      ok: true,
      deployment: updated,
      jobId: job.id,
      runId
    });
  })
);

app.delete(
  '/api/lifecycle/deployments/:id',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const deployment = await fetchDeploymentById(req.params.id);
    if (!deployment) {
      res.status(404).json({ error: 'deployment not found' });
      return;
    }

    if (!canManageDeployment(req, deployment)) {
      denyDeploymentManagement(res);
      return;
    }

    if (!['idle', 'failed', 'destroyed'].includes(deployment.status)) {
      res.status(409).json({ error: 'deployment can only be deleted when it is not deployed' });
      return;
    }

    // Windows pool (P5): a 'failed' lab can still own pool VMs -> must be destroyed first;
    // otherwise its (closed) pool rows are purged so that the RESTRICT FKs do not block deletion.
    try {
      await purgeDeploymentPoolRecords(dbPool, req.params.id);
    } catch (error) {
      if (error.code === 'POOL_VMS_LIVING') {
        res.status(409).json({ error: error.message });
        return;
      }
      throw error;
    }

    const result = await dbPool.query('DELETE FROM lab_deployments WHERE id = $1 RETURNING id', [req.params.id]);
    res.json({ ok: true, id: result.rows[0].id });
  })
);

app.get(
  '/api/templates',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    let result;
    try {
      result = await dbPool.query(
        `SELECT t.*, p.enabled AS pool_enabled, p.ready_target AS pool_ready_target,
                (SELECT COUNT(*)::int FROM windows_pool_vms v WHERE v.template_id = t.id AND v.state = 'ready') AS pool_ready
           FROM vm_templates t LEFT JOIN windows_pool_templates p ON p.template_id = t.id
          ORDER BY t.name ASC`);
    } catch (error) {
      if (error?.code !== '42P01') throw error; // pool tables absent (migration 032 not applied)
      result = await dbPool.query('SELECT * FROM vm_templates ORDER BY name ASC');
    }
    res.json(result.rows.map(mapTemplate));
  })
);

app.post(
  '/api/templates',
  auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY),
  wrapAsync(async (req, res) => {
    const parsed = templateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
      return;
    }

    const id = uuidv4();
    const result = await dbPool.query(
      `INSERT INTO vm_templates
        (id, name, description, os_type, language, proxmox_template_vmid, full_clone, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
       RETURNING *`,
      [
        id,
        parsed.data.name,
        parsed.data.description,
        parsed.data.osType,
        parsed.data.language,
        parsed.data.proxmoxTemplateVmid,
        parsed.data.fullClone
      ]
    );

    res.status(201).json(mapTemplate(result.rows[0]));
  })
);

app.put(
  '/api/templates/:id',
  auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY),
  wrapAsync(async (req, res) => {
    const parsed = templateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
      return;
    }

    const result = await dbPool.query(
      `UPDATE vm_templates
          SET name = $2,
              description = $3,
              os_type = $4,
              language = $5,
              proxmox_template_vmid = $6,
              full_clone = $7,
              updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [
        req.params.id,
        parsed.data.name,
        parsed.data.description,
        parsed.data.osType,
        parsed.data.language,
        parsed.data.proxmoxTemplateVmid,
        parsed.data.fullClone
      ]
    );

    if (!result.rowCount) {
      res.status(404).json({ error: 'vm model not found' });
      return;
    }
    // Windows pool: follows the Proxmox VMID of the model (new revision), disabled if no longer Windows.
    await syncTemplateModel(dbPool, req.params.id, { osType: parsed.data.osType, proxmoxTemplateVmid: parsed.data.proxmoxTemplateVmid });

    res.json(mapTemplate(result.rows[0]));
  })
);

app.delete(
  '/api/templates/:id',
  auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY),
  wrapAsync(async (req, res) => {
    const deploymentCount = await countDeploymentsUsingTemplate(req.params.id);
    if (deploymentCount > 0) {
      res.status(409).json({ error: 'vm model is used by an existing deployment' });
      return;
    }

    const blueprints = (await dbPool.query(
      `SELECT DISTINCT b.name FROM lab_blueprint_vms v JOIN lab_blueprints b ON b.id = v.blueprint_id WHERE v.template_id = $1 ORDER BY b.name`,
      [req.params.id])).rows.map(row => row.name);
    if (blueprints.length) {
      res.status(409).json({ error: `vm template is used by blueprint(s): ${blueprints.join(', ')}` });
      return;
    }

    // Windows pool history (destroyed VMs, configuration) removed in the same transaction:
    // it would otherwise block the deletion with a misleading "used by a blueprint" (dev 2026-11-23).
    const client = await dbPool.connect();
    try {
      await client.query('BEGIN');
      await purgeTemplatePoolHistory(client, req.params.id);
      const result = await client.query('DELETE FROM vm_templates WHERE id = $1 RETURNING id', [req.params.id]);
      if (!result.rowCount) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'vm model not found' });
        return;
      }
      await client.query('COMMIT');
      res.json({ ok: true, id: result.rows[0].id });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (error instanceof PoolAdminError) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      if (error?.code === '23503') {
        res.status(409).json({ error: `vm template is still referenced (${error.table ?? error.constraint ?? 'unknown table'})` });
        return;
      }
      throw error;
    } finally {
      client.release();
    }
  })
);

app.get('/api/blueprint-file-settings', auth.requireRole(auth.ROLE_GROUPS.LABS), (req, res) => {
  res.json({ maxBytes: maxBlueprintFileBytes });
});

app.put('/api/blueprints/:id/vms/:vmId/file', auth.requireRole(auth.ROLE_GROUPS.LABS), wrapAsync(async (req, res) => {
  if (!req.is('application/octet-stream')) {
    res.status(415).json({ error: 'File upload requires application/octet-stream' });
    return;
  }
  if (Number(req.headers['content-length']) > maxBlueprintFileBytes) {
    res.status(413).json({ error: 'File exceeds configured upload limit' });
    return;
  }
  const upload = { name: req.query.name, directory: req.query.directory };
  validateFileUpload(upload, undefined, { newFile: true });
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    await lockBlueprintFiles(client, req.params.id);
    const blueprint = await client.query('SELECT id, windows_admin_password, guest_password_mode FROM lab_blueprints WHERE id = $1 FOR UPDATE', [req.params.id]);
    if (!blueprint.rowCount) throw createErrorWithCode('Blueprint not found', 'VALIDATION');
    if (blueprint.rows[0].guest_password_mode !== 'per-workstation' && !String(blueprint.rows[0].windows_admin_password || '').trim()) throw createErrorWithCode('A lab guest password is required for file upload customization', 'VALIDATION');
    const locked = await client.query('SELECT id FROM lab_deployments WHERE blueprint_id = $1 LIMIT 1', [req.params.id]);
    if (locked.rowCount) {
      await client.query('ROLLBACK');
      res.status(409).json({ error: 'blueprint is locked because it is used by an existing deployment' });
      return;
    }
    const vm = await client.query('SELECT v.id, v.config, t.os_type FROM lab_blueprint_vms v JOIN vm_templates t ON t.id = v.template_id WHERE v.blueprint_id = $1 AND v.id = $2', [req.params.id, req.params.vmId]);
    if (!vm.rowCount) throw createErrorWithCode('Blueprint VM not found', 'VALIDATION');
    validateFileUpload(upload, vm.rows[0].os_type, { newFile: true });
    const files = getFileUploads(vm.rows[0].config);
    const replaceId = req.query.replaceId;
    if (replaceId !== undefined && (typeof replaceId !== 'string' || !files.some(file => file.id === replaceId))) {
      throw createErrorWithCode('Uploaded file to replace was not found on this VM', 'VALIDATION');
    }
    const stored = await receiveBlueprintFile(req, req.params.id, {
      expectedBytes: req.headers['content-length'] === undefined ? null : Number(req.headers['content-length'])
    });
    const metadata = { ...upload, ...stored };
    const nextFiles = replaceId ? files.map(file => file.id === replaceId ? metadata : file) : [...files, metadata];
    await client.query("UPDATE lab_blueprint_vms SET config = jsonb_set(config - 'fileUpload', '{fileUploads}', $3::jsonb), updated_at = NOW() WHERE blueprint_id = $1 AND id = $2", [req.params.id, req.params.vmId, JSON.stringify(nextFiles)]);
    await client.query('UPDATE lab_blueprints SET updated_at = NOW() WHERE id = $1', [req.params.id]);
    await client.query('COMMIT');
    res.json(metadata);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await cleanupBlueprintFiles(dbPool, req.params.id).catch(error => console.error('Blueprint file cleanup failed; scheduled cleanup will retry', error));
  }
}));

app.get(
  '/api/blueprints',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const result = await dbPool.query(
      `SELECT
         b.id,
         b.name,
         b.description,
         b.course_id,
         b.teacher_email,
         b.guest_password_mode,
         b.status,
         b.created_at,
         b.updated_at,
         c.course_number,
         c.description AS course_description,
         t.initials AS teacher_initials,
         t.first_name AS teacher_first_name,
         t.last_name AS teacher_last_name,
         t.display_name AS teacher_display_name,
         (SELECT AVG(EXTRACT(EPOCH FROM (h.finished_at - h.started_at)) * 1000)
          FROM blueprint_deployment_durations h WHERE h.blueprint_id = b.id AND h.finished_at IS NOT NULL) AS average_deployment_ms,
         (SELECT COUNT(*) FROM blueprint_deployment_durations h
          WHERE h.blueprint_id = b.id AND h.finished_at IS NOT NULL) AS deployment_duration_samples,
         COUNT(v.id) AS vm_count,
         (
           SELECT COALESCE(json_agg(preview ORDER BY preview.vm_order, preview.id), '[]'::json)
           FROM (
             SELECT pv.id, pv.name, pt.os_type AS "osType", pv.vm_order
             FROM lab_blueprint_vms pv
             JOIN vm_templates pt ON pt.id = pv.template_id
             WHERE pv.blueprint_id = b.id
             ORDER BY pv.vm_order, pv.id
             LIMIT 4
           ) preview
         ) AS preview_vms,
         (
           SELECT COUNT(*)::int
           FROM lab_deployments d
           WHERE d.blueprint_id = b.id
         ) AS deployment_count
       FROM lab_blueprints b
       LEFT JOIN courses c ON c.id = b.course_id
       LEFT JOIN teachers t ON t.email = b.teacher_email
       LEFT JOIN lab_blueprint_vms v ON v.blueprint_id = b.id
       GROUP BY b.id, c.id, c.course_number, c.description, t.email, t.initials, t.first_name, t.last_name, t.display_name
       ORDER BY b.updated_at DESC, b.name ASC`
    );
    res.json(result.rows.map(mapBlueprintSummary));
  })
);

app.post('/api/blueprints/:id/duplicate', auth.requireRole(auth.ROLE_GROUPS.LABS), wrapAsync(async (req, res) => {
  const id = uuidv4();
  const teacherEmail = await upsertTeacher(req.session?.user);
  const client = await dbPool.connect();
  let committed = false;
  try {
    await client.query('BEGIN');
    // Match the file mutation/cleanup locks so a concurrent upload or deletion cannot invalidate the copy.
    await lockBlueprintFiles(client, req.params.id);
    await lockBlueprintFiles(client, id);
    const source = await client.query('SELECT id FROM lab_blueprints WHERE id = $1 FOR SHARE', [req.params.id]);
    if (!source.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'blueprint not found' });
    }
    await client.query(`INSERT INTO lab_blueprints
      (id, name, description, course_id, teacher_email, status, windows_admin_password, guest_password_mode, linux_default_username, created_at, updated_at)
      SELECT $2, name || ' (copy)', description, course_id, $3, 'draft', windows_admin_password, guest_password_mode, linux_default_username, NOW(), NOW()
      FROM lab_blueprints WHERE id = $1`, [req.params.id, id, teacherEmail]);
    const machines = await client.query('SELECT * FROM lab_blueprint_vms WHERE blueprint_id = $1 ORDER BY vm_order', [req.params.id]);
    const copied = new Set();
    for (const machine of machines.rows) {
      for (const file of getFileUploads(machine.config)) {
        validateFileUpload(file);
        if (copied.has(file.id)) continue;
        await fs.mkdir(blueprintFileDirectory(id), { recursive: true, mode: 0o700 });
        await fs.copyFile(path.join(blueprintFileDirectory(req.params.id), file.id), path.join(blueprintFileDirectory(id), file.id));
        copied.add(file.id);
      }
      await client.query(`INSERT INTO lab_blueprint_vms (id, blueprint_id, template_id, name, vm_order, config, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW())`, [uuidv4(), id, machine.template_id, machine.name, machine.vm_order, machine.config]);
    }
    await client.query('COMMIT'); committed = true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    if (!committed) await cleanupBlueprintFiles(dbPool, id);
  }
  res.status(201).json(await fetchBlueprintById(id));
}));

app.get(
  '/api/blueprints/:id',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const blueprint = await fetchBlueprintById(req.params.id);
    if (!blueprint) {
      res.status(404).json({ error: 'blueprint not found' });
      return;
    }
    res.json(blueprint);
  })
);

app.post(
  '/api/blueprints',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const parsed = blueprintSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
      return;
    }

    await validateBlueprintGuestPassword(parsed.data);
    const course = await fetchCourseById(parsed.data.courseId);
    if (!course) {
      res.status(404).json({ error: 'module not found' });
      return;
    }
    const teacherEmail = await upsertTeacher(req.session?.user);
    const blueprint = await persistBlueprint(uuidv4(), parsed.data, teacherEmail);
    res.status(201).json(blueprint);
  })
);

app.put(
  '/api/blueprints/:id',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const parsed = blueprintSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ errors: parsed.error.flatten().fieldErrors });
      return;
    }

    const existing = await fetchBlueprintById(req.params.id);
    if (!existing) {
      res.status(404).json({ error: 'blueprint not found' });
      return;
    }
    if (existing.isLocked) {
      res.status(409).json({ error: 'blueprint is locked because it is used by an existing deployment' });
      return;
    }

    await validateBlueprintGuestPassword(parsed.data);
    const course = await fetchCourseById(parsed.data.courseId);
    if (!course) {
      res.status(404).json({ error: 'module not found' });
      return;
    }

    const blueprint = await persistBlueprint(req.params.id, parsed.data, existing.teacherEmail);
    res.json(blueprint);
  })
);

app.delete(
  '/api/blueprints/:id',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const deploymentCount = await countDeploymentsUsingBlueprint(req.params.id);
    if (deploymentCount > 0) {
      res.status(409).json({ error: 'blueprint is used by an existing deployment' });
      return;
    }

    const client = await dbPool.connect();
    let result;
    try {
      await client.query('BEGIN');
      await lockBlueprintFiles(client, req.params.id);
      result = await client.query('DELETE FROM lab_blueprints WHERE id = $1 RETURNING id', [req.params.id]);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
    await cleanupBlueprintFiles(dbPool, req.params.id);
    if (!result.rowCount) {
      res.status(404).json({ error: 'blueprint not found' });
      return;
    }
    res.json({ ok: true, id: result.rows[0].id });
  })
);

app.get(
  '/api/lifecycle/labs',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const result = await dbPool.query(
      `SELECT
         b.id,
         b.name,
         b.description,
         b.updated_at,
         COUNT(v.id) AS vm_count,
         l.status AS lifecycle_status,
         l.last_action,
         l.last_job_id,
         l.last_run_id,
         l.updated_at AS lifecycle_updated_at
       FROM lab_blueprints b
       LEFT JOIN lab_blueprint_vms v ON v.blueprint_id = b.id
       LEFT JOIN lab_blueprint_lifecycle l ON l.blueprint_id = b.id
       GROUP BY
         b.id,
         b.name,
         b.description,
         b.updated_at,
         l.status,
         l.last_action,
         l.last_job_id,
         l.last_run_id,
         l.updated_at
       ORDER BY b.updated_at DESC, b.name ASC`
    );

    res.json(
      result.rows.map(row => ({
        id: row.id,
        name: row.name,
        description: row.description ?? '',
        vmCount: Number(row.vm_count ?? 0),
        updatedAt: row.updated_at?.toISOString?.() ?? row.updated_at,
        lifecycle: {
          status: row.lifecycle_status ?? 'idle',
          lastAction: row.last_action ?? null,
          lastJobId: row.last_job_id ?? null,
          lastRunId: row.last_run_id ?? null,
          updatedAt: row.lifecycle_updated_at?.toISOString?.() ?? row.lifecycle_updated_at ?? null
        }
      }))
    );
  })
);

app.post(
  '/api/lifecycle/labs/:id/:action',
  auth.requireRole(auth.ROLE_GROUPS.LABS),
  wrapAsync(async (req, res) => {
    const action = req.params.action;
    if (!['deploy', 'destroy', 'start', 'stop'].includes(action)) {
      res.status(400).json({ error: 'invalid lifecycle action' });
      return;
    }

    const blueprint = await fetchBlueprintById(req.params.id);
    if (!blueprint) {
      res.status(404).json({ error: 'blueprint not found' });
      return;
    }

    const runId = `blueprint-${blueprint.id}-${Date.now()}`;
    const jobName =
      action === 'deploy'
        ? 'apply'
        : action === 'destroy'
          ? 'destroy'
          : action;
    const terraformBlueprintPayload = buildTerraformBlueprintPayload(blueprint);
    const job = await queues.terraform.add(
      jobName,
      {
        action,
        labInstanceId: blueprint.id,
        runId,
        blueprint: terraformBlueprintPayload,
        windowsAdminPassword: String(terraformBlueprintPayload.windowsAdminPassword ?? '').trim(),
        linuxDefaultUsername: String(terraformBlueprintPayload.linuxDefaultUsername ?? '').trim() || 'ubuntu'
      },
      {
        attempts: 1,
        ...queueRetention
      }
    );

    let lifecycle = null;
    try {
      lifecycle = await upsertLifecycleState({
        blueprintId: blueprint.id,
        action,
        status: lifecycleStatusFromAction(action),
        jobId: String(job.id),
        runId
      });
    } catch (error) {
      console.error('Unable to persist lifecycle state after queueing job', error);
    }

    res.json({
      ok: true,
      action,
      blueprintId: blueprint.id,
      jobId: job.id,
      runId,
      lifecycle
    });
  })
);

app.get('/api/queues', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), async (req, res) => {
  try {
    const payload = [];
    for (const [name, queue] of Object.entries(queues)) {
      const counts = await queue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed');
      payload.push({ name, ...counts });
    }
    res.json(payload);
  } catch (err) {
    console.error('Unable to fetch queues', err);
    res.status(500).json({ error: 'unable to fetch queue stats' });
  }
});

app.get('/api/jobs', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), async (req, res) => {
  try {
    const payload = [];
    for (const [name, queue] of Object.entries(queues)) {
      const jobs = await queue.getJobs(['active', 'waiting', 'delayed', 'completed', 'failed'], 0, 49, true);
      for (const job of jobs) {
        const state = await job.getState();
        const createdAt = job.timestamp ? new Date(job.timestamp).toISOString() : null;
        const startedAt = job.processedOn ? new Date(job.processedOn).toISOString() : null;
        const finishedAt = job.finishedOn ? new Date(job.finishedOn).toISOString() : null;
        const durationMs =
          job.processedOn && job.finishedOn
            ? Math.max(0, job.finishedOn - job.processedOn)
            : job.processedOn
              ? Math.max(0, Date.now() - job.processedOn)
              : null;
        const blueprint = job.data?.blueprint ?? null;
        const deploymentNumber = job.data?.deploymentNumber ?? null;
        const associatedLab =
          blueprint?.name && blueprint?.classroomName
            ? `${blueprint.name} @ ${blueprint.classroomName}`
            : blueprint?.name ?? job.data?.labInstanceId ?? 'n/a';

        payload.push({
          id: String(job.id),
          queue: queue.name,
          queueKey: name,
          name: job.name,
          state,
          action: job.data?.action ?? job.name,
          associatedLab,
          deploymentNumber: deploymentNumber == null ? null : Number(deploymentNumber),
          deploymentId: job.data?.deploymentId ?? null,
          runId: job.data?.runId ?? null,
          createdAt,
          startedAt,
          finishedAt,
          durationMs,
          attemptsMade: job.attemptsMade ?? 0,
          failedReason: job.failedReason ?? null
        });
      }
    }

    payload.sort((a, b) => new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime());
    res.json(payload);
  } catch (err) {
    console.error('Unable to fetch jobs', err);
    res.status(500).json({ error: 'unable to fetch jobs' });
  }
});

app.post('/api/jobs/clear-history', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), wrapAsync(async (_req, res) => {
  const summary = {};
  for (const [name, queue] of Object.entries(queues)) {
    let removed = 0;
    for (const status of ['completed', 'failed']) {
      while (true) {
        const deleted = await queue.clean(0, 1000, status);
        removed += deleted.length;
        if (!deleted.length) break;
      }
    }
    summary[name] = { removed };
  }
  res.json({ ok: true, queues: summary });
}));

app.post('/api/jobs/cancel-all', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), async (req, res) => {
  try {
    const pausedQueues = new Set();
    for (const [name, queue] of Object.entries(queues)) {
      if (await queue.isPaused()) pausedQueues.add(name);
    }
    const workerStates = Object.fromEntries(
      await Promise.all(
        Object.keys(queueNames).map(async workerName => {
          const state = await redisClient.hGetAll(`worker:${workerName}`);
          return [workerName, state.status || 'unknown'];
        })
      )
    );

    try {
      for (const [workerName, queue] of Object.entries(queues)) {
        await queue.pause();
        if (workerStates[workerName] === 'running') {
          await redisClient.publish(`control:${workerName}`, 'pause');
        }
      }

      await Promise.all(
        Object.keys(queueNames).map(workerName => redisClient.publish(`control:${workerName}`, 'cancel-active'))
      );

      const summary = {};
      for (const [name, queue] of Object.entries(queues)) {
        let removed = 0;
        const activeJobsBeforeStop = await queue.getJobs(['active'], 0, 99, true);
        const stopped = activeJobsBeforeStop.length;

        for (let attempt = 0; attempt < 20; attempt += 1) {
          const activeJobs = await queue.getJobs(['active'], 0, 0, true);
          if (!activeJobs.length) break;
          await sleep(250);
        }

        while (true) {
          const pendingJobs = await queue.getJobs(['paused', 'waiting', 'delayed'], 0, 99, true);
          if (!pendingJobs.length) break;
          await Promise.all(
            pendingJobs.map(async job => {
              await job.remove();
              removed += 1;
            })
          );
        }

        summary[name] = { removed, stopped };
      }

      // Windows pool (P6): the cancelled labs must not keep an open request (reserved VMs
      // blocked forever). Intact VMs go back to the stock, the others are destroyed.
      const interrupted = await dbPool.query(
        'SELECT id FROM lab_deployments WHERE status = ANY($1::text[])', [Array.from(TRANSIENT_DEPLOYMENT_STATUSES)]);
      for (const { id } of interrupted.rows) {
        await cancelDeploymentPoolRequests({ db: dbPool, proxmox: getDashboardPoolProxmox(), deploymentId: id })
          .catch(error => console.warn(`Windows pool: unable to cancel the requests of lab ${id}: ${error.message}`));
      }

      await resetTransientLifecycleStates();

      res.json({ ok: true, queues: summary });
    } finally {
      for (const [workerName, queue] of Object.entries(queues)) {
        if (!pausedQueues.has(workerName)) await queue.resume();
        if (workerStates[workerName] === 'running') {
          await redisClient.publish(`control:${workerName}`, 'resume');
        }
      }
    }
  } catch (err) {
    console.error('Unable to cancel jobs', err);
    res.status(500).json({ error: 'unable to cancel jobs' });
  }
});

app.get('/api/workers', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), async (req, res) => {
  try {
    const workers = [];
    for (const workerName of Object.keys(queueNames)) {
      const state = await redisClient.hGetAll(`worker:${workerName}`);
      workers.push({
        name: workerName,
        status: state.status || 'unknown',
        lastHeartbeat: state.lastHeartbeat ? new Date(Number(state.lastHeartbeat)).toISOString() : null
      });
    }
    res.json(workers);
  } catch (err) {
    console.error('Unable to fetch workers', err);
    res.status(500).json({ error: 'unable to fetch worker statuses' });
  }
});

// ---------------------------------------------------------------------------
// Windows pool administration (lot P6)
// ---------------------------------------------------------------------------
let dashboardPoolProxmox = null;
const getDashboardPoolProxmox = () => {
  if (!dashboardPoolProxmox) {
    const env = readTerraformEnvSettings();
    dashboardPoolProxmox = createPoolProxmox(createHttpRequest({
      apiUrl: env.proxmox_api_url, tokenId: env.proxmox_api_token_id,
      tokenSecret: env.proxmox_api_token_secret, tlsInsecure: env.proxmox_tls_insecure
    }));
  }
  return dashboardPoolProxmox;
};
const sendPoolAdminError = (res, error) => {
  if (error instanceof PoolAdminError) {
    // Traced: an admin refusal must stay diagnosable even if the page does not show it.
    console.warn(`[windows-pool] ${res.req?.method ?? ''} ${res.req?.originalUrl ?? ''} refused: ${error.code} ${error.message}`);
    return res.status(error.status).json({ error: error.message, code: error.code });
  }
  throw error;
};

app.get('/api/windows-pool', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), wrapAsync(async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await getPoolOverview(dbPool));
}));

app.put('/api/windows-pool/settings', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), wrapAsync(async (req, res) => {
  try { await updatePoolSettings(dbPool, req.body ?? {}); } catch (error) { return sendPoolAdminError(res, error); }
  res.json(await getPoolOverview(dbPool));
}));

// Storage of the disk of a Proxmox template ("ceph-pool:base-147-disk-0,..." -> "ceph-pool"): the
// linked clones of the pool live on it. null if unknown (template absent, Proxmox unreachable).
const detectTemplateStorage = async vmid => {
  try {
    const proxmox = getDashboardPoolProxmox();
    const guest = await proxmox.findGuest(vmid);
    if (!guest) return null;
    const storage = templateDiskStorage(await proxmox.getConfig(guest.node, vmid));
    if (!storage) console.warn(`Proxmox template ${vmid}: no system disk found to deduce its storage`);
    return storage;
  } catch (error) {
    console.warn(`Unable to detect the storage of Proxmox template ${vmid}: ${error.message}`);
    return null;
  }
};

// VM Models page (user decision 2026-11-21): Enable/Disable + number of ready VMs of a Windows model.
app.put('/api/templates/:id/windows-pool', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), wrapAsync(async (req, res) => {
  const body = { enabled: req.body?.enabled === true, readyTarget: Number(req.body?.readyTarget ?? 0) };
  if (body.enabled) {
    // No pool storage yet (global setting, migration 037): the one of this Proxmox template.
    const poolStorage = (await dbPool.query('SELECT storage FROM windows_pool_settings WHERE id')).rows[0]?.storage ?? null;
    if (!poolStorage) {
      const template = (await dbPool.query('SELECT proxmox_template_vmid FROM vm_templates WHERE id = $1', [req.params.id])).rows[0];
      const storage = template ? await detectTemplateStorage(template.proxmox_template_vmid) : null;
      if (storage) body.storage = storage;
    }
  }
  let result;
  try { result = await setTemplatePool(dbPool, req.params.id, body); } catch (error) { return sendPoolAdminError(res, error); }
  res.json({ ...result, overview: await getPoolOverview(dbPool) });
}));

app.put('/api/windows-pool/limits', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), wrapAsync(async (req, res) => {
  try {
    await updateOperationLimit(dbPool, { category: req.body?.category, scope: req.body?.scope ?? 'cluster', maxActive: Number(req.body?.maxActive) });
  } catch (error) { return sendPoolAdminError(res, error); }
  res.json(await getPoolOverview(dbPool));
}));

app.post('/api/windows-pool/vms/:id/destroy', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), wrapAsync(async (req, res) => {
  try { await destroyQuarantinedVm(dbPool, req.params.id); } catch (error) { return sendPoolAdminError(res, error); }
  res.json(await getPoolOverview(dbPool));
}));

app.get('/api/windows-pool/vms/:id/timeline', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), wrapAsync(async (req, res) => {
  try { res.json(await getVmTimeline(dbPool, req.params.id)); } catch (error) { return sendPoolAdminError(res, error); }
}));

// Cancellation of a lab waiting for the pool (by its owner or an administrator): request
// cancelled (intact reserved VMs back to the stock), delayed job removed, lab 'failed'/'cancelled'.
app.post('/api/lifecycle/deployments/:id/cancel-pool-wait', auth.requireRole(auth.ROLE_GROUPS.LABS), wrapAsync(async (req, res) => {
  const deployment = await fetchDeploymentById(req.params.id);
  if (!deployment) return res.status(404).json({ error: 'deployment not found' });
  if (!canManageDeployment(req, deployment)) return denyDeploymentManagement(res);
  if (deployment.status !== 'waiting_for_pool') {
    return res.status(409).json({ error: 'Only a lab waiting for the Windows pool can be cancelled here' });
  }
  if (deployment.lastJobId) {
    const job = await queues.terraform.getJob(String(deployment.lastJobId));
    if (job && ['delayed', 'waiting'].includes(await job.getState())) await job.remove();
  }
  await cancelDeploymentPoolRequests({ db: dbPool, proxmox: getDashboardPoolProxmox(), deploymentId: deployment.id });
  await dbPool.query(
    `UPDATE lab_deployments SET status = 'failed', last_action = 'cancelled', updated_at = NOW()
      WHERE id = $1 AND status = 'waiting_for_pool' AND last_run_id IS NOT DISTINCT FROM $2`,
    [deployment.id, deployment.lastRunId ?? null]);
  res.json({ ok: true, deployment: await fetchDeploymentById(deployment.id) });
}));

app.get('/api/maintenance/files', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), wrapAsync(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(await getBlueprintFileStorage(dbPool));
}));

// Docker Hub cache: statistics and cached images (read from the cache's stats service).
app.get('/api/maintenance/registry-cache', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), wrapAsync(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    res.json(await fetchRegistryCacheStats({ refresh: req.query.refresh === '1' }));
  } catch (error) {
    res.status(502).json({ error: error?.name === 'TimeoutError' ? 'Docker cache stats service timed out' : (error?.message || 'Docker cache unreachable') });
  }
}));

app.get('/api/settings/terraform', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), async (req, res) => {
  try {
    const settings = await readPublicTerraformSettings();
    delete settings.windows_admin_password;
    res.json(settings);
  } catch (err) {
    console.error('Unable to fetch terraform settings', err);
    res.status(500).json({ error: 'unable to load terraform settings' });
  }
});

app.post('/api/settings/terraform', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), async (req, res) => {
  try {
    const sanitized = sanitizeSettingsInput(req.body);
    delete sanitized.windows_admin_password;
    if (!Object.keys(sanitized).length) {
      return res.status(400).json({ error: 'no valid settings provided' });
    }
    const existing = await readPublicTerraformSettings();
    const updated = { ...defaultTerraformSettings, ...existing, ...sanitized };
    delete updated.windows_admin_password;
    validateTerraformNetworkSettings(updated);
    await writeTerraformSettings(updated);
    res.json(updated);
  } catch (err) {
    console.error('Unable to persist terraform settings', err);
    res.status(400).json({ error: err.message ?? 'unable to persist terraform settings' });
  }
});

app.post(
  '/api/settings/clean-orphaned-disks',
  auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY),
  wrapAsync(async (req, res) => {
    if (orphanedDiskCleanupRunning) {
      res.status(409).json({ error: 'orphaned disk cleanup already running' });
      return;
    }

    orphanedDiskCleanupRunning = true;
    try {
      const result = await cleanOrphanedDisksOnProxmoxNode();
      res.json({ ok: true, ...result });
    } catch (err) {
      console.error('Unable to clean orphaned disks', err);
      res.status(500).json({
        error: err?.stderr?.trim() || err?.message || 'unable to clean orphaned disks'
      });
    } finally {
      orphanedDiskCleanupRunning = false;
    }
  })
);

app.post('/api/control', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), async (req, res) => {
  const { worker, action } = req.body;
  if (!queueNames[worker] || !['pause', 'resume'].includes(action)) {
    return res.status(400).json({ error: 'invalid worker or action' });
  }

  try {
    await redisClient.publish(`control:${worker}`, action);
    res.json({ ok: true, worker, action });
  } catch (err) {
    console.error('Control command failed', err);
    res.status(500).json({ error: 'failed to publish control command' });
  }
});

app.post('/api/jobs/terraform', auth.requireRole(auth.ROLE_GROUPS.ADMIN_ONLY), async (req, res) => {
  try {
    const job = await queues.terraform.add(
      'apply',
      {
        labInstanceId: req.body.labInstanceId ?? 'lab-dashboard',
        runId: `dashboard-${Date.now()}`
      },
      {
        attempts: 1,
        ...queueRetention
      }
    );

    res.json({
      status: 'queued',
      queue: 'terraform-workflows',
      jobId: job.id
    });
  } catch (err) {
    console.error('Failed to queue terraform job', err);
    res.status(500).json({ error: 'failed to queue terraform job' });
  }
});

let isShuttingDown = false;
const shutdown = async () => {
  if (isShuttingDown) return;
  isShuttingDown = true;
  await Promise.all(Object.values(queues).map(queue => queue.close()));
  if (redisClient.isOpen) {
    await redisClient.disconnect();
  }
  await dbPool.end();
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

(async () => {
  await ensureTerraformSettingsFile();
  await runMigrations();
  const cleanFiles = () => cleanupOrphanedBlueprintFiles(dbPool).catch(error => console.error('Blueprint file cleanup failed', error));
  await cleanFiles();
  setInterval(cleanFiles, 60 * 60 * 1000).unref();
  await redisClient.connect();
  let importingDurations = false;
  const importDurations = async () => {
    if (importingDurations) return;
    importingDurations = true;
    try { await importHistoricalDeploymentDurations(dbPool, queues); }
    catch (error) { console.error('Unable to import historical deployment durations', error); }
    finally { importingDurations = false; }
  };
  await importDurations();
  setInterval(importDurations, 5 * 60 * 1000).unref();
  const server = app.listen(port, () => {
    console.log(`Dashboard listening on http://localhost:${port}`);
  });
  server.requestTimeout = 60 * 60 * 1000; // Allow large streamed uploads over slower connections.
})().catch(err => {
  console.error('Failed to start dashboard', err);
  process.exit(1);
});
