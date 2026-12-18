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

export async function applyHotBundles(bundles, deployment, before, catalog, rpc = createHotRpc({ home: deployment.home, profile: 'web' })) {
  const results = [];
  for (const { name, version, target, currentSources } of bundles) {
    const from = before.checks.find(check => check.profile === 'web' && check.name === name)?.installedVersion;
    if (!from) throw new Error(`${name}: missing installed version`);
    const request = { name, from, source: currentSources[0].source, spec: target, version };
    if (catalog.verifiedCompatibility?.[`${name}@${version}`]?.includes(before.runtimeVersion)) {
      request.exemptRuntime = before.runtimeVersion;
    }
    results.push(await rpc(request));
    console.error(`[hot] ${name} ${from} → ${version} applied`);
  }
  return results;
}