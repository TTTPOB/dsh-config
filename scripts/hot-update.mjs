import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { releaseTarget } from '../plugins/release-updater.mjs';
import { createHotRpc } from './hot-rpc.mjs';

// A hot run never publishes a manifest. Predict the only changes pnpm may make.
export function planHotUpdate(preview, allowed, deployment, targets) {
  const projected = new Map();
  for (const [profile, { packagePath }] of Object.entries(deployment.profiles)) {
    projected.set(packagePath, JSON.parse(readFileSync(packagePath, 'utf8')));
  }
  const bundles = [];
  for (const row of preview.entries.filter(row => row.changed)) {
    const manifest = projected.get(deployment.profiles[row.profile]?.packagePath);
    if (row.scope === 'profile' && allowed[row.profile]?.includes(row.name)
      && manifest.dsh?.profile?.bundles?.includes(row.name) && row.status === 'verified-release'
      && releaseTarget(manifest.dependencies?.[row.name], row.target, row.version)) {
      manifest.dependencies[row.name] = row.target;
      row.action = 'hot-bundle';
      bundles.push(row);
    } else row.action = 'cold';
  }
  // Do not combine a new plugin with a pending runtime or profile migration.
  const cold = preview.layoutMigration || preview.runtime?.changed
    || preview.files.some(file => file.changed && !projected.has(file.path))
    || Object.entries(targets.profiles).some(([profile, target]) =>
      !isDeepStrictEqual(projected.get(deployment.profiles[profile].packagePath), target));
  return { bundles, cold };
}

export async function applyHotBundles(bundles, deployment, before, catalog, createRpc = createHotRpc) {
  const expectedRuntime = before.runtimeVersion;
  const requests = bundles.map(({ profile, name, version, target, currentSources }) => {
    const from = before.checks.find(check => check.profile === profile && check.name === name)?.installedVersion;
    if (!from) throw new Error(`[${profile}] ${name}: missing installed version`);
    const request = { name, from, source: currentSources[0].source, spec: target, version, expectedRuntime };
    if (catalog.verifiedCompatibility?.[`${name}@${version}`]?.includes(expectedRuntime)) {
      request.exemptRuntime = expectedRuntime;
    }
    return { profile, request };
  });
  const results = [];
  for (const { profile, request } of requests) {
    const rpc = createRpc({ home: deployment.home, profile });
    results.push({ ...await rpc(request), profile });
    console.error(`[hot] [${profile}] ${request.name} ${request.from} → ${request.version} applied`);
  }
  return results;
}