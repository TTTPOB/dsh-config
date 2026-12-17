import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { releaseTarget } from '../plugins/release-updater.mjs';
import { createHotRpc } from './hot-rpc.mjs';

// A hot run never publishes a manifest. Predict the only changes pnpm may make.
export function planHotUpdate(preview, catalog, deployment, targets) {
  const web = deployment.profiles.web.packagePath;
  const projected = JSON.parse(readFileSync(web, 'utf8'));
  const selected = projected.dsh?.profile?.bundles ?? [];
  const allowed = new Set(catalog.packages.filter(item => item.hotUpdate).map(item => item.package));
  const bundles = [];
  for (const row of preview.entries.filter(row => row.changed)) {
    const source = projected.dependencies?.[row.name];
    if (row.profile === 'web' && allowed.has(row.name) && selected.includes(row.name)
      && row.status === 'verified-release' && releaseTarget(source, row.target, row.version)) {
      projected.dependencies[row.name] = row.target;
      row.action = 'hot-bundle';
      bundles.push(row);
    } else row.action = 'cold';
  }
  // Do not combine a new plugin with a pending runtime or profile migration.
  const cold = preview.layoutMigration || preview.runtime?.changed || preview.files.some(file => file.kind === 'installation' && file.changed && file.path !== web)
    || !isDeepStrictEqual(projected, targets.profiles.web);
  return { bundles, cold };
}

async function activeBundle(rpc, name, source, version) {
  const [bundle] = await rpc('listBundles', { options: { names: [name] } });
  if (bundle?.name !== name || !bundle.enabled || bundle.error || !bundle.removable || bundle.source !== source
    || bundle.version !== version || !bundle.rows.length) return false;
  const plugins = await rpc('listPlugins', {});
  return bundle.rows.every(row => plugins.some(plugin => plugin.entryId === row.entryId && plugin.fiberPhase === 'active'));
}

export async function applyHotBundles(bundles, deployment, before, catalog, rpc = createHotRpc({ home: deployment.home })) {
  const results = [];
  for (const { name, version, target, currentSources } of bundles) {
    const from = before.checks.find(check => check.profile === 'web' && check.name === name)?.installedVersion;
    if (!from || !await activeBundle(rpc, name, currentSources[0].source, from)) {
      throw new Error(`${name}: current Web bundle is not active or differs from the installation`);
    }
    const packageVersion = `${name}@${version}`;
    if (catalog.verifiedCompatibility?.[packageVersion]?.includes(before.runtimeVersion)) {
      const grant = await rpc('setVersionExemption', { packageVersion, runtimeVersion: before.runtimeVersion, enabled: true, acceptRisk: true });
      if (grant.application !== 'applied') throw new Error(`${name}: exact compatibility grant failed`);
    }
    const { step, result, restore } = await rpc('updateBundle', { name, version, options: { spec: target } });
    if (step === 'check' && result.error?.code === 'invalid-spec') {
      throw new Error(`${name}: Release update not accepted; check the release-updater plugin, HMR and source version`);
    }
    const status = restore ? (restore.application === 'applied' && await activeBundle(rpc, name, currentSources[0].source, from)
      ? 'restored' : 'restore-failed') : result.application;
    if (status !== 'applied' || step !== 'install') {
      throw new Error(`${name}: ${step} ${status} (${result.error?.code ?? result.restartReason ?? 'unknown'})`);
    }
    if (!await activeBundle(rpc, name, target, version)) throw new Error(`${name}: installed but activation not confirmed`);
    console.error(`[hot] ${name} ${from} → ${version} applied`);
    results.push({ name, from, version, status });
  }
  return results;
}