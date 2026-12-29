import { unzip } from 'https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js';

const DB_NAME = 'param8-editor';
const DB_STORE = 'handles';
const HANDLE_KEY = 'script-dir';
const VERSION_KEY = 'script-version';

async function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = e => e.target.result.createObjectStore(DB_STORE);
    req.onsuccess = e => resolve(e.target.result);
    req.onerror = e => reject(e.target.error);
  });
}

async function getStoredHandle() {
  const db = await openDB();
  return new Promise(resolve => {
    const req = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(HANDLE_KEY);
    req.onsuccess = e => resolve(e.target.result || null);
    req.onerror = () => resolve(null);
  });
}

export async function getInstalledScriptVersion() {
  const db = await openDB();
  return new Promise(resolve => {
    const req = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(VERSION_KEY);
    req.onsuccess = e => resolve(e.target.result || null);
    req.onerror = () => resolve(null);
  });
}

async function storeInstalledScriptVersion(version) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(version, VERSION_KEY);
    tx.oncomplete = resolve;
    tx.onerror = e => reject(e.target.error);
  });
}

async function saveHandle(handle) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(handle, HANDLE_KEY);
    tx.oncomplete = resolve;
    tx.onerror = e => reject(e.target.error);
  });
}

// Resolve the param8 target directory from whatever handle is stored:
//   - 'param8'         → stored handle IS the target (oldest behaviour)
//   - 'Remote Scripts' → old behaviour: param8 is a direct child
//   - anything else    → new behaviour: User Library → Remote Scripts → param8
async function resolveParam8Dir(rootHandle) {
  if (rootHandle.name === 'param8') return rootHandle;
  if (rootHandle.name === 'Remote Scripts') {
    return rootHandle.getDirectoryHandle('param8', { create: true });
  }
  const rs = await rootHandle.getDirectoryHandle('Remote Scripts', { create: true });
  return rs.getDirectoryHandle('param8', { create: true });
}

async function getRootHandle() {
  let handle = await getStoredHandle();
  if (handle) {
    const perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm === 'granted') return handle;
    const req = await handle.requestPermission({ mode: 'readwrite' });
    if (req === 'granted') return handle;
  }
  handle = await window.showDirectoryPicker({
    id: 'param8-user-library',
    startIn: navigator.userAgent.includes('Windows') ? 'documents' : 'music',
    mode: 'readwrite'
  });
  await saveHandle(handle);
  return handle;
}

async function downloadZip(url) {
  const m = url.match(/github\.com\/([^/]+\/[^/]+)\/releases\/download\/v([^/]+)\/(.+)/i);
  if (m) {
    const [, repo, , filename] = m;
    url = `https://raw.githubusercontent.com/${repo}/main/${filename}`;
  }
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

export async function hasStoredScriptDir() {
  const handle = await getStoredHandle();
  if (!handle) return false;
  const perm = await handle.queryPermission({ mode: 'readwrite' });
  return perm === 'granted';
}

export async function scriptIsInstalled() {
  const handle = await getStoredHandle();
  if (!handle) return false;
  const perm = await handle.queryPermission({ mode: 'readwrite' });
  if (perm !== 'granted') return false;
  try {
    if (handle.name === 'param8') return true;
    if (handle.name === 'Remote Scripts') {
      await handle.getDirectoryHandle('param8');
      return true;
    }
    const rs = await handle.getDirectoryHandle('Remote Scripts');
    await rs.getDirectoryHandle('param8');
    return true;
  } catch (_) {
    return false;
  }
}

const UL_MARKERS = ['Samples', 'Presets', 'Remote Scripts', 'Clips', 'Grooves', 'Defaults', 'Templates'];

async function validateUserLibrary(handle) {
  let found = 0;
  for (const name of UL_MARKERS) {
    try {
      await handle.getDirectoryHandle(name);
      if (++found >= 2) return true;
    } catch (_) {}
  }
  return false;
}

export async function pickScriptDir() {
  const handle = await window.showDirectoryPicker({
    id: 'param8-user-library',
    startIn: navigator.userAgent.includes('Windows') ? 'documents' : 'music',
    mode: 'readwrite'
  });
  const valid = await validateUserLibrary(handle);
  if (!valid) throw new Error('This doesn\'t look like an Ableton User Library folder. Please select the folder that contains Samples, Presets, Remote Scripts, etc.');
  await saveHandle(handle);
  // Pre-create Remote Scripts/param8/ so it's visible right away
  await resolveParam8Dir(handle);
  return handle;
}

export async function installScriptUpdate(zipUrl, version, onStatus, onProgress) {
  onStatus('Downloading script…'); onProgress(0);
  const zipData = await downloadZip(zipUrl);

  onStatus('Extracting…'); onProgress(25);
  const files = await new Promise((resolve, reject) => {
    unzip(zipData, (err, data) => err ? reject(err) : resolve(data));
  });

  const entries = Object.entries(files).filter(([p, d]) =>
    !p.endsWith('/') && !p.includes('__MACOSX') && d.length > 0
  );

  const firstPath = entries[0]?.[0] ?? '';
  const prefix = firstPath.includes('/') ? firstPath.split('/')[0] + '/' : '';
  const stripped = entries.map(([p, d]) => [
    prefix && p.startsWith(prefix) ? p.slice(prefix.length) : p, d
  ]).filter(([p]) => p);

  onStatus('Locating Remote Scripts folder…'); onProgress(40);
  const rootHandle = await getRootHandle();
  const dirHandle = await resolveParam8Dir(rootHandle);

  onStatus('Installing…'); onProgress(50);
  for (let i = 0; i < stripped.length; i++) {
    const [path, data] = stripped[i];
    const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
    let dir = dirHandle;
    for (let j = 0; j < parts.length - 1; j++) {
      dir = await dir.getDirectoryHandle(parts[j], { create: true });
    }
    const fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
    const w = await fh.createWritable();
    await w.write(data);
    await w.close();
    onProgress(50 + Math.round(((i + 1) / stripped.length) * 45));
  }

  if (version) await storeInstalledScriptVersion(version);
  onStatus('Done — restart Live to apply the update.'); onProgress(100);
}

window.installScriptUpdate = installScriptUpdate;
window.hasStoredScriptDir = hasStoredScriptDir;
window.scriptIsInstalled = scriptIsInstalled;
window.pickScriptDir = pickScriptDir;
window.getInstalledScriptVersion = getInstalledScriptVersion;

