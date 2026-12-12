import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

// The manifest is authoritative: package managers use different archive filenames.
export function tarballIdentity(path) {
  let manifest;
  try {
    manifest = JSON.parse(execFileSync('tar', ['-xOf', path, 'package/package.json'], { encoding: 'utf8', stdio: 'pipe' }));
  } catch {
    throw new Error('Cannot read package/package.json from candidate tarball');
  }
  if (!manifest || typeof manifest.name !== 'string' || !manifest.name || typeof manifest.version !== 'string' || !manifest.version) {
    throw new Error('Missing candidate package name or version');
  }
  return { name: manifest.name, version: manifest.version };
}

export function readCandidates(directory, catalog) {
  const assets = new Map();
  for (const file of readdirSync(directory).filter(file => file.endsWith('.tgz')).sort()) {
    const path = resolve(directory, file);
    const { name, version } = tarballIdentity(path);
    const rows = catalog.packages.filter(item => item.package === name);
    if (!rows.length || rows.some(item => item.policy !== 'release')) throw new Error('Not a managed Release package: ' + name);
    if (rows.some(item => item.version !== version)) throw new Error('Catalog/tarball version differs: ' + name);
    if (assets.has(name)) throw new Error('Duplicate tarballs: ' + name);
    assets.set(name, path);
  }
  return assets;
}

// This policy exists in memory only. readDependencyCatalog rejects it on disk.
export function withCandidates(catalog, assets) {
  return { ...catalog, packages: catalog.packages.map(item => assets.has(item.package)
    ? { ...item, policy: 'local-candidate', source: 'file:' + assets.get(item.package) } : item) };
}
