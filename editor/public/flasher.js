import { Picoboot } from 'https://picoflash.org/pkg/picoboot.js';

const UF2_MAGIC1 = 0x0A324655;
const UF2_MAGIC2 = 0x9E5D5157;
const SECTOR = 4096;
const FLASH_BASE = 0x10000000;

function parseUF2(buf) {
  const view = new DataView(buf);
  const blocks = [];
  for (let off = 0; off + 512 <= buf.byteLength; off += 512) {
    if (view.getUint32(off, true) !== UF2_MAGIC1) continue;
    if (view.getUint32(off + 4, true) !== UF2_MAGIC2) continue;
    const flags = view.getUint32(off + 8, true);
    if (flags & 0x01) continue;
    const addr = view.getUint32(off + 12, true);
    const size = view.getUint32(off + 16, true);
    blocks.push({ addr, data: new Uint8Array(buf.slice(off + 32, off + 32 + size)) });
  }
  return blocks.sort((a, b) => a.addr - b.addr);
}

function buildSectors(blocks) {
  const map = new Map();
  for (const { addr, data } of blocks) {
    const base = Math.floor((addr - FLASH_BASE) / SECTOR) * SECTOR + FLASH_BASE;
    if (!map.has(base)) map.set(base, new Uint8Array(SECTOR).fill(0xFF));
    map.get(base).set(data, addr - base);
  }
  return [...map.entries()].sort(([a], [b]) => a - b);
}

async function downloadUF2(url) {
  // GitHub release download URLs don't send CORS headers — reroute via the API
  const m = url.match(/github\.com\/([^/]+\/[^/]+)\/releases\/download\/v([^/]+)\/(.+)/i);
  if (m) {
    const [, repo, version, filename] = m;
    const relRes = await fetch(`https://api.github.com/repos/${repo}/releases/tags/v${version}`);
    if (!relRes.ok) throw new Error(`Release v${version} not found`);
    const rel = await relRes.json();
    const asset = rel.assets.find(a => a.name === filename);
    if (!asset) throw new Error(`${filename} not found in release v${version}`);
    const assetRes = await fetch(
      `https://api.github.com/repos/${repo}/releases/assets/${asset.id}`,
      { headers: { Accept: 'application/octet-stream' }, cache: 'no-store' }
    );
    if (!assetRes.ok) throw new Error(`Download failed (HTTP ${assetRes.status})`);
    return assetRes.arrayBuffer();
  }
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
  return res.arrayBuffer();
}

async function flashFirmware(uf2Url, onStatus, onProgress) {
  onStatus('Downloading firmware…'); onProgress(0);
  const buf = await downloadUF2(uf2Url);

  onStatus('Parsing UF2…'); onProgress(8);
  const sectors = buildSectors(parseUF2(buf));
  if (!sectors.length) throw new Error('No valid UF2 blocks found');

  onStatus('Waiting for bootloader…'); onProgress(12);
  const existing = await Picoboot.getDevices();
  const pico = existing.length ? existing[0] : await Picoboot.requestDevice();

  onStatus('Connecting…'); onProgress(18);
  await pico.connect();

  for (let i = 0; i < sectors.length; i++) {
    const [addr, data] = sectors[i];
    onStatus(`Flashing sector ${i + 1} of ${sectors.length}…`);
    onProgress(20 + Math.round(((i + 1) / sectors.length) * 75));
    await pico.flashEraseAndWrite(addr, data);
  }

  onStatus('Rebooting param8…'); onProgress(97);
  try { await pico.getConnection()?.reboot(500); } catch (_) {}
  await pico.disconnect();
  onStatus('Done — param8 is restarting.'); onProgress(100);
}

window.picoFlashFirmware = flashFirmware;
