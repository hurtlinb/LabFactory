import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { createWriteStream, promises as fs } from 'node:fs';
import { PassThrough, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const defaultStorage = fileURLToPath(new URL('../data/blueprint-files/', import.meta.url));
export const blueprintFilesRoot = path.resolve(process.env.BLUEPRINT_FILES_DIR || defaultStorage);
export const maxBlueprintFileBytes = Number(process.env.BLUEPRINT_FILE_MAX_BYTES || 1073741824);
if (!Number.isSafeInteger(maxBlueprintFileBytes) || maxBlueprintFileBytes < 1) throw new Error('Invalid BLUEPRINT_FILE_MAX_BYTES');
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const invalid = message => Object.assign(new Error(message), { code: 'VALIDATION' });
export const INSUFFICIENT_STORAGE_MESSAGE = 'Not enough storage space to upload this file. Contact your adminstrator.';
export const isInsufficientStorageError = error => ['ENOSPC', 'EDQUOT', 'INSUFFICIENT_STORAGE'].includes(error?.code);
const insufficientStorage = () => Object.assign(new Error(INSUFFICIENT_STORAGE_MESSAGE), { code: 'INSUFFICIENT_STORAGE' });

export async function getBlueprintStorageSpace(root = blueprintFilesRoot) {
  // Before the first upload, the storage directory may not exist yet.
  let storagePath = path.resolve(root);
  while (true) {
    try {
      const volume = await fs.statfs(storagePath);
      return { availableBytes: volume.bavail * volume.bsize, capacityBytes: volume.blocks * volume.bsize };
    } catch (error) {
      const parent = path.dirname(storagePath);
      if (error.code !== 'ENOENT' || parent === storagePath) throw error;
      storagePath = parent;
    }
  }
}

// Read the original single-file format as well as the current list format.
export function getFileUploads(config = {}) {
  if (config.fileUploads !== undefined) {
    if (!Array.isArray(config.fileUploads)) throw invalid('fileUploads must be an array');
    return config.fileUploads;
  }
  return config.fileUpload ? [config.fileUpload] : [];
}

export function blueprintFileDirectory(blueprintId, root = blueprintFilesRoot) {
  if (!uuid.test(blueprintId)) throw invalid('Invalid blueprint ID');
  return path.join(root, blueprintId);
}

export function validateFileUpload(upload, osType, { newFile = false } = {}) {
  if (!upload || typeof upload !== 'object') throw invalid('Invalid file upload');
  const { name, directory, id } = upload;
  if (typeof name !== 'string' || !name || name.length > 255 || /[\\/<>:"|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) throw invalid('Invalid upload filename');
  if (typeof directory !== 'string' || !directory.trim() || directory !== directory.trim() || directory.length > 4096 || /[\x00-\x1f]|\{\{|\{%/.test(directory) || /\{\{|\{%/.test(name)) throw invalid('Invalid destination directory or filename');
  if (osType !== undefined) {
    const windows = ['windows11', 'windows-server'].includes(osType);
    if (windows ? !/^[a-z]:[\\/]/i.test(directory) || /[<>"|?*]/.test(directory) || directory.slice(2).includes(':') : !directory.startsWith('/')) throw invalid('Destination directory must be an absolute path for the VM operating system');
    if (directory.split(windows ? /[\\/]/ : /\//).includes('..')) throw invalid('Destination directory must not contain ..');
  }
  if (!newFile && (typeof id !== 'string' || !uuid.test(id))) throw invalid('Missing uploaded file');
  if ('contentBase64' in upload) throw invalid('Upload file contents through the file upload endpoint');
}

// All mutations and garbage collection share this transaction-scoped lock.
export async function lockBlueprintFiles(client, blueprintId) {
  blueprintFileDirectory(blueprintId);
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [blueprintId]);
}

export async function receiveBlueprintFile(readable, blueprintId, options = {}) {
  return receiveFile(readable, blueprintFileDirectory(blueprintId, options.root), options);
}

async function receiveFile(readable, directory, {
  root = blueprintFilesRoot, maxBytes = maxBlueprintFileBytes, expectedBytes = null,
  storageSpace = getBlueprintStorageSpace, createFileStream = createWriteStream
} = {}) {
  const id = randomUUID();
  const destination = path.join(directory, id);
  let size = 0;
  const limiter = new Transform({
    transform(chunk, encoding, callback) {
      size += chunk.length;
      callback(size > maxBytes ? invalid('File exceeds configured upload limit') : null, chunk);
    }
  });
  // Isolate the HTTP request from pipeline destruction so write failures can
  // still return an explicit JSON error instead of resetting the connection.
  let input;
  try {
    if (expectedBytes !== null) {
      if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0) throw invalid('Invalid file size');
      if (expectedBytes > maxBytes) throw invalid('File exceeds configured upload limit');
      const space = await storageSpace(root);
      if (expectedBytes > space.availableBytes) throw insufficientStorage();
    }
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const output = createFileStream(destination, { flags: 'wx', mode: 0o600 });
    input = new PassThrough();
    const forwardError = error => input.destroy(error);
    readable.on('error', forwardError);
    readable.once('close', () => readable.off('error', forwardError));
    const transfer = pipeline(input, limiter, output);
    readable.pipe(input);
    await transfer;
    return { id, size };
  } catch (error) {
    await fs.rm(destination, { force: true }).catch(cleanupError => { error.cleanupError = cleanupError; });
    if (isInsufficientStorageError(error)) throw insufficientStorage();
    throw error;
  } finally {
    if (input) readable.unpipe(input);
    else readable.once('error', () => {});
    // Drain a rejected request without buffering it or destroying its response socket.
    if (!readable.destroyed) readable.resume();
  }
}

// ── Staged uploads ───────────────────────────────────────────────────────────
// A file is uploaded before the blueprint is saved: it waits in staging/<owner>/<id>, with its
// name in <id>.json, without touching the blueprint. Saving the blueprint promotes the files it
// references (persistFileUpload). A staged file never saved is removed after a day.
// <owner> is a hash of the uploading user: one user cannot attach another user's upload.
export const STAGED_FILE_MAX_AGE_MS = 24 * 3600 * 1000;
export const stagingDirectory = (root = blueprintFilesRoot) => path.join(root, 'staging');
export function stagingOwnerKey(user) {
  return createHash('sha256').update(String(user?.email || user?.sub || 'anonymous').toLowerCase()).digest('hex');
}
const ownerKeyPattern = /^[0-9a-f]{64}$/;
function stagedFilePath(ownerKey, id, root) {
  if (!ownerKeyPattern.test(ownerKey)) throw invalid('Invalid upload owner');
  if (!uuid.test(id)) throw invalid('Missing uploaded file');
  return path.join(stagingDirectory(root), ownerKey, id);
}

export async function stageBlueprintFile(readable, ownerKey, upload, options = {}) {
  validateFileUpload(upload, undefined, { newFile: true });
  if (!ownerKeyPattern.test(ownerKey)) throw invalid('Invalid upload owner');
  const directory = path.join(stagingDirectory(options.root), ownerKey);
  const stored = await receiveFile(readable, directory, options);
  const metadata = { id: stored.id, name: upload.name, size: stored.size };
  try {
    await fs.writeFile(path.join(directory, `${stored.id}.json`), JSON.stringify(metadata), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    await fs.rm(path.join(directory, stored.id), { force: true });
    if (isInsufficientStorageError(error)) throw insufficientStorage();
    throw error;
  }
  return { ...metadata, directory: upload.directory };
}

async function readStagedFile(ownerKey, id, root) {
  const file = stagedFilePath(ownerKey, id, root);
  try {
    const metadata = JSON.parse(await fs.readFile(`${file}.json`, 'utf8'));
    await fs.access(file);
    return { file, metadata };
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

// Hard link: no copy of a file of up to 1 GiB. The staged file is only removed once the blueprint
// transaction is committed (removePromotedFiles): a failed save keeps the upload.
async function linkOrCopy(source, destination) {
  try {
    await fs.link(source, destination);
  } catch (error) {
    if (error.code === 'EEXIST') return;
    if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EMLINK', 'ENOSYS'].includes(error.code)) throw error;
    await fs.copyFile(source, destination, fs.constants?.COPYFILE_EXCL ?? 1).catch(copyError => {
      if (copyError.code !== 'EEXIST') throw copyError;
    });
  }
}

export async function removePromotedFiles(promoted = []) {
  for (const file of promoted) {
    await fs.rm(file, { force: true });
    await fs.rm(`${file}.json`, { force: true });
  }
}

export async function cleanupStagedBlueprintFiles({ root = blueprintFilesRoot, maxAgeMs = STAGED_FILE_MAX_AGE_MS, now = Date.now() } = {}) {
  const staging = stagingDirectory(root);
  const owners = await fs.readdir(staging, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const owner of owners) {
    if (!owner.isDirectory() || !ownerKeyPattern.test(owner.name)) continue;
    const directory = path.join(staging, owner.name);
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !uuid.test(entry.name.replace(/\.json$/, ''))) continue;
      const file = path.join(directory, entry.name);
      const stat = await fs.stat(file).catch(error => (error.code === 'ENOENT' ? null : Promise.reject(error)));
      if (stat && now - stat.mtimeMs > maxAgeMs) await fs.rm(file, { force: true });
    }
    await fs.rmdir(directory).catch(error => {
      if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error;
    });
  }
}

/**
 * Metadata saved for a file of a blueprint VM: either a file already attached to this blueprint,
 * or a file staged by the user saving it (options.stagingOwner). A staged file is linked into the
 * blueprint directory and its staging path is added to options.promoted, to be removed after commit.
 */
export async function persistFileUpload(client, blueprintId, upload, osType, { stagingOwner = null, promoted = [], root = blueprintFilesRoot } = {}) {
  validateFileUpload(upload, osType);
  const result = await client.query('SELECT config FROM lab_blueprint_vms WHERE blueprint_id = $1', [blueprintId]);
  const original = result.rows.flatMap(row => getFileUploads(row.config)).find(file => file.id === upload.id);
  if (original) {
    if (original.name !== upload.name) throw invalid('Uploaded file does not belong to this blueprint');
    await fs.access(path.join(blueprintFileDirectory(blueprintId, root), upload.id));
    return { id: original.id, name: original.name, size: original.size, directory: upload.directory };
  }
  const staged = stagingOwner ? await readStagedFile(stagingOwner, upload.id, root) : null;
  if (!staged || staged.metadata.name !== upload.name) {
    throw invalid(`Uploaded file ${upload.name} does not belong to this blueprint or is no longer available: upload it again`);
  }
  const directory = blueprintFileDirectory(blueprintId, root);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await linkOrCopy(staged.file, path.join(directory, upload.id));
  if (!promoted.includes(staged.file)) promoted.push(staged.file);
  return { id: upload.id, name: staged.metadata.name, size: staged.metadata.size, directory: upload.directory };
}

export async function resolveFileUpload(db, deploymentId, upload, osType) {
  validateFileUpload(upload, osType);
  const result = await db.query(`SELECT d.blueprint_id, v.config FROM lab_deployments d
    JOIN lab_blueprint_vms v ON v.blueprint_id = d.blueprint_id
    WHERE d.id = $1`, [deploymentId]);
  const owner = result.rows.find(row => getFileUploads(row.config).some(file => file.id === upload.id && file.name === upload.name));
  if (!owner) throw new Error('Blueprint file is missing for this deployment');
  const source = path.join(blueprintFileDirectory(owner.blueprint_id), upload.id);
  await fs.access(source);
  const guestPath = ['windows11', 'windows-server'].includes(osType) ? path.win32 : path.posix;
  return { source, directory: upload.directory, destination: guestPath.join(upload.directory, upload.name) };
}

export async function cleanupBlueprintFiles(db, blueprintId, root = blueprintFilesRoot) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await lockBlueprintFiles(client, blueprintId);
    const result = await client.query('SELECT config FROM lab_blueprint_vms WHERE blueprint_id = $1', [blueprintId]);
    const retained = new Set(result.rows.flatMap(row => getFileUploads(row.config)).map(file => file.id));
    const directory = blueprintFileDirectory(blueprintId, root);
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries) {
      if (entry.isFile() && uuid.test(entry.name) && !retained.has(entry.name)) await fs.unlink(path.join(directory, entry.name));
    }
    if (!retained.size) await fs.rmdir(directory).catch(error => {
      if (!['ENOENT', 'ENOTEMPTY'].includes(error.code)) throw error;
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

export async function cleanupOrphanedBlueprintFiles(db) {
  const entries = await fs.readdir(blueprintFilesRoot, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  for (const entry of entries) {
    if (entry.isDirectory() && uuid.test(entry.name)) await cleanupBlueprintFiles(db, entry.name);
  }
}

export async function getBlueprintFileStorage(db, root = blueprintFilesRoot) {
  const result = await db.query(`SELECT b.id AS blueprint_id, b.name AS blueprint_name, v.config
    FROM lab_blueprints b LEFT JOIN lab_blueprint_vms v ON v.blueprint_id = b.id`);
  const blueprints = new Map();
  const files = new Map();
  for (const row of result.rows) {
    blueprints.set(row.blueprint_id, row.blueprint_name);
    for (const file of getFileUploads(row.config || {})) {
      if (!uuid.test(file.id)) continue;
      // One stored file can be referenced by several VMs in a blueprint.
      files.set(`${row.blueprint_id}/${file.id}`, {
        id: file.id, name: file.name, blueprintId: row.blueprint_id,
        blueprintName: row.blueprint_name, size: null, status: 'missing'
      });
    }
  }
  const readDirectory = directory => fs.readdir(directory, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  let totalBytes = 0;
  let storedFileCount = 0;
  for (const directory of await readDirectory(root)) {
    if (!directory.isDirectory() || !uuid.test(directory.name)) continue;
    for (const entry of await readDirectory(path.join(root, directory.name))) {
      if (!entry.isFile() || !uuid.test(entry.name)) continue;
      const stat = await fs.lstat(path.join(root, directory.name, entry.name)).catch(error => {
        if (error.code === 'ENOENT') return null; // Concurrent deletion or replacement.
        throw error;
      });
      if (!stat?.isFile()) continue;
      const key = `${directory.name}/${entry.name}`;
      const reference = files.get(key);
      files.set(key, {
        ...(reference || { id: entry.name, name: entry.name, blueprintId: directory.name,
          blueprintName: blueprints.get(directory.name) || null }),
        size: stat.size, status: reference ? 'stored' : 'unreferenced'
      });
      totalBytes += stat.size;
      storedFileCount++;
    }
  }
  const space = await getBlueprintStorageSpace(root);
  return {
    files: [...files.values()].sort((a, b) => (a.blueprintName || '').localeCompare(b.blueprintName || '') || a.name.localeCompare(b.name)),
    storedFileCount, totalBytes,
    ...space
  };
}
