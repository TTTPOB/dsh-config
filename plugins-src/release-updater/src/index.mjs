import { chmodSync, mkdirSync, statSync, unlinkSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { join, sep } from 'node:path';
import semver from 'semver';

export const name = 'release-updater';
export const inject = ['pluginManager'];

// The native picker displays the host of this URL. It is not a pnpm registry.
const githubSource = 'https://github.com/';

export function release(url) {
  if (typeof url !== 'string') return;
  const match = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/releases\/download\/v(\d[\w.-]*)\/([\w.-]+)-\2\.tgz$/.exec(url);
  if (!match) return;
  const [, repo, version, asset] = match;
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

async function probeAsset(spec, signal) {
  // Follow GitHub's signed download redirect, without the API token or a second full download.
  const timeout = AbortSignal.timeout(20000);
  try {
    const response = await fetch(spec, { redirect: 'follow', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    await response.body?.cancel();
    if (!response.ok) return `GitHub Release asset unavailable (HTTP ${response.status})`;
  } catch {
    signal?.throwIfAborted();
    return timeout.aborted ? 'GitHub Release download timed out' : 'Cannot reach GitHub Release asset';
  }
}

async function settled(stage, target, operation) {
  try {
    const result = await operation();
    if (result.application !== 'failed' && result.application !== 'cancelled') return result;
    // Keep native error categories and compatibility details, not pnpm output or private paths.
    const { packageResult, ...failure } = result;
    if (failure.error) {
      const { diagnostic, ...error } = failure.error;
      failure.error = error;
    }
    return failure;
  } catch {
    return {
      changed: false, application: 'failed', stage, target,
      error: { code: 'operation-error', diagnostic: `Release ${stage} failed` },
    };
  }
}

function outcome(result) {
  const reason = result.error?.diagnostic ?? result.error?.code ?? result.restartReason;
  return `${result.application}${reason ? ` (${reason})` : ''}`;
}

export function hotSocket(home, profile) {
  if (typeof profile !== 'string' || !profile || /[/\\\0]/.test(profile)) throw new Error('Invalid profile name');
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
  const connections = new Map();
  const server = createServer(socket => {
    const controller = new AbortController();
    connections.set(socket, controller);
    socket.once('end', () => controller.abort());
    socket.once('close', () => {
      controller.abort();
      connections.delete(socket);
    });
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
      update(request, controller.signal).then(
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
    for (const [socket, controller] of connections) {
      controller.abort();
      socket.destroy();
    }
  };
}

export function apply(ctx, config) {
  const profile = ctx.get('profileContext');
  if (!profile || !Object.hasOwn(config?.profiles ?? {}, profile.name)) return;
  const selected = config.profiles[profile.name];
  if (!Array.isArray(selected) || selected.some(pkg => typeof pkg !== 'string' || !pkg.trim())) {
    throw new TypeError('release-updater: expected an array of package names for this profile');
  }
  const gatedList = config.gatedPackages ?? [];
  if (!Array.isArray(gatedList) || gatedList.some(pkg => typeof pkg !== 'string' || !pkg.trim())) {
    throw new TypeError('release-updater: expected gatedPackages to be an array of package names');
  }
  const packages = new Set(selected);
  const gatedPackages = new Set(gatedList);
  if (!packages.size) return;
  ctx.effect(() => {
    const manager = ctx.pluginManager;
    const activeGates = new Map();
    function installGate(pkg) {
      if (activeGates.has(pkg)) return activeGates.get(pkg);
      const disposers = [
        // Prepend synchronously so the gate blocks before spill-policy and downstream listeners.
        ctx.on('tools/pre-execute', async () => (
          { kind: 'deny', reason: `Plugin ${pkg} is updating; retry this tool call.` }
        ), { prepend: true }),
        ctx.on('tools/post-execute', async () => (
          { kind: 'block', feedback: [{ type: 'text', text: `Tool output withheld while ${pkg} is updating.` }] }
        ), { prepend: true }),
        ctx.on('agent/pre-step', async () => ({ kind: 'reject' }), { prepend: true }),
      ];
      const disposeGate = () => {
        if (!activeGates.delete(pkg)) return;
        for (const dispose of disposers.splice(0)) dispose();
      };
      activeGates.set(pkg, disposeGate);
      return disposeGate;
    }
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
      if (!eligible(bundle) || bundle.source !== source || bundle.version !== version || !bundle.rows?.length) return false;
      const plugins = await manager.listPlugins();
      return bundle.rows.every(row => row.entryId && plugins.some(plugin => plugin.entryId === row.entryId && plugin.fiberPhase === 'active'));
    }
    async function replace(bundle, to, { spec, requestId, registry }, { signal, exemptRuntime } = {}) {
      const { name, source, version: from } = bundle;
      function announce(step) {
        if (requestId !== undefined) ctx.emit('plugin-manager/update-state', { requestId, step });
      }
      announce('checking');
      const problem = await probeAsset(spec, signal);
      if (problem) return refused(bundle, to, problem);
      if (!await active(await installed(name), source, from)) {
        return refused(bundle, to, 'Current bundle is not active or differs from the installation');
      }
      const hadClient = !!ctx.get('clientModules')?.artifactBaseline(name);
      const remove = () => settled('remove', name, () => manager.removeBundle(name));
      async function install(url, version, options) {
        const result = await settled('install', url, () => manager.installBundle(url, {
          enabled: true, saveExact: false, expected: { name, version }, ...options,
        }));
        if (result.application !== 'applied') return result;
        try {
          if (await active(await installed(name), url, version)) {
            const baseline = ctx.get('clientModules')?.artifactBaseline(name);
            if (!hadClient && !baseline) return result;
            const root = join(profile.dir, 'node_modules', name);
            const file = baseline?.path.startsWith(root + sep) && statSync(baseline.path, { throwIfNoEntry: false });
            if (file && file.size === baseline.size && file.mtimeMs === baseline.mtimeMs && file.ctimeMs === baseline.ctimeMs) return result;
            return { ...result, application: 'restart-required', restartReason: 'package-moved' };
          }
        } catch {
          // A failed inventory read after installation also needs recovery.
        }
        return { changed: true, application: 'failed', stage: 'enable', target: name,
          error: { code: 'operation-error', diagnostic: 'Installed but activation not confirmed' } };
      }
      // Once the first write starts, disconnects must not interrupt replacement or recovery.
      signal?.throwIfAborted();
      if (exemptRuntime !== undefined) {
        const grant = await settled('enable', name, () => manager.setVersionExemption(`${name}@${to}`, exemptRuntime, true, true));
        if (grant.application !== 'applied') return refused(bundle, to, `Exact compatibility grant failed: ${outcome(grant)}`);
      }
      const releaseGate = gatedPackages.has(name) ? installGate(name) : undefined;
      const releaseIfActive = async (expectedSource, expectedVersion) => {
        if (!releaseGate) return;
        if (await active(await installed(name), expectedSource, expectedVersion).catch(() => false)) {
          releaseGate();
        }
      };
      announce('removing');
      const removal = await remove();
      if (removal.application !== 'applied') {
        await releaseIfActive(source, from);
        return { from, to, step: 'remove', result: removal };
      }
      announce('installing');
      const result = await install(spec, to, { requestId, registry: registry === githubSource ? undefined : registry });
      const update = { from, to, step: 'install', result };
      if (result.application !== 'failed' && result.application !== 'cancelled') {
        await releaseIfActive(spec, to);
        return update;
      }
      announce('restoring');
      // A failed activation leaves the new dependency installed. Always try the original even if cleanup fails.
      if (result.stage === 'enable') {
        const cleanup = await remove();
        if (cleanup.application !== 'applied') update.cleanup = cleanup;
      }
      const restore = await install(source, from);
      await releaseIfActive(source, from);
      return { ...update, restore };
    }
    async function localUpdate(request, signal) {
      signal.throwIfAborted();
      const { name, source, from, spec, version, expectedRuntime, exemptRuntime } = request ?? {};
      if (!optedIn(name) || !releaseTarget(source, spec, version)) return { error: 'Release update not accepted' };
      // The Host's published resolution records the same app-boot package used by getDshRuntimeVersion().
      const runtime = ctx.get('pluginPackages')?.resolution?.entries.find(entry =>
        entry.scope === 'installation' && entry.name === '@deepseek-ai/dsh-app-boot')?.version;
      if (!runtime) return { error: 'Cannot verify running Host runtime version' };
      if (expectedRuntime !== runtime || (exemptRuntime !== undefined && exemptRuntime !== runtime)) {
        return { error: 'Running Host runtime version differs from the requested version' };
      }
      const bundle = await installed(name);
      if (bundle?.source !== source || bundle.version !== from) return { error: 'Current bundle differs from the installation' };
      const { step, result, cleanup, restore } = await replace(bundle, version, { spec }, { signal, exemptRuntime });
      if (step !== 'install' || result.application !== 'applied') {
        const details = [`${step} ${outcome(result)}`];
        if (cleanup) details.push(`cleanup ${outcome(cleanup)}`);
        if (restore) details.push(restore.application === 'applied' ? 'restored' : `restore-failed: ${outcome(restore)}`);
        return { error: details.join('; ') };
      }
      return { name, from, version, status: 'applied' };
    }
    function updateBundle(...args) {
      const [pkg, version, options] = args;
      const delegate = () => native.updateBundle.apply(this, args);
      // Explicit specs skip version discovery, but still probe the exact download.
      if (!optedIn(pkg) || (!options?.spec && options?.registry !== githubSource) || options.approvedBuilds !== undefined) return delegate();
      return enqueue(async () => {
        const bundle = await installed(pkg);
        if (!eligible(bundle)) return delegate();
        if (options.spec !== undefined) {
          if (!releaseTarget(bundle.source, options.spec, version)) return delegate();
          return replace(bundle, version, options);
        }
        // Recheck the asset before removal, even if the UI still has an earlier listing.
        let target;
        try {
          target = (await githubReleases(bundle)).find(item => item.version === version);
        } catch (error) {
          return refused(bundle, version, error.message);
        }
        if (!target) return refused(bundle, version, 'GitHub Release asset no longer available; check versions again');
        return replace(bundle, version, { requestId: options.requestId, spec: target.spec });
      });
    }
    if (profile.home && process.platform !== 'win32') {
      ctx.inject(['hmr'], scope => {
        scope.effect(() => serve(profile, (request, signal) => enqueue(() => localUpdate(request, signal))));
      });
    }
    const hooks = { listBundles, listVersions, updateBundle };
    const previous = {};
    for (const [key, value] of Object.entries(hooks)) {
      previous[key] = Object.getOwnPropertyDescriptor(manager, key);
      Object.defineProperty(manager, key, { configurable: true, writable: true, value });
    }
    return () => {
      for (const disposeGate of [...activeGates.values()]) disposeGate();
      for (const [key, value] of Object.entries(hooks)) {
        if (Object.getOwnPropertyDescriptor(manager, key)?.value !== value) continue;
        if (previous[key]) Object.defineProperty(manager, key, previous[key]);
        else delete manager[key];
      }
    };
  });
}
