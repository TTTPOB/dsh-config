import { realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import { createRequire } from 'node:module';

export const name = 'release-updater';
export const inject = ['pluginManager'];

function loadSemver() {
  try {
    return createRequire(import.meta.url)('semver');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    // The deployed plugin lives outside the config project's dependency tree.
    const cli = createRequire(realpathSync(process.argv[1]));
    const base = createRequire(cli.resolve('@deepseek-ai/dsh-base'));
    return createRequire(base.resolve('@deepseek-ai/dsh-plugin-manager'))('semver');
  }
}

let semver;
export function release(url) {
  if (typeof url !== 'string') return;
  const match = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/releases\/download\/v(\d[\w.-]*)\/([\w.-]+)-\2\.tgz$/.exec(url);
  if (!match) return;
  const [, repo, version, asset] = match;
  semver ??= loadSemver();
  if (semver.valid(version) === version) return { repo, version, asset };
}

export function releaseTarget(source, spec, version) {
  const current = release(source);
  const target = release(spec);
  return !!current && !!target && current.repo === target.repo && current.asset === target.asset
    && target.version === version && semver.gt(version, current.version);
}

async function settled(stage, target, operation) {
  try {
    return await operation();
  } catch (error) {
    return {
      changed: false, application: 'failed', stage, target,
      error: { code: 'operation-error', diagnostic: error.message ?? String(error) },
    };
  }
}

function failed(result) {
  return result.application === 'failed' || result.application === 'cancelled';
}

async function replace(ctx, manager, bundle, to, { spec, requestId, registry }) {
  const { name, source, version: from } = bundle;
  const clients = ctx.get('clientModules');
  const hadClient = !!clients?.artifactBaseline(name);
  function announce(step) {
    if (requestId !== undefined) ctx.emit('plugin-manager/update-state', { requestId, step });
  }
  function remove() {
    return settled('remove', name, () => manager.removeBundle(name));
  }
  function install(url, version, options) {
    // Native install validates the manifest, bundle and exact compatibility exemptions.
    return settled('install', url, () => manager.installBundle(url, {
      enabled: true, saveExact: false, expected: { name, version }, ...options,
    }));
  }
  announce('checking');
  announce('removing');
  const removal = await remove();
  if (removal.application !== 'applied') return { from, to, step: 'remove', result: removal };
  announce('installing');
  const result = await install(spec, to, { requestId, registry });
  const update = { from, to, step: 'install', result };
  if (result.application === 'applied') {
    // A successful installation alone does not establish which client artifact the Host is serving.
    const baseline = clients?.artifactBaseline(name);
    if (hadClient || baseline) {
      const root = join(ctx.get('profileContext').dir, 'node_modules', name);
      const file = baseline?.path.startsWith(root + sep) && statSync(baseline.path, { throwIfNoEntry: false });
      if (!file || file.size !== baseline.size || file.mtimeMs !== baseline.mtimeMs || file.ctimeMs !== baseline.ctimeMs) {
        return { ...update, result: { ...result, application: 'restart-required', restartReason: 'package-moved' } };
      }
    }
  }
  if (!failed(result)) return update;
  announce('restoring');
  // A failed activation leaves the new dependency installed. Cancellation must not stop recovery.
  if (result.stage === 'enable') await remove();
  return { ...update, restore: await install(source, from) };
}

export function apply(ctx, config) {
  if (!Array.isArray(config?.packages) || config.packages.some(pkg => typeof pkg !== 'string' || !pkg.trim())) {
    throw new TypeError('release-updater: packages must be an array of package names');
  }
  const packages = new Set(config.packages);
  ctx.effect(() => {
    const manager = ctx.pluginManager;
    const descriptor = Object.getOwnPropertyDescriptor(manager, 'updateBundle');
    const original = manager.updateBundle;
    let pending = Promise.resolve();
    function updateBundle(...args) {
      const [pkg, version, options] = args;
      const delegate = () => original.apply(this, args);
      // Build approvals must be recorded before removal; only native updates can do so.
      if (!packages.has(pkg) || !options?.spec || options.approvedBuilds !== undefined || !ctx.get('hmr')) return delegate();
      const run = pending.then(async () => {
        const bundles = await manager.listBundles({ names: [pkg] });
        const bundle = bundles.find(item => item.name === pkg);
        if (!bundle?.installed || !bundle.enabled || !bundle.removable || bundle.official || bundle.optional
          || bundle.availability !== 'profile' || bundle.readOnlyReason || bundle.error
          || !releaseTarget(bundle.source, options.spec, version) || release(bundle.source).version !== bundle.version) {
          return delegate();
        }
        return replace(ctx, manager, bundle, version, options);
      });
      pending = run.catch(() => {});
      return run;
    }
    Object.defineProperty(manager, 'updateBundle', { configurable: true, writable: true, value: updateBundle });
    return () => {
      if (Object.getOwnPropertyDescriptor(manager, 'updateBundle')?.value !== updateBundle) return;
      if (descriptor) Object.defineProperty(manager, 'updateBundle', descriptor);
      else delete manager.updateBundle;
    };
  });
}
