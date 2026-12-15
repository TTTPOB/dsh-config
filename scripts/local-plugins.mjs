import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const directory = fileURLToPath(new URL('../plugins/', import.meta.url));

/** Resolve shared modules from declarations only; never discover this process's installation. */
export function resolveLocalPlugins(shared = [], machine, { home } = {}) {
  assert.ok(Array.isArray(shared), 'shared localPlugins must be an array');
  const ids = new Set();
  for (const entry of shared) {
    assert.ok(entry && typeof entry === 'object' && !Array.isArray(entry), 'Invalid shared localPlugins entry');
    assert.ok(Object.keys(entry).every(key => ['id', 'module', 'config'].includes(key)), 'Shared localPlugins accepts only id/module/config');
    assert.ok(!ids.has(entry.id), 'Duplicate shared local plugin id');
    ids.add(entry.id);
  }
  const local = machine.localPlugins ?? [];
  // Keep the existing absolute-path contract and validation for machine declarations.
  planLocalPlugins(local);
  const inherited = shared.filter(entry => !local.some(row => row.id === entry.id)).flatMap(entry => {
    if (entry.module !== 'request-compression.mjs' || !entry.config?.provider) return [entry];
    // Only target an explicitly configured gateway, never a provider's implicit upstream.
    const { provider, ...options } = entry.config;
    const base = machine.providers?.set?.[provider]?.baseURL;
    if (!base) return [];
    assert.ok(typeof base === 'string' && URL.canParse(base), 'Request compression requires a literal provider URL');
    const url = new URL(base);
    assert.ok(['http:', 'https:'].includes(url.protocol), 'Request compression requires HTTP(S)');
    const prefix = url.pathname.replace(/\/+$/, '');
    const paths = [`${prefix}/responses`, `${prefix}/responses/compact`];
    return [{ ...entry, config: { origins: [url.origin], paths, ...options } }];
  });
  if (!inherited.length) return local;
  home = resolveManagedHome(machine, home);
  const combined = [...inherited.map(entry => ({ ...entry, modulePath: join(home, 'plugins', entry.module ?? '') })), ...local];
  for (const entry of inherited) assert.equal(combined.filter(row => row.module === entry.module).length, 1,
    'Shared and machine localPlugins must not deploy the same module under different ids');
  return combined;
}

/** Resolve the managed home from a live selection or the existing offline declarations. */
export function resolveManagedHome(machine, home) {
  const declaredHome = machine.deployment?.home;
  const directories = new Set((machine.localPlugins ?? []).map(entry => {
    const parent = dirname(entry.modulePath);
    return entry.module.includes('/') ? dirname(parent) : parent;
  }));
  let inferred;
  if (directories.size === 1) {
    const directory = [...directories][0];
    if (basename(directory) === 'plugins') inferred = dirname(directory);
  }
  if (home === undefined) {
    if (declaredHome !== undefined) {
      assert.ok(typeof declaredHome === 'string' && isAbsolute(declaredHome) && !/[$~]/.test(declaredHome),
        'Offline managed files require a literal absolute deployment.home; do not expand the inspecting machine environment');
      home = declaredHome;
    } else {
      assert.ok(inferred, 'Planning managed files requires deployment.home or one existing absolute home/plugins directory');
      home = inferred;
    }
  } else {
    assert.ok(isAbsolute(home), 'Resolved deployment home must be absolute');
    if (declaredHome === undefined && inferred) assert.equal(resolve(home), resolve(inferred),
      'Resolved deployment home differs from existing localPlugins home; declare deployment.home explicitly');
  }
  return home;
}

function* pluginFiles(directory, prefix = '') {
  for (const entry of readdirSync(join(directory, prefix), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const relativePath = join(prefix, entry.name);
    if (entry.isDirectory()) yield* pluginFiles(directory, relativePath);
    else yield relativePath;
  }
}

/** Plan repository-owned files without importing modules or reading credentials. */
export function planLocalPlugins(declarations = []) {
  assert.ok(Array.isArray(declarations), 'localPlugins must be an array');
  const ids = new Set(), paths = new Set();
  return declarations.flatMap(entry => {
    assert.ok(entry && typeof entry === 'object' && !Array.isArray(entry), 'Invalid localPlugins entry');
    assert.ok(Object.keys(entry).every(key => ['id', 'module', 'modulePath', 'config'].includes(key)), 'Unknown localPlugins field');
    assert.match(entry.id ?? '', /^[a-zA-Z0-9_-]+$/, 'Invalid local plugin id');
    assert.match(entry.module ?? '', /^(?:[a-zA-Z0-9_-]+\/)?[a-zA-Z0-9_-]+[.]mjs$/,
      'local plugin module must be a repository .mjs filename or directory entry');
    const source = join(directory, entry.module);
    if (!existsSync(source)) throw new Error('Unknown or missing local plugin module: ' + entry.module);
    assert.ok(typeof entry.modulePath === 'string' && isAbsolute(entry.modulePath) && entry.modulePath.endsWith('.mjs'), 'local plugin modulePath must be an absolute .mjs path');
    assert.ok(entry.config && typeof entry.config === 'object' && !Array.isArray(entry.config), 'local plugin config must be an object');
    assert.ok(!JSON.stringify(entry.config).includes('__jsExpr'), 'local plugin config must contain literal values');
    const path = resolve(entry.modulePath);
    assert.ok(!ids.has(entry.id), 'Duplicate local plugin id');
    ids.add(entry.id);

    function planFile(source, path, stagePath) {
      assert.ok(!paths.has(path), 'Duplicate local plugin file target: ' + path);
      paths.add(path);
      return { path, source, stagePath, contents: readFileSync(source) };
    }
    const nested = entry.module.includes('/');
    const entryFile = {
      ...planFile(source, path, nested ? join('plugins', entry.id, basename(source)) : join('plugins', entry.id + '.mjs')),
      id: entry.id, row: { id: entry.id, name: path, config: entry.config },
    };
    if (!nested) return [entryFile];

    const sourceDir = dirname(source);
    const files = [entryFile];
    for (const relativePath of pluginFiles(sourceDir)) {
      if (relativePath === basename(source)) continue;
      files.push(planFile(join(sourceDir, relativePath), join(dirname(path), relativePath), join('plugins', entry.id, relativePath)));
    }
    return files;
  });
}
