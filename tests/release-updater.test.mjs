import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, releaseTarget } from '../plugins/release-updater.mjs';

const pkg = '@example/demo';
const from = '1.0.0-rc.2';
const to = '1.0.0-rc.10';
const asset = v => `https://github.com/org/demo/releases/download/v${v}/example-demo-${v}.tgz`;
const source = asset(from);
const spec = asset(to);

test.beforeEach(t => {
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, spec);
    return new Response();
  });
});

function fixture({ bundle = {}, packages = [pkg], hmr = true, remove, install, clientModules, dir = '/profile' } = {}) {
  const calls = [];
  const progress = [];
  const current = {
    name: pkg, installed: true, enabled: true, removable: true, official: false, optional: false,
    availability: 'profile', source, version: from, rows: [{ entryId: 'a' }, { entryId: 'b' }], ...bundle,
  };
  const native = { native: true };
  const manager = {
    async listPlugins() {
      return current.rows.map(({ entryId }) => ({ entryId, fiberPhase: 'active' }));
    },
    async listBundles({ names } = {}) {
      return !names || names.includes(current.name) ? [current] : [];
    },
    async listVersions(...args) {
      assert.equal(this, manager);
      calls.push(['versions', ...args]);
      return native;
    },
    async updateBundle(...args) {
      assert.equal(this, manager);
      calls.push(['native', ...args]);
      return native;
    },
    async removeBundle(name) {
      calls.push(['remove', name]);
      return remove ? remove() : { application: 'applied', stage: 'remove' };
    },
    async installBundle(url, options) {
      calls.push(['install', url, options]);
      const result = await install?.(url);
      if (result && result.application !== 'applied') return result;
      current.version = options.expected.version;
      current.source = url;
      return result ?? { application: 'applied', stage: 'enable', version: current.version };
    },
  };
  let dispose;
  apply({
    pluginManager: manager,
    get: key => ({ hmr, clientModules, profileContext: { dir, name: 'test' } })[key],
    effect: register => { dispose = register(); },
    emit: (event, data) => progress.push([event, data]),
  }, { profiles: { test: packages } });
  return { manager, calls, progress, dispose, native };
}

function github(t, rows, token) {
  const key = 'DSH_RELEASE_GITHUB_TOKEN';
  const previous = process.env[key];
  const set = value => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };
  set(token);
  t.after(() => set(previous));
  return t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === spec) return new Response();
    if (rows instanceof Error) throw rows;
    return typeof rows === 'function' ? rows(url, options) : Response.json(rows);
  });
}

const published = (version, ...urls) => ({
  tag_name: `v${version}`, published_at: '2026-10-01T00:00:00Z', prerelease: false, draft: false,
  assets: (urls.length ? urls : [asset(version)]).map(browser_download_url => ({ state: 'uploaded', browser_download_url })),
});

test('GUI lists only newer artifacts of the installed repository and passes a confirmed asset to native install', async t => {
  const rows = [published(from), published(to), published('1.0.2'), published('1.0.10'),
    published('2.0.0', asset('2.0.0').replace('example-demo-', 'other-')),
    published('3.0.0', asset('3.0.0').replace('/org/', '/another/')),
    published('4.0.0', asset('5.0.0')), published('6.0.0', 'SHA256SUMS')];
  rows[2].prerelease = true;
  const unfinished = published('7.0.0');
  unfinished.assets[0].state = 'starter';
  rows.push(unfinished, { ...published('8.0.0'), draft: true });
  const gh = github(t, rows);
  const { manager, calls, dispose } = fixture();
  const [bundle] = await manager.listBundles({});
  assert.equal(bundle.update, 'registry');
  assert.equal(bundle.source, source);
  assert.equal(gh.mock.callCount(), 0);
  const signal = new AbortController().signal;
  const list = await manager.listVersions(pkg, {}, signal);
  assert.equal(list.status, 'listed');
  assert.equal(list.installed, from);
  assert.deepEqual(list.versions.map(v => [v.version, v.prerelease]), [['1.0.10', false], ['1.0.2', true], [to, true]]);
  const [url, options] = gh.mock.calls[0].arguments;
  assert.equal(url, 'https://api.github.com/repos/org/demo/releases?per_page=100&page=1');
  assert.equal(new Headers(options.headers).has('authorization'), false);
  assert.equal(options.signal.aborted, false);
  const answer = await manager.updateBundle(pkg, to, { registry: list.registry, requestId: 'gui' });
  assert.equal(answer.result.application, 'applied');
  assert.deepEqual(calls.map(([op, value]) => [op, value]), [['remove', pkg], ['install', spec]]);
  assert.equal(new URL(list.registry).host, new URL(spec).host);
  assert.equal(calls[1][2].registry, undefined);
  assert.equal(calls[1][2].requestId, 'gui');
  dispose();
  assert.equal((await manager.listBundles())[0].update, undefined);
  assert.equal((await manager.listVersions(pkg)).native, true);
});

test('optional token authenticates only fixed GitHub API pages and never enters the wire result', async t => {
  const token = 'fixture-only';
  const api = github(t, url => new URL(url).searchParams.get('page') === '1'
    ? Response.json([published(to)], { headers: { Link: '<https://other.example/page>; rel="next"' } })
    : Response.json([published('1.0.0')]), token);
  const list = await fixture().manager.listVersions(pkg);
  assert.deepEqual(list.versions.map(v => v.version), ['1.0.0', to]);
  assert.equal(JSON.stringify(list).includes(token), false);
  for (const { arguments: [url, options] } of api.mock.calls) {
    assert.equal(new URL(url).origin, 'https://api.github.com');
    assert.equal(options.redirect, 'error');
    assert.equal(new Headers(options.headers).get('authorization'), `Bearer ${token}`);
  }
});

test('rate limits and invalid credentials give actionable errors before removal without relaying response bodies', async t => {
  const statuses = [403, 401];
  github(t, () => new Response('private response', { status: statuses.shift(), headers: { 'x-ratelimit-remaining': '0' } }));
  const { manager, calls } = fixture();
  const list = await manager.listVersions(pkg);
  assert.match(list.reason, /rate limit.*DSH_RELEASE_GITHUB_TOKEN/);
  const failure = await manager.updateBundle(pkg, to, { registry: 'https://github.com/' });
  assert.match(failure.result.error.diagnostic, /authentication failed/);
  assert.equal(JSON.stringify([list, failure]).includes('private response'), false);
  assert.deepEqual(calls, []);
});

test('GUI confirmation rechecks a vanished asset before removal', async t => {
  const rows = [published(to)];
  github(t, rows);
  const { manager, calls } = fixture();
  const list = await manager.listVersions(pkg);
  rows.pop();
  const answer = await manager.updateBundle(pkg, list.versions[0].version, { registry: list.registry });
  assert.equal(answer.step, 'check');
  assert.equal(answer.result.changed, false);
  assert.deepEqual(calls, []);
});

test('explicit specs skip failed version discovery and probe only their exact asset', async t => {
  const gh = github(t, new Error('private stderr'));
  const { manager, calls } = fixture();
  const list = await manager.listVersions(pkg);
  assert.equal(list.status, 'refused');
  assert.match(list.reason, /Cannot reach GitHub Releases/);
  assert.doesNotMatch(list.reason, /private stderr/);
  const failure = await manager.updateBundle(pkg, to, { registry: 'https://github.com/' });
  assert.equal(failure.step, 'check');
  assert.deepEqual(calls, []);
  const count = gh.mock.callCount();
  assert.equal((await manager.updateBundle(pkg, to, { spec })).result.application, 'applied');
  for (const opts of [{ hmr: false }, { packages: [] }, { bundle: { source: 'npm:other', update: 'git' } }]) {
    const other = fixture(opts);
    assert.notEqual((await other.manager.listBundles())[0].update, 'registry');
    assert.equal(await other.manager.listVersions(pkg), other.native);
  }
  assert.deepEqual(gh.mock.calls.slice(count).map(call => call.arguments[0]), [spec]);
});

test('anonymous asset probe follows redirects with a deadline and stops before removal on HTTP or network failure', async t => {
  const { manager, calls } = fixture();
  const gh = github(t, [published(to)], 'fixture-only');
  gh.mock.mockImplementation(async url => {
    if (url !== spec) return Response.json([published(to)]);
    return new Response('private response', { status: 404 });
  });
  const failure = await manager.updateBundle(pkg, to, { registry: 'https://github.com/' });
  assert.match(failure.result.error.diagnostic, /404/);
  const [url, options] = gh.mock.calls.at(-1).arguments;
  assert.equal(url, spec);
  assert.equal(options.redirect, 'follow');
  assert.ok(options.signal instanceof AbortSignal);
  assert.equal(new Headers(options.headers).has('authorization'), false);
  gh.mock.mockImplementation(async () => { throw new Error('private network error'); });
  const offline = await manager.updateBundle(pkg, to, { spec });
  assert.equal(offline.step, 'check');
  assert.doesNotMatch(JSON.stringify([failure, offline]), /private|fixture-only/);
  assert.deepEqual(calls, []);
});

test('GUI refuses missing or inactive rows and verifies activation after replacement and restoration', async () => {
  for (const rows of [[], [{ entryId: 'a' }, {}]]) {
    const { manager, calls } = fixture({ bundle: { rows } });
    assert.equal((await manager.updateBundle(pkg, to, { spec })).step, 'check');
    assert.deepEqual(calls, []);
  }
  const { manager, calls } = fixture();
  const plugins = manager.listPlugins;
  manager.listPlugins = async () => {
    const rows = await plugins();
    if (calls.length) rows[1].fiberPhase = 'failed';
    return rows;
  };
  const answer = await manager.updateBundle(pkg, to, { spec });
  assert.equal(answer.result.application, 'failed');
  assert.equal(answer.restore.application, 'failed');
  assert.deepEqual(calls.map(([op, target]) => [op, target]), [['remove', pkg], ['install', spec], ['remove', pkg], ['install', source]]);
});

test('failed cleanup and recovery retain separate categories without external diagnostics', async () => {
  let removes = 0;
  const failure = (stage, code) => ({ application: 'failed', stage, error: { code, diagnostic: 'private failure' }, packageResult: { output: 'private output' } });
  const { manager } = fixture({
    remove: () => ++removes === 1 ? { application: 'applied' } : failure('remove', 'bundle-in-use'),
    install: url => url === spec ? failure('enable', 'operation-error') : failure('install', 'already-installed'),
  });
  const answer = await manager.updateBundle(pkg, to, { spec });
  assert.equal(answer.cleanup.error.code, 'bundle-in-use');
  assert.equal(answer.restore.error.code, 'already-installed');
  assert.doesNotMatch(JSON.stringify(answer), /private/);
});

test('GUI install failure restores the original release without querying for a substitute', async t => {
  const gh = github(t, [published(to)]);
  const { manager, calls } = fixture({ install: url => ({ application: url === spec ? 'failed' : 'applied', stage: 'install' }) });
  const answer = await manager.updateBundle(pkg, to, { registry: 'https://github.com/', requestId: 'gui' });
  assert.equal(answer.restore.application, 'applied');
  assert.deepEqual(gh.mock.calls.map(call => new URL(call.arguments[0]).host), ['api.github.com', 'github.com']);
  assert.deepEqual(calls.filter(([op]) => op === 'install').map(([, url]) => url), [spec, source]);
});

test('only matching pinned releases of the same artifact advance by SemVer precedence', () => {
  assert.ok(releaseTarget(source, spec, to));
  assert.ok(releaseTarget(source, asset('1.0.0'), '1.0.0'));
  for (const [old, url, version] of [
    [source, spec, from], [source, source, from], [spec, source, from], ['latest', spec, to],
    [source, spec.replace('/org/', '/other/'), to], [source, spec.replace('/demo/', '/other/'), to],
    [source, spec.replace('example-demo-', 'other-'), to], [source, spec.replace(`v${to}`, 'latest'), to],
    [source, spec.replace(`-${to}.tgz`, `-${from}.tgz`), to], [source, spec + '?download=1', to],
    [source, spec.replace('github.com', 'github.com.invalid'), to], [source, asset('2.0'), '2.0'],
  ]) assert.equal(releaseTarget(old, url, version), false, `${old} -> ${url} at ${version}`);
});

test('delegates unchanged outside the opted-in live profile path', async () => {
  for (const opts of [
    { packages: [] }, { hmr: false }, { bundle: { name: 'other' } }, { bundle: { enabled: false } },
    { bundle: { removable: false } }, { bundle: { installed: false } }, { bundle: { official: true } },
    { bundle: { availability: 'installation' } }, { bundle: { readOnlyReason: 'management-required' } },
    { bundle: { source: `${pkg}@${from}` } }, { bundle: { version: '0.1.0' } },
    { options: undefined }, { options: { spec, approvedBuilds: ['dependency'] } }, { options: { spec: source } },
  ]) {
    const { manager, calls, native } = fixture(opts);
    const args = [pkg, to, 'options' in opts ? opts.options : { spec }];
    assert.equal(await manager.updateBundle(...args), native);
    assert.deepEqual(calls, [['native', ...args]]);
  }
});

test('serializes the whole update and rechecks inventory before a duplicate removal', async () => {
  const { manager, calls, progress, native } = fixture();
  const options = { spec, requestId: 'update-1', registry: null };
  const update = () => manager.updateBundle(pkg, to, options);
  const [first, second] = await Promise.all([update(), update()]);
  assert.deepEqual(first, { from, to, step: 'install', result: { application: 'applied', stage: 'enable', version: to } });
  assert.equal(second, native);
  assert.deepEqual(calls, [
    ['remove', pkg],
    ['install', spec, { enabled: true, saveExact: false, expected: { name: pkg, version: to }, requestId: options.requestId, registry: options.registry }],
    ['native', pkg, to, options],
  ]);
  assert.deepEqual(progress, ['checking', 'removing', 'installing'].map(step =>
    ['plugin-manager/update-state', { step, requestId: options.requestId }]));
});

test('stops on removal refusal and reports a rejected operation without poisoning the queue', async () => {
  let count = 0;
  const refusal = { application: 'failed', stage: 'remove', error: { code: 'bundle-in-use' } };
  const { manager, calls } = fixture({ remove() {
    if (++count === 1) throw new Error('lock timeout');
    return refusal;
  } });
  const update = () => manager.updateBundle(pkg, to, { spec });
  const failure = await update();
  assert.equal(failure.step, 'remove');
  assert.doesNotMatch(failure.result.error.diagnostic, /lock timeout/);
  assert.deepEqual((await update()).result, refusal);
  assert.deepEqual(calls, [['remove', pkg], ['remove', pkg]]);
});

test('an explicit asset ignores the picker registry and strips cancelled package output', async () => {
  const { manager, calls } = fixture({ install: url => url === spec
    ? { application: 'cancelled', stage: 'install', packageResult: { output: 'private output' } }
    : { application: 'applied', stage: 'enable' } });
  const answer = await manager.updateBundle(pkg, to, { spec, registry: 'https://github.com/' });
  assert.equal(calls[1][2].registry, undefined);
  assert.equal(answer.result.application, 'cancelled');
  assert.equal(answer.restore.application, 'applied');
  assert.doesNotMatch(JSON.stringify(answer), /private output/);
});

test('preserves a compatibility refusal or cancellation and restores the exact prior release independently', async () => {
  for (const result of [
    { application: 'failed', stage: 'install', error: { code: 'incompatible-version', incompatible: [{ name: pkg, version: to }] } },
    { application: 'cancelled', stage: 'install' },
  ]) {
    const restore = { application: 'applied', stage: 'enable' };
    const { manager, calls, progress } = fixture({ install: url => url === spec ? result : restore });
    const answer = await manager.updateBundle(pkg, to, { spec, requestId: 'cancel-me' });
    assert.deepEqual(answer, { from, to, step: 'install', result, restore });
    assert.deepEqual(calls.at(-1), ['install', source, { enabled: true, saveExact: false, expected: { name: pkg, version: from } }]);
    assert.equal(progress.at(-1)[1].step, 'restoring');
  }
});

test('removes a failed activation and reports a failed recovery alongside the original failure', async () => {
  const result = { application: 'failed', stage: 'enable' };
  const { manager, calls } = fixture({ install(url) {
    if (url === spec) return result;
    throw new Error('offline');
  } });
  const answer = await manager.updateBundle(pkg, to, { spec });
  assert.deepEqual(answer.result, result);
  assert.equal(answer.restore.application, 'failed');
  assert.doesNotMatch(answer.restore.error.diagnostic, /offline/);
  assert.deepEqual(calls.map(([op, target]) => [op, target]), [['remove', pkg], ['install', spec], ['remove', pkg], ['install', source]]);
});

test('a served artifact matching the new package is live; a stale baseline at the same path is not', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'release-client-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'node_modules', pkg);
  mkdirSync(root, { recursive: true });
  const path = join(root, 'client.js');
  writeFileSync(path, 'first');
  const baseline = { ...statSync(path), path };
  const update = () => fixture({ dir, clientModules: { artifactBaseline: () => baseline } }).manager.updateBundle(pkg, to, { spec });
  assert.equal((await update()).result.application, 'applied');
  writeFileSync(path, 'second');
  assert.equal((await update()).result.application, 'restart-required');
});

test('recovery cannot claim a live restore when the client artifact has disappeared', async () => {
  let baseline = { path: '/old/client.js' };
  const { manager } = fixture({
    clientModules: { artifactBaseline: () => baseline },
    install(url) {
      baseline = undefined;
      return { application: url === spec ? 'failed' : 'applied', stage: 'install' };
    },
  });
  const answer = await manager.updateBundle(pkg, to, { spec });
  assert.equal(answer.restore.application, 'restart-required');
  assert.equal(answer.restore.restartReason, 'package-moved');
});

test('a stale client artifact cannot turn an installed package into a live success', async () => {
  const clientModules = { artifactBaseline: () => ({ path: '/old/client.js' }) };
  const { manager } = fixture({ clientModules });
  const answer = await manager.updateBundle(pkg, to, { spec });
  assert.equal(answer.result.application, 'restart-required');
  assert.equal(answer.result.restartReason, 'package-moved');
});

test('disposal restores the original method without overwriting a later hook', async () => {
  const { manager, dispose, native } = fixture();
  dispose();
  assert.equal(await manager.updateBundle(pkg, to, { spec }), native);
  const other = fixture();
  const later = () => 'later';
  other.manager.updateBundle = later;
  other.dispose();
  assert.equal(other.manager.updateBundle, later);
});

function gatedFixture({ gatedPackages = [pkg], packages = [pkg], remove, install, listPlugins } = {}) {
  const hooks = new Map();
  const on = (event, fn, options) => {
    const list = hooks.get(event) ?? [];
    const entry = { fn, removed: false };
    if (options?.prepend) list.unshift(entry);
    else list.push(entry);
    hooks.set(event, list);
    return () => {
      entry.removed = true;
      const idx = list.indexOf(entry);
      if (idx >= 0) list.splice(idx, 1);
    };
  };
  const waterfall = (event, ...args) => {
    const inner = args.pop();
    const snapshot = [...(hooks.get(event) ?? [])];
    let index = 0;
    const dispatch = () => {
      while (snapshot[index]?.removed) index++;
      const hook = snapshot[index++];
      if (!hook) return inner();
      return hook.fn(...args, dispatch);
    };
    return dispatch();
  };
  const current = {
    name: pkg, installed: true, enabled: true, removable: true, official: false, optional: false,
    availability: 'profile', source, version: from, rows: [{ entryId: 'a' }],
  };
  const manager = {
    async listPlugins() {
      return listPlugins ? listPlugins(current) : current.rows.map(({ entryId }) => ({ entryId, fiberPhase: 'active' }));
    },
    async listBundles({ names } = {}) {
      return !names || names.includes(current.name) ? [current] : [];
    },
    async listVersions() { return {}; },
    async updateBundle() { return {}; },
    async removeBundle() {
      return remove ? remove(current) : { application: 'applied', stage: 'remove' };
    },
    async installBundle(url, options) {
      const result = await install?.(url, current);
      if (result && result.application !== 'applied') return result;
      current.version = options.expected.version;
      current.source = url;
      return result ?? { application: 'applied', stage: 'enable', version: current.version };
    },
  };
  let dispose;
  apply({
    pluginManager: manager,
    on,
    get: key => ({ hmr: true, profileContext: { dir: '/profile', name: 'test' } })[key],
    effect: register => { dispose = register(); },
    emit: () => {},
  }, { profiles: { test: packages }, gatedPackages });
  return { manager, on, waterfall, dispose, current };
}

test('gated package blocks tool and step hooks fail-closed across the remove/install gap and lifts after activation', async () => {
  let enterRemove, releaseRemove, releaseInstall;
  const inRemove = new Promise(resolve => { enterRemove = resolve; });
  const removeGate = new Promise(resolve => { releaseRemove = resolve; });
  const installGate = new Promise(resolve => { releaseInstall = resolve; });
  const fx = gatedFixture({
    async remove() {
      enterRemove();
      await removeGate;
      return { application: 'applied', stage: 'remove' };
    },
    async install() {
      await installGate;
      return { application: 'applied', stage: 'enable' };
    },
  });
  const fakeSecret = 'syn_gap_' + 'Ab12Cd34Ef56';
  const spillSeen = [];
  // Simulate spill-policy registered with prepend before the gate is mounted.
  fx.on('tools/post-execute', async (_exec, result, next) => {
    const decision = await next();
    if (decision.kind === 'accept') spillSeen.push(JSON.stringify(decision.content ?? result.content));
    return decision;
  }, { prepend: true });

  const updatePromise = fx.manager.updateBundle(pkg, to, { spec });
  await inRemove;

  let downstreamPre = 0, downstreamPost = 0, downstreamStep = 0;
  const pre = await fx.waterfall('tools/pre-execute', { name: 'bash' }, () => {
    downstreamPre++;
    return Promise.resolve({ kind: 'allow' });
  });
  const post = await fx.waterfall('tools/post-execute', { name: 'bash' }, {
    isError: false, content: [{ type: 'text', text: fakeSecret }],
  }, () => {
    downstreamPost++;
    return Promise.resolve({ kind: 'accept' });
  });
  const step = await fx.waterfall('agent/pre-step', { messages: [{ content: [{ type: 'text', text: fakeSecret }] }] }, () => {
    downstreamStep++;
    return Promise.resolve({ kind: 'enter', messages: [] });
  });

  assert.equal(pre.kind, 'deny');
  assert.equal(post.kind, 'block');
  assert.equal(step.kind, 'reject');
  assert.equal(downstreamPre, 0);
  assert.equal(downstreamPost, 0);
  assert.equal(downstreamStep, 0);
  assert.equal(spillSeen.length, 0);
  assert.equal(JSON.stringify([pre, post, step]).includes(fakeSecret), false);

  releaseRemove();
  releaseInstall();
  const answer = await updatePromise;
  assert.equal(answer.result.application, 'applied');

  const afterPre = await fx.waterfall('tools/pre-execute', { name: 'bash' }, () => Promise.resolve({ kind: 'allow' }));
  const afterPost = await fx.waterfall('tools/post-execute', { name: 'bash' }, {
    isError: false, content: [{ type: 'text', text: 'clean' }],
  }, () => Promise.resolve({ kind: 'accept' }));
  const afterStep = await fx.waterfall('agent/pre-step', { messages: [] }, () => Promise.resolve({ kind: 'enter', messages: [] }));
  assert.equal(afterPre.kind, 'allow');
  assert.equal(afterPost.kind, 'accept');
  assert.equal(afterStep.kind, 'enter');
  assert.equal(spillSeen.length, 1);
});

test('gated package keeps hooks closed on restore-failed and releases them on plugin disposal', async () => {
  const fx = gatedFixture({
    listPlugins: current => current.version === to || current.installed === false
      ? [{ entryId: 'a', fiberPhase: 'failed' }]
      : [{ entryId: 'a', fiberPhase: 'active' }],
    async remove(current) {
      current.installed = false;
      return { application: 'applied', stage: 'remove' };
    },
    async install(url) {
      if (url === spec) return { application: 'failed', stage: 'install' };
      return { application: 'failed', stage: 'install' };
    },
  });
  const answer = await fx.manager.updateBundle(pkg, to, { spec });
  assert.equal(answer.restore.application, 'failed');
  assert.equal((await fx.waterfall('tools/post-execute', { name: 'bash' }, {
    isError: false, content: [{ type: 'text', text: 'syn_leak' }],
  }, () => Promise.resolve({ kind: 'accept' }))).kind, 'block');
  assert.equal((await fx.waterfall('tools/pre-execute', { name: 'bash' }, () => Promise.resolve({ kind: 'allow' }))).kind, 'deny');
  assert.equal((await fx.waterfall('agent/pre-step', { messages: [] }, () => Promise.resolve({ kind: 'enter', messages: [] }))).kind, 'reject');

  fx.dispose();
  assert.equal((await fx.waterfall('tools/post-execute', { name: 'bash' }, {
    isError: false, content: [{ type: 'text', text: 'ok' }],
  }, () => Promise.resolve({ kind: 'accept' }))).kind, 'accept');
});

test('gated package releases gate on rollback activation or refused removal, and ignores non-gated packages', async () => {
  const rolled = gatedFixture({
    install: url => ({ application: url === spec ? 'failed' : 'applied', stage: 'install' }),
  });
  assert.equal((await rolled.manager.updateBundle(pkg, to, { spec })).restore.application, 'applied');
  assert.equal((await rolled.waterfall('tools/pre-execute', { name: 'bash' }, () => Promise.resolve({ kind: 'allow' }))).kind, 'allow');

  const refusedRemove = gatedFixture({
    remove: () => ({ application: 'failed', stage: 'remove', error: { code: 'bundle-in-use' } }),
  });
  assert.equal((await refusedRemove.manager.updateBundle(pkg, to, { spec })).step, 'remove');
  assert.equal((await refusedRemove.waterfall('tools/pre-execute', { name: 'bash' }, () => Promise.resolve({ kind: 'allow' }))).kind, 'allow');

  const ungated = gatedFixture({
    gatedPackages: [],
    install: () => ({ application: 'failed', stage: 'install' }),
  });
  let sawPre = 0;
  ungated.manager.removeBundle = async () => {
    const decision = await ungated.waterfall('tools/pre-execute', { name: 'bash' }, () => {
      sawPre++;
      return Promise.resolve({ kind: 'allow' });
    });
    assert.equal(decision.kind, 'allow');
    return { application: 'applied', stage: 'remove' };
  };
  await ungated.manager.updateBundle(pkg, to, { spec });
  assert.equal(sawPre, 1);
});

test('release-updater rejects malformed gatedPackages config', () => {
  assert.throws(() => apply({
    pluginManager: {},
    get: key => ({ profileContext: { dir: '/profile', name: 'test' } })[key],
    effect: () => {},
  }, { profiles: { test: [pkg] }, gatedPackages: [''] }), /gatedPackages/);
});
