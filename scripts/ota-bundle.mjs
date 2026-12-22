// Live updates for the Android app.
//
// After `vite build` this stamps dist/ with a build id (a hash of its files). On
// Netlify it also zips the build into dist/ota/<id>.zip and writes
// dist/ota/manifest.json, which the app checks on launch: when the website's id
// differs from the app's own, the app downloads that zip and switches to it, so
// (shop-media/ holds pictures for the website's product pages — not part of the app)
// every web change reaches the phones without a new APK.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { zipSync } from 'fflate';

const DIST = 'dist';
const files = [];
const walk = (d) => { for (const n of readdirSync(d).sort()) { const p = join(d, n); if (statSync(p).isDirectory()) { if (!['ota', 'shop-media'].includes(relative(DIST, p))) walk(p); } else files.push(p); } };
walk(DIST);
const rel = (p) => relative(DIST, p).split(sep).join('/');
const app = files.filter(p => rel(p) !== 'build-id.json');

const h = createHash('sha256');
for (const p of app) { h.update(rel(p)); h.update('\0'); h.update(readFileSync(p)); }
const id = h.digest('hex').slice(0, 16);
const builtAt = new Date().toISOString();
writeFileSync(join(DIST, 'build-id.json'), JSON.stringify({ id, builtAt }));
console.log(`[ota] build id ${id} (${app.length} files)`);

if (process.env.NETLIFY === 'true' || process.env.OTA_ZIP === '1') {
  const entries = {};
  for (const p of [...app, join(DIST, 'build-id.json')]) entries[rel(p)] = [readFileSync(p), { level: 9, mtime: new Date('2020-01-01') }];
  const zip = zipSync(entries);
  rmSync(join(DIST, 'ota'), { recursive: true, force: true });
  mkdirSync(join(DIST, 'ota'), { recursive: true });
  writeFileSync(join(DIST, 'ota', `${id}.zip`), zip);
  // The updater plugin refuses a bundle without its SHA-256 (it checks the download against it).
  const checksum = createHash('sha256').update(zip).digest('hex');
  writeFileSync(join(DIST, 'ota', 'manifest.json'), JSON.stringify({ id, builtAt, url: `ota/${id}.zip`, size: zip.length, checksum }));
  console.log(`[ota] bundle ota/${id}.zip ${(zip.length / 1024).toFixed(0)} KB`);
}
