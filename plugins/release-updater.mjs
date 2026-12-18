import { chmodSync, mkdirSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { join, sep } from 'node:path';
import { createRequire } from 'node:module';

export const name = 'release-updater';
export const inject = ['pluginManager'];

// The native picker displays the host of this URL. It is not a pnpm registry.
const githubSource = 'https://github.com/';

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

// Keep the authorization header on api.github.com, including on subsequent pages.
async function githubReleases(bundle, signal) {
  const { repo } = release(bundle.source);
  const headers = { Accept: 'application/vnd.github+json' };
  const token = process.env.DSH_RELEASE_GITHUB_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  const timeout = AbortSignal.timeout(20000);
  const options = { headers, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout };
  const releases = [];
  for (let page = 1; ; page++) {
    const url = `https://api.github.com/repos/${repo}/releases?per_page=100&page=${page}`;
    const response = await fetch(url, options).catch(() => {
      if (signal?.aborted) throw new Error('GitHub Release check cancelled');
      if (timeout.aborted) throw new Error('GitHub Release check timed out');
      throw new Error(`Cannot reach GitHub Releases for ${repo}`);
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
        throw new Error(`GitHub API rate limit reached; retry later${token ? '' : ' or set DSH_RELEASE_GITHUB_TOKEN on the Host'}`);
      }
      if (response.status === 401) throw new Error('GitHub authentication failed; check DSH_RELEASE_GITHUB_TOKEN on the Host');
      throw new Error(`Cannot read GitHub Releases for ${repo} (HTTP ${response.status})`);
    }
    const rows = await response.json().catch(() => null);
    if (!Array.isArray(rows)) throw new Error('Invalid GitHub Releases response');
    for (const row of rows) {
      if (row?.draft !== false || !row.tag_name?.startsWith('v') || !Array.isArray(row.assets)) continue;
      const version = row.tag_name.slice(1);
      const asset = row.assets.find(item => item.state === 'uploaded' && releaseTarget(bundle.source, item.browser_download_url, version));
      if (asset) releases.push({ version, spec: asset.browser_download_url, publishedAt: row.published_at,
        prerelease: row.prerelease || !!semver.prerelease(version) });
    }
    if (!response.headers.get('link')?.includes('rel="next"')) break;
  }
  return releases.sort((a, b) => semver.rcompare(a.version, b.version));
}

function refused(bundle, to, diagnostic) {
  return {
    from: bundle.version, to, step: 'check',
    result: { changed: false, application: 'failed', stage: 'install', target: bundle.name, error: { code: 'operation-error', diagnostic } },
  };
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

export function hotSocket(home, profile) {
  if (!profile || /[/\\\0]/.test(profile)) throw new Error('Invalid profile name');
  const path = join(home, 'run', 'release-updater', `${profile}.sock`);
  if (Buffer.byteLength(path) > (process.platform === 'linux' ? 107 : 103)) throw new Error('Release socket path too long');
  return path;
}

function serve({ home, name }, update) {
  const path = hotSocket(home, name);
  const dir = join(home, 'run', 'release-updater');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  let disposed = false;
  const connections = new Set();
  const server = createServer(socket => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
    let input = '';
    socket.setEncoding('utf8');
    socket.setTimeout(10000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.on('data', function read(chunk) {
      input += chunk;
      if (input.length > 16384) return socket.destroy();
      if (!input.includes('\n')) return;
      socket.off('data', read);
      socket.setTimeout(0);
      let request;
      try {
        request = JSON.parse(input);
      } catch {
        return socket.end('{"error":"Invalid request"}\n');
      }
      update(request).then(
        value => socket.end(JSON.stringify(value) + '\n'),
        () => socket.end('{"error":"Release update failed; outcome unknown"}\n'),
      );
    });
  });
  const warn = error => console.warn(`release-updater: ${name} socket unavailable (${error.code})`);
  server.unref();
  server.on('listening', () => {
    try {
      chmodSync(path, 0o600);
    } catch (error) {
      server.close();
      warn(error);
    }
  });
  server.once('error', error => {
    if (disposed || error.code !== 'EADDRINUSE') return warn(error);
    // Only reclaim a socket left by a dead Host.
    const probe = createConnection(path, () => { probe.destroy(); warn(error); });
    probe.on('error', cause => {
      if (disposed || cause.code !== 'ECONNREFUSED') return warn(cause);
      try {
        unlinkSync(path);
        server.on('error', warn);
        server.listen(path);
      } catch (failure) {
        warn(failure);
      }
    });
  });
  server.listen(path);
  return () => {
    disposed = true;
    if (server.listening) server.close();
    for (const socket of connections) socket.destroy();
  };
}

export function apply(ctx, config) {
  if (!Array.isArray(config?.packages) || config.packages.some(pkg => typeof pkg !== 'string' || !pkg.trim())) {
    throw new TypeError('release-updater: packages must be an array of package names');
  }
  const packages = new Set(config.packages);
  ctx.effect(() => {
    const manager = ctx.pluginManager;
    const native = {
      listBundles: manager.listBundles,
      listVersions: manager.listVersions,
      updateBundle: manager.updateBundle,
    };
    const optedIn = pkg => packages.has(pkg) && !!ctx.get('hmr');
    function eligible(bundle) {
      return bundle?.installed && bundle.enabled && bundle.removable && !bundle.official && !bundle.optional
        && bundle.availability === 'profile' && !bundle.readOnlyReason && !bundle.error
        && bundle.version && release(bundle.source)?.version === bundle.version;
    }
    async function installed(pkg) {
      const bundles = await native.listBundles.call(manager, { names: [pkg] });
      return bundles.find(item => item.name === pkg);
    }
    // The existing Web client uses this flag to expose its version picker. Keep the real source URL.
    async function listBundles(...args) {
      const bundles = await native.listBundles.apply(this, args);
      return bundles.map(bundle => optedIn(bundle.name) && eligible(bundle) ? { ...bundle, update: 'registry' } : bundle);
    }
    async function listVersions(...args) {
      const [pkg, , signal] = args;
      const bundle = optedIn(pkg) && await installed(pkg);
      if (!eligible(bundle)) return native.listVersions.apply(this, args);
      try {
        const releases = await githubReleases(bundle, signal);
        const versions = releases.map(({ version, prerelease, publishedAt }) => ({
          version, prerelease, publishedAt, tags: [], bundle: true,
        }));
        return { status: 'listed', installed: bundle.version, registry: githubSource, attempts: [], versions, omitted: 0 };
      } catch (error) {
        return { status: 'refused', problem: 'network', reason: error.message, attempts: [] };
      }
    }
    let pending = Promise.resolve();
    function enqueue(operation) {
      const run = pending.then(operation);
      pending = run.catch(() => {});
      return run;
    }
    async function active(bundle, source, version) {
      if (!eligible(bundle) || bundle.source !== source || bundle.version !== version || !bundle.rows.length) return false;
      const plugins = await manager.listPlugins();
      return bundle.rows.every(row => plugins.some(plugin => plugin.entryId === row.entryId && plugin.fiberPhase === 'active'));
    }
    async function localUpdate({ name, source, from, spec, version, exemptRuntime } = {}) {
      if (!optedIn(name) || !releaseTarget(source, spec, version)) return { error: 'Release update not accepted' };
      const bundle = await installed(name);
      if (!await active(bundle, source, from)) return { error: 'Current bundle is not active or differs from the installation' };
      if (exemptRuntime !== undefined) {
        if (typeof exemptRuntime !== 'string') return { error: 'Invalid runtime version' };
        const grant = await manager.setVersionExemption(`${name}@${version}`, exemptRuntime, true, true);
        if (grant.application !== 'applied') return { error: 'Exact compatibility grant failed' };
      }
      const { step, result, restore } = await replace(ctx, manager, bundle, version, { spec });
      if (restore) {
        const restored = restore.application === 'applied' && await active(await installed(name), source, from);
        return { error: restored ? 'restored' : 'restore-failed' };
      }
      if (step !== 'install' || result.application !== 'applied') {
        return { error: `${step} ${result.application} (${result.error?.code ?? result.restartReason ?? 'unknown'})` };
      }
      if (!await active(await installed(name), spec, version)) return { error: 'Installed but activation not confirmed' };
      return { name, from, version, status: 'applied' };
    }
    function updateBundle(...args) {
      const [pkg, version, options] = args;
      const delegate = () => native.updateBundle.apply(this, args);
      // Explicit specs stay offline until install.
      if (!optedIn(pkg) || (!options?.spec && options?.registry !== githubSource) || options.approvedBuilds !== undefined) return delegate();
      return enqueue(async () => {
        const bundle = await installed(pkg);
        if (!eligible(bundle)) return delegate();
        if (options.spec !== undefined) {
          if (!releaseTarget(bundle.source, options.spec, version)) return delegate();
          return replace(ctx, manager, bundle, version, options);
        }
        // Recheck the asset before removal, even if the UI still has an earlier listing.
        let target;
        try {
          target = (await githubReleases(bundle)).find(item => item.version === version);
        } catch (error) {
          return refused(bundle, version, error.message);
        }
        if (!target) return refused(bundle, version, 'GitHub Release asset no longer available; check versions again');
        return replace(ctx, manager, bundle, version, { requestId: options.requestId, spec: target.spec });
      });
    }
    const profile = ctx.get('profileContext');
    if (profile?.home && process.platform !== 'win32') {
      ctx.inject(['hmr'], scope => {
        scope.effect(() => serve(profile, request => enqueue(() => localUpdate(request))));
      });
    }
    const hooks = { listBundles, listVersions, updateBundle };
    const previous = {};
    for (const [key, value] of Object.entries(hooks)) {
      previous[key] = Object.getOwnPropertyDescriptor(manager, key);
      Object.defineProperty(manager, key, { configurable: true, writable: true, value });
    }
    return () => {
      for (const [key, value] of Object.entries(hooks)) {
        if (Object.getOwnPropertyDescriptor(manager, key)?.value !== value) continue;
        if (previous[key]) Object.defineProperty(manager, key, previous[key]);
        else delete manager[key];
      }
    };
  });
}
