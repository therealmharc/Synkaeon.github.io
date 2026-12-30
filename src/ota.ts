// Device, build and changelog data from the Synkaeon OTA repository, baked
// into the pages at build time: the browser never fetches device data.
//
// In CI the workflow checks the OTA repo out to ./ota and the build reads it
// from disk. Locally, a clone at ./ota (git clone --depth 1
// https://github.com/Synkaeon/OTA ota) does the same; without one the build
// falls back to reading the branch head over HTTP.
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

const REPO = 'Synkaeon/OTA';
const BRANCH = 'cnb';
const OTA_DIR = process.env.OTA_DIR ?? 'ota';

export interface RomFile {
  filename: string;
  size: string;
  sha256: string;
  md5: string;
}

export interface Build extends RomFile {
  version: string;
  date: string;
  download: string;
}

export interface Device {
  name: string;
  alias: string;
  code: string;
  oem: string;
  maintained: boolean;
  forum: string;
  // Device tree URL, empty when the organization has no such repository.
  tree: string;
  builds: Build[];
  recovery: { image: string; link: string }[];
  changelog: string;
}

// Device codes mix cases (such as S666LN), so sort them case-insensitively.
const byCode = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' });

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Retry server errors a few times; 404s fail fast (missing files are normal).
async function request(url: string): Promise<Response> {
  let lastError: Error | null = null;
  for (const delay of [0, 1500, 4000]) {
    if (delay) await wait(delay);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (response.ok) return response;
      lastError = new Error(response.status + ' for ' + url);
      if (response.status < 500 && response.status !== 429) break;
    } catch (error) {
      lastError = error as Error;
    }
  }
  throw lastError ?? new Error('request failed: ' + url);
}

interface Source {
  codes: () => Promise<string[]>;
  device: (code: string) => Promise<unknown>;
  build: (code: string) => Promise<unknown | null>;
  changelog: (code: string) => Promise<string | null>;
}

function diskSource(dir: string): Source {
  const root = path.resolve(dir);
  return {
    codes: async () =>
      (await readdir(path.join(root, 'devices')))
        .filter(name => name.endsWith('.json'))
        .map(name => name.replace(/\.json$/, ''))
        .sort(byCode),
    device: code => readFile(path.join(root, 'devices', code + '.json'), 'utf8').then(JSON.parse),
    build: code => readFile(path.join(root, 'builds', code + '.json'), 'utf8').then(JSON.parse),
    changelog: code => readFile(path.join(root, 'changelogs', code + '.txt'), 'utf8').catch(() => null),
  };
}

function httpSource(): Source {
  const raw = (file: string) => request(`https://raw.githubusercontent.com/${REPO}/${BRANCH}/${file}`);
  return {
    codes: async () => {
      const listing = await (await request(
        `https://api.github.com/repos/${REPO}/contents/devices?ref=${BRANCH}`,
      )).json();
      return (Array.isArray(listing) ? listing : [])
        .map((entry: { name?: unknown }) => String(entry?.name ?? '').replace(/\.json$/, ''))
        .filter(Boolean)
        .sort(byCode);
    },
    device: code => raw('devices/' + code + '.json').then(response => response.json()),
    build: code => raw('builds/' + code + '.json').then(response => response.json()),
    changelog: code => raw('changelogs/' + code + '.txt')
      .then(response => response.text())
      .catch(() => null),
  };
}

const source: Source = await (async () => {
  try {
    const codes = await diskSource(OTA_DIR).codes();
    if (codes.length) return diskSource(OTA_DIR);
  } catch {
    // No local OTA checkout: fall through to the live source.
  }
  return httpSource();
})();

const giB = (bytes: number) =>
  Number.isFinite(bytes) && bytes > 0 ? (bytes / 1073741824).toFixed(2) + ' GiB' : '';
const fullDate = (seconds: number) =>
  Number.isFinite(seconds) && seconds > 0
    ? new Date(seconds * 1000).toLocaleDateString('en-US', {
      day: 'numeric', month: 'short', year: 'numeric',
    })
    : '';

// The OTA files need a direct link for the Updater. Visitors get the page of the file.
const pageLink = (url: string) =>
  url.replace(/^https:\/\/pixeldrain\.(com|dev)\/api\/file\/(\w+).*$/, 'https://pixeldrain.$1/u/$2');

// Only a definite 404 hides the link, so a network hiccup never removes it.
function deviceTree(oem: string, code: string): Promise<string> {
  const url = `https://github.com/Synkaeon-Devices/device_${oem}_${code}`;
  return fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(15000) })
    .then(response => response.status === 404 ? '' : url, () => url);
}

function responseRows(data: unknown): Record<string, unknown>[] {
  if (!data || typeof data !== 'object' || !('response' in data) || !Array.isArray(data.response)) return [];
  return data.response.filter((row): row is Record<string, unknown> =>
    !!row && typeof row === 'object' && !Array.isArray(row));
}
const firstResponse = (data: unknown) => responseRows(data)[0];

// Normalize display labels only. OTA filenames and codenames are case-sensitive.
function modelName(label: string, oem: string) {
  const name = label.replace(/\s+/g, ' ');
  if (oem === 'itel' && !/^itel\b/i.test(name)) return 'itel ' + name;
  if (oem === 'motorola' && /^moto g/i.test(name)) {
    return name.replace(/^moto g/i, 'Moto G')
      .replace(/\bstylus\b/i, 'Stylus').replace(/\bpower\b/i, 'Power')
      .replace(/ - (\d{4})$/, ' ($1)');
  }
  // The OTA files leave the brand out, such as "11T" or "Edge 40".
  if (oem === 'motorola' && !/^moto/i.test(name)) return 'Motorola ' + name;
  if (oem === 'xiaomi' && !/^(xiaomi|redmi|poco|mi)\b/i.test(name)) return 'Xiaomi ' + name;
  return name.replace(/^poco\b/i, 'POCO').replace(/^redmi\b/i, 'REDMI');
}

async function loadDevice(code: string): Promise<Device | null> {
  const [info, builds, changelog] = await Promise.all([
    source.device(code),
    source.build(code).catch(() => null),
    source.changelog(code),
  ]);
  const profile = firstResponse(info);
  if (typeof profile?.device !== 'string' || !profile.device.trim()) return null;
  const oem = String(profile.oem ?? '').toLowerCase();
  const [name, ...aliases] = profile.device.split('/').map(label => label.trim())
    .filter(Boolean).map(label => modelName(label, oem));
  if (!name) return null;
  const links = (profile.image_links ?? {}) as Record<string, unknown>;
  return {
    name,
    alias: aliases.join(' / '),
    code,
    oem,
    maintained: profile.currently_maintained !== false,
    forum: String(profile.forum ?? ''),
    tree: await deviceTree(oem, code),
    builds: responseRows(builds)
      .filter(row => row.download && row.filename)
      // Newest first: the first entry is offered as the latest build.
      .sort((a, b) => (Number(b.timestamp) || 0) - (Number(a.timestamp) || 0))
      .map(row => ({
        filename: String(row.filename),
        size: giB(Number(row.size)),
        sha256: String(row.sha256 ?? ''),
        md5: String(row.md5 ?? ''),
        version: String(row.version ?? '1.0'),
        date: fullDate(Number(row.timestamp)),
        download: pageLink(String(row.download)),
      })),
    recovery: [profile.initial_installation_images, profile.extra_images]
      .flatMap(images => Array.isArray(images) ? images.map(String) : [])
      .map(image => ({ image, link: /^https:/.test(String(links[image])) ? pageLink(String(links[image])) : '' })),
    changelog: changelog ?? '',
  };
}

export const catalogue: Device[] = await (async () => {
  try {
    const devices = await Promise.all((await source.codes()).map(loadDevice));
    const live = devices
      .filter((device): device is Device => device !== null && device.builds.length > 0);
    if (!live.length) throw new Error('no devices with builds found');
    return live;
  } catch (error) {
    throw new Error('OTA data unavailable: ' + (error as Error).message +
      ': run `git clone --depth 1 https://github.com/Synkaeon/OTA ' + OTA_DIR + '` or build in CI.');
  }
})();
