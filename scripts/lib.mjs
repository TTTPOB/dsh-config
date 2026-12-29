import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join, basename, dirname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import assert from 'node:assert/strict';
import YAML from 'yaml';
import nunjucks from 'nunjucks';
import { release } from '../plugins/release-updater.mjs';
import { validatePresetRows, applyPresetRowOverrides } from './preset-rows.mjs';
import { planLocalPlugins, resolveLocalPlugins } from './local-plugins.mjs';

const templates = new nunjucks.Environment(new nunjucks.FileSystemLoader(fileURLToPath(new URL('../templates/', import.meta.url))), {
  autoescape: false,
  throwOnUndefined: true,
  tags: { variableStart: '[[', variableEnd: ']]', blockStart: '[%', blockEnd: '%]', commentStart: '[#', commentEnd: '#]' },
});
templates.addFilter('quote', value => JSON.stringify(value));

export const root = fileURLToPath(new URL('../', import.meta.url));
const jsTag = {
  tag: 'tag:yaml.org,2002:js',
  resolve: expression => ({ __jsExpr: expression }),
};

// Editing documents must round-trip expressions as their source text, not as marker objects.
const rawJsTag = {
  tag: jsTag.tag,
  resolve: expression => expression,
};

// Expressions are data, never executable code in this repository.
export function parseYaml(text) {
  const document = YAML.parseDocument(text, { customTags: [jsTag] });
  if (document.errors.length || document.warnings.length) {
    throw new Error('Invalid YAML or unsupported YAML tag');
  }
  return document.toJS();
}

// A machine can delegate both search and fetch to MCP instead of the Web service.
export function webDisabled(machine) {
  return validatePatch(machine.homePrivate).some(({ entry }) => entry.id === 'web' && entry.disabled === true);
}

// External services stay out of disposable smokes; every other private row loads as written.
export function withoutExternalPrivateRows(text) {
  const document = YAML.parseDocument(text, { customTags: [{ tag: jsTag.tag, resolve: expression => expression }] });
  assert.ok(!document.errors.length && YAML.isSeq(document.contents), 'Invalid private patch YAML');
  const external = entry => /^(@deepseek-ai\/dsh-mcp-client|@firecrawl\/)/.test(String(entry.get('name') ?? ''))
    || entry.get('id') === 'firecrawl';
  document.contents.items = document.contents.items.filter(row => {
    const insert = row.get('insert');
    if (!YAML.isSeq(insert)) return !external(row);
    insert.items = insert.items.filter(entry => !external(entry));
    return insert.items.length > 0;
  });
  return document.contents.items.length ? document.toString() : '- insert: []\n';
}

export function readYaml(path) {
  return parseYaml(readFileSync(path, 'utf8'));
}

const QUOTA_WINDOWS = ['5h', '7d'];

function quotaAccountLists(quota = {}) {
  assert.ok(quota && typeof quota === 'object' && !Array.isArray(quota), 'quota must be an object');
  const { enabled, accounts = [], accountsByProvider = {} } = quota;
  if (enabled !== undefined) assert.equal(typeof enabled, 'boolean', 'quota.enabled must be a boolean');
  assert.ok(Array.isArray(accounts), 'quota.accounts must be an array');
  assert.ok(accountsByProvider && typeof accountsByProvider === 'object' && !Array.isArray(accountsByProvider),
    'quota.accountsByProvider must map provider IDs to account lists');
  if (enabled === false && (accounts.length || Object.keys(accountsByProvider).length)) {
    throw new Error('quota.enabled: false cannot be combined with quota accounts');
  }
  for (const [providerId, list] of Object.entries(accountsByProvider)) {
    assert.ok(Array.isArray(list) && list.length > 0, `quota.accountsByProvider.${providerId} must be a nonempty array`);
  }
  return { enabled, accounts, accountsByProvider };
}

function quotaMetrics(accounts, path) {
  const ids = new Set();
  return accounts.flatMap(account => {
    const { id, label, windows = QUOTA_WINDOWS } = account ?? {};
    assert.ok(typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id),
      `${path}[].id must be a string matching ^[A-Za-z0-9][A-Za-z0-9_-]*$`);
    assert.ok(typeof label === 'string' && label.trim(), `${path}[].label must be a nonempty string`);
    assert.ok(!ids.has(id), `Duplicate quota account id in ${path}`);
    ids.add(id);
    assert.ok(Array.isArray(windows) && windows.length > 0 && new Set(windows).size === windows.length
      && windows.every(window => QUOTA_WINDOWS.includes(window)),
      `${path}[].windows must be a nonempty list of distinct values from ${QUOTA_WINDOWS.join(', ')}`);
    return QUOTA_WINDOWS.filter(window => windows.includes(window)).map(window => {
      const path = `$.accounts["${id}"].windows["${window}"]`;
      return {
        key: `acct-${id}-${window}`,
        label: `${label} ${window}`,
        calculation: 'direct',
        valuePath: `${path}.remaining_percent`,
        totalPath: '$.percent_base',
        resetsAtPath: `${path}.resets_at`,
      };
    });
  });
}

function providerQuotas(quota, defaults, providers) {
  const { enabled, accounts, accountsByProvider } = quotaAccountLists(quota);
  const overriddenIds = Object.keys(accountsByProvider);
  if (enabled === false || (!accounts.length && !overriddenIds.length)) return;
  // dsh-credits shows only the binding of the current model's provider, so each listed provider gets its own binding.
  const selected = quota.provider ?? defaults.provider;
  const providerIds = Array.isArray(selected) ? selected : [selected];
  assert.ok(providerIds.length > 0 && new Set(providerIds).size === providerIds.length,
    'quota.provider must be a provider ID or a nonempty list of distinct provider IDs');
  for (const providerId of overriddenIds) {
    assert.ok(providerIds.includes(providerId), `quota.accountsByProvider.${providerId} must be selected in quota.provider`);
  }
  return providerIds.map(providerId => {
    assert.ok(typeof providerId === 'string' && Object.hasOwn(providers, providerId), 'quota.provider must name a configured provider');
    const override = Object.hasOwn(accountsByProvider, providerId);
    const selectedAccounts = override ? accountsByProvider[providerId] : accounts;
    assert.ok(selectedAccounts.length, `quota.provider ${providerId} requires accounts`);
    const metrics = quotaMetrics(selectedAccounts, override ? `quota.accountsByProvider.${providerId}` : 'quota.accounts');
    const { apiKeyEnv: authRef, baseURL } = providers[providerId];
    assert.ok(typeof authRef === 'string' && authRef.trim(), 'quota.provider requires apiKeyEnv');
    const input = quota.url === undefined ? baseURL : quota.url;
    const endpoint = typeof input === 'string' && URL.parse(input);
    assert.ok(endpoint && ['http:', 'https:'].includes(endpoint.protocol) && !endpoint.username && !endpoint.password,
      quota.url === undefined ? 'quota requires provider.baseURL or an explicit quota.url (HTTP(S), without inline credentials)'
        : 'quota.url must be an HTTP(S) URL without inline credentials');
    const url = quota.url === undefined ? `${endpoint.origin}/_dsh/quota` : endpoint.href;
    return { providerId, enabled: true, sourceType: 'custom', source: {
      id: 'sub2api', kind: 'metric',
      request: { method: 'GET', url, credentialMode: 'reference', dshProvider: '', authRef, authStyle: 'bearer' },
      response: { metrics },
    } };
  });
}

export function dependencyFeatures(machine) {
  return { ...machine.features, imChannels: machine.imChannels !== undefined };
}

function imWritableRoots({ writableRoot, writableRoots } = {}) {
  assert.ok(writableRoot === undefined || writableRoots === undefined,
    'Use either imChannels.writableRoots or imChannels.writableRoot');
  const paths = writableRoot === undefined ? writableRoots : [writableRoot];
  if (paths === undefined) return [];
  assert.ok(Array.isArray(paths), 'imChannels.writableRoots must be a list');
  return [...new Set(paths.map(path => {
    assert.ok(typeof path === 'string' && isAbsolute(path) && !path.includes('\0') && resolve(path) !== '/',
      'imChannels.writableRoots requires absolute directories other than the filesystem root');
    return resolve(path);
  }))];
}

export function validateMachine(machine) {
  if (machine.imChannels !== undefined) {
    imWritableRoots(machine.imChannels);
    for (const key of ['cwd', 'storageDir', 'telegramIdsFile']) {
      const path = machine.imChannels?.[key];
      assert.ok(typeof path === 'string' && isAbsolute(path), `imChannels.${key} must be an absolute path`);
    }
  }
  assert.equal(machine.schemaVersion, 1, 'Unsupported machine schema');
  if (machine.agentsMd !== undefined && typeof machine.agentsMd !== 'string') throw new Error('agentsMd must be a Markdown string');
  if (machine.firecrawl !== undefined) {
    assert.ok(machine.firecrawl && typeof machine.firecrawl === 'object' && !Array.isArray(machine.firecrawl), 'firecrawl must be an object');
    const { baseURL } = machine.firecrawl;
    if (baseURL !== undefined) {
      const isString = typeof baseURL === 'string' && baseURL.trim().length > 0;
      const isJsExpr = baseURL && typeof baseURL === 'object' && !Array.isArray(baseURL)
        && Object.keys(baseURL).length === 1 && typeof baseURL.__jsExpr === 'string' && baseURL.__jsExpr.trim().length > 0;
      assert.ok(isString || isJsExpr, 'firecrawl.baseURL must be a nonempty string or !!js expression');
    }
  }
  if (machine.sessionIndex !== undefined) {
    assert.ok(['wal', 'delete', 'truncate', 'persist'].includes(machine.sessionIndex?.journalMode), 'Invalid sessionIndex.journalMode');
    assert.ok(['full', 'normal'].includes(machine.sessionIndex.synchronous), 'Invalid sessionIndex.synchronous');
  }
  if (machine.webFetchProvider !== undefined) {
    assert.ok(['firecrawl', 'exa'].includes(machine.webFetchProvider), 'webFetchProvider must be firecrawl or exa');
  }
  for (const key of ['promptOverlay']) {
    assert.equal(typeof machine.features?.[key], 'boolean', `Missing feature: ${key}`);
  }
  if (machine.features.activeContext !== undefined) assert.equal(typeof machine.features.activeContext, 'boolean', 'Invalid feature: activeContext');
  if (machine.acp?.pressureDefault !== undefined) {
    assert.equal(machine.features.activeContext, true, 'pressureDefault requires activeContext');
    const { nudgeAtRatio, resetBelowRatio } = machine.acp.pressureDefault;
    assert.ok(Number.isFinite(nudgeAtRatio) && Number.isFinite(resetBelowRatio)
      && 0 <= resetBelowRatio && resetBelowRatio < nudgeAtRatio && nudgeAtRatio < 1,
    'pressureDefault requires 0 <= resetBelowRatio < nudgeAtRatio < 1');
  }
  if (machine.acp?.pressureRoutes !== undefined) {
    assert.equal(machine.features.activeContext, true, 'pressureRoutes requires activeContext');
    assert.ok(Array.isArray(machine.acp.pressureRoutes), 'pressureRoutes must be an array');
    const routes = new Set();
    for (const route of machine.acp.pressureRoutes) {
      assert.ok(typeof route.provider === 'string' && route.provider.trim() && typeof route.model === 'string' && route.model.trim(), 'pressureRoutes requires provider/model');
      assert.ok(Number.isSafeInteger(route.nudgeAtTokens) && route.nudgeAtTokens > 0
        && Number.isSafeInteger(route.resetBelowTokens) && route.resetBelowTokens >= 0
        && route.resetBelowTokens < route.nudgeAtTokens, 'pressureRoutes requires 0 <= resetBelowTokens < nudgeAtTokens');
      const key = JSON.stringify([route.provider, route.model]);
      assert.ok(!routes.has(key), 'Duplicate pressure route');
      routes.add(key);
    }
  }
  if (machine.features.promptOverlay) {
    for (const field of ['modulePath', 'promptFile', 'identityFile']) {
      assert.ok(typeof machine.promptSections?.[field] === 'string' && isAbsolute(machine.promptSections[field]), `Missing absolute prompt path: ${field}`);
    }
  }
  assert.ok(machine.overrides && typeof machine.overrides === 'object', 'Missing overrides');
  validatePresetRows(machine.overrides.presetRows);
  planLocalPlugins(machine.localPlugins);
  if (machine.rowOps !== undefined) {
    assert.ok(machine.rowOps && typeof machine.rowOps === 'object' && !Array.isArray(machine.rowOps), 'rowOps must be an object');
    for (const [layer, ops] of Object.entries(machine.rowOps)) {
      assert.ok(['home', 'web'].includes(layer), `Invalid rowOps layer: ${layer}`);
      assert.ok(ops && typeof ops === 'object' && !Array.isArray(ops), `rowOps.${layer} must be an object`);
      for (const [key, ids] of Object.entries(ops)) {
        assert.ok(['retire'].includes(key), `Invalid rowOps op: ${key}`);
        assert.ok(Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.length), `rowOps.${layer}.${key} must be row ids`);
      }
    }
  }
  assert.ok(Array.isArray(machine.subagentModels) && machine.subagentModels.length
    && machine.subagentModels.every(route => typeof route.provider === 'string' && route.provider.length && typeof route.model === 'string' && route.model.length),
  'subagentModels requires provider/model routes');
  const childDefault = machine.subagentDefault;
  assert.ok(childDefault && typeof childDefault.provider === 'string' && childDefault.provider.length
    && typeof childDefault.model === 'string' && childDefault.model.length
    && (childDefault.reasoningEffort === undefined || (typeof childDefault.reasoningEffort === 'string' && childDefault.reasoningEffort.length)),
  'subagentDefault requires a provider/model route with an optional reasoningEffort');
  if (machine.providers !== undefined) {
    assert.ok(machine.providers && typeof machine.providers === 'object' && !Array.isArray(machine.providers), 'providers must be an object');
    for (const [key, value] of Object.entries(machine.providers)) {
      assert.ok(['add', 'set', 'remove'].includes(key), `Invalid providers op: ${key}`);
      assert.ok(key === 'remove' ? Array.isArray(value) : value && typeof value === 'object', `Invalid providers.${key}`);
    }
  }
  for (const key of ['homePrivate', 'webPrivate']) {
    assert.equal(typeof machine[key], 'string', `Missing literal YAML: ${key}`);
    assert.ok(Array.isArray(parseYaml(machine[key])), `Expected patch array: ${key}`);
  }
  return machine;
}

export function flattenPatch(text) {
  const rows = parseYaml(text);
  assert.ok(Array.isArray(rows), 'Expected a patch array');
  return rows.flatMap(row => {
    assert.ok(row && typeof row === 'object', 'Invalid patch row');
    if ('insert' in row) {
      assert.ok(Array.isArray(row.insert), 'Invalid insert list');
      return row.insert.map(entry => ({ operation: 'insert', entry }));
    }
    return [{ operation: 'patch', entry: row }];
  });
}

export function validatePatch(text) {
  const rows = flattenPatch(text);
  const ids = new Set();
  for (const { entry } of rows) {
    assert.equal(typeof entry.id, 'string', 'Every row needs an id');
    assert.ok(!ids.has(entry.id), `Duplicate top-level id: ${entry.id}`);
    ids.add(entry.id);
    for (const [key, value] of Object.entries(entry)) {
      if (key === 'config' || key === 'disabled') continue;
      assert.ok(!JSON.stringify(value).includes('__jsExpr'), `Expression in metadata: ${key}`);
    }
  }
  return rows;
}

// A patch row's identity list: insert rows carry one id per entry.
function rowIdentity(row) {
  if (Array.isArray(row?.insert)) return row.insert.map(entry => entry?.id).filter(id => typeof id === 'string');
  return typeof row?.id === 'string' ? [row.id] : [];
}

/** Shared provider catalog plus this machine's deltas; whole-object replacement only. */
export function resolveProviders(sharedProviders, deltas = {}) {
  const providers = structuredClone(sharedProviders ?? {});
  for (const name of deltas.remove ?? []) {
    assert.ok(providers[name] !== undefined, 'providers.remove names an unknown provider: ' + name);
    delete providers[name];
  }
  for (const [name, value] of Object.entries(deltas.set ?? {})) {
    assert.ok(providers[name] !== undefined, 'providers.set names an unknown provider: ' + name);
    // Top-level keys only: a nested value such as models replaces the shared value whole.
    providers[name] = { ...providers[name], ...structuredClone(value) };
  }
  for (const [name, value] of Object.entries(deltas.add ?? {})) {
    assert.ok(providers[name] === undefined, 'providers.add duplicates a shared provider: ' + name);
    providers[name] = structuredClone(value);
  }
  return providers;
}

/** Indent a serialized YAML block so it nests under a template node. */
export function indentYaml(value, spaces) {
  const pad = ' '.repeat(spaces);
  return YAML.stringify(value).trimEnd().split('\n').map(line => line ? pad + line : line).join('\n');
}

export function bundledPackages(catalog) {
  return (catalog?.packages ?? [])
    .filter(item => item.bundle && !item.patchOnly)
    .map(item => item.package);
}

function matchingBundledPackage(name, packages) {
  if (typeof name !== 'string' || !packages?.length) return undefined;
  return packages.find(pkg => name === pkg || name.startsWith(pkg + '/'));
}

/** Remove top-level rows or individual insert entries whose id is listed, preserving expression tags. */
export function dropRows(text, ids) {
  if (!ids?.length) return text;
  const document = YAML.parseDocument(text, { customTags: [rawJsTag] });
  assert.ok(!document.errors.length && YAML.isSeq(document.contents), 'Invalid patch YAML');
  const drop = new Set(ids);
  document.contents.items = document.contents.items.filter(row => {
    if (!YAML.isMap(row)) return true;
    const id = row.get('id');
    if (id !== undefined && drop.has(id)) return false;
    const insert = row.get('insert');
    if (YAML.isSeq(insert)) {
      const before = insert.items.length;
      insert.items = insert.items.filter(entry => {
        const entryId = YAML.isMap(entry) ? entry.get('id') : undefined;
        return entryId === undefined || !drop.has(entryId);
      });
      return before === 0 || insert.items.length > 0;
    }
    return true;
  });
  return document.toString();
}

/**
 * Append live rows the template does not produce, so hand-edited or UI-owned rows survive
 * an apply. Row ids listed in retire are removed instead. Insert entries whose module name
 * belongs to a non-patchOnly bundle package are dropped without touching id overrides.
 */
export function preserveLiveRows(renderedText, liveText, retire = [], bundled = []) {
  const rendered = parseYaml(renderedText);
  assert.ok(Array.isArray(rendered), 'Expected rendered patch list');
  const renderedIds = new Set(rendered.flatMap(rowIdentity));
  for (const id of retire) assert.ok(!renderedIds.has(id), 'retire names a rendered row: ' + id);
  if (liveText === undefined || liveText.trim() === '') return { text: renderedText, preserved: [], retired: [] };
  const live = YAML.parseDocument(liveText, { customTags: [rawJsTag] });
  if (live.errors.length) throw new Error('Invalid live patch YAML');
  if (!YAML.isSeq(live.contents)) return { text: renderedText, preserved: [], retired: [] };
  const retired = [];
  const preserved = [];
  const kept = [];
  for (const row of live.contents.items) {
    if (!YAML.isMap(row)) { kept.push(row); continue; }
    const id = row.get('id');
    if (id !== undefined && !row.has('insert')) {
      if (retire.includes(id)) { retired.push(id); continue; }
      if (renderedIds.has(id)) continue;
      preserved.push(id); kept.push(row); continue;
    }
    if (YAML.isSeq(row.get('insert'))) {
      if (id !== undefined && retire.includes(id)) { retired.push(id); continue; }
      const entries = row.get('insert');
      entries.items = entries.items.filter(entry => {
        const entryId = YAML.isMap(entry) ? entry.get('id') : undefined;
        const entryName = YAML.isMap(entry) ? entry.get('name') : undefined;
        if (entryId !== undefined && retire.includes(entryId)) { retired.push(entryId); return false; }
        if (entryId !== undefined && renderedIds.has(entryId)) return false;
        if (matchingBundledPackage(entryName, bundled)) { retired.push(entryId ?? entryName); return false; }
        if (entryId !== undefined) preserved.push(entryId);
        return true;
      });
      if (entries.items.length) kept.push(row);
      continue;
    }
    kept.push(row);
  }
  live.contents.items = kept;
  const text = kept.length ? renderedText.replace(/\s+$/, '') + '\n' + live.toString() : renderedText;
  return { text, preserved, retired };
}

// Retire stale home patch inserts without disabling the base and web bundle rows.
export function homeRetiredRows(machine, shared = readYaml(join(root, 'shared/defaults.yaml'))) {
  return [...new Set([...(shared.rowOps?.home?.retire ?? []), ...(machine.rowOps?.home?.retire ?? []),
    'im-assistant-model', ...(imWritableRoots(machine.imChannels).length ? [] : ['im-writable-root']),
    ...(machine.imChannels ? [] : ['preset-assistant', 'preset-assistant-async'])])];
}

// Retire stale web patch inserts while keeping unrelated private and UI-owned rows.
export function webRetiredRows(machine, shared = readYaml(join(root, 'shared/defaults.yaml'))) {
  return [...new Set([...(shared.rowOps?.web?.retire ?? []), ...(machine.rowOps?.web?.retire ?? []),
    ...(machine.imChannels ? [] : ['im-session-commands', 'im-connector-policy', 'im-chat-router', 'im-telegram-store', 'im-connector-telegram', 'im-connector-weixin'])])];
}

const agentsMdTemplate = 'AGENTS.md.njk';

export function renderAgentsMd(machine) {
  const extra = machine.agentsMd;
  const fragment = extra ? '\n' + extra + (extra.endsWith('\n') ? '' : '\n') : '';
  return templates.render(agentsMdTemplate, { fragment, safetyTransparency: machine.features?.safetyTransparency === true });
}

export function planAgentsMd(home, contents) {
  return { path: join(home, 'AGENTS.md'), source: join(root, 'templates', agentsMdTemplate), kind: 'configuration', contents };
}

export function assertBundleMigration(machine, catalog) {
  const packages = bundledPackages(catalog);
  if (!packages.length) return;
  for (const layer of ['homePrivate', 'webPrivate']) {
    for (const { operation, entry } of flattenPatch(machine[layer])) {
      if (operation !== 'insert') continue;
      const pkg = matchingBundledPackage(entry.name, packages);
      if (pkg) {
        throw new Error(`Legacy bundle insert "${entry.id}" (${entry.name}) in ${layer} conflicts with the ${pkg} bundle; replace it with an override by row id (see docs/install.md).`);
      }
    }
  }
}

export function renderMachine(machinePath, label, catalog = readDependencyCatalog(), { stage = true, generatedDir, deploymentHome } = {}) {
  assert.match(label, /^[a-zA-Z0-9_-]+$/, 'Invalid output label');
  const machine = validateMachine(readYaml(machinePath));
  assertBundleMigration(machine, catalog);
  const targets = resolveDependencyTargets(join(dirname(machinePath), 'snapshot'), machine.installation, catalog, dependencyFeatures(machine), machine.quota);
  machine.installation = { globalWorkspace: targets.globalWorkspace, webPackage: targets.profiles.web };
  const output = join(generatedDir ?? join(root, 'generated'), label);
  const shared = readYaml(join(root, 'shared/defaults.yaml'));
  for (const [key, value] of Object.entries(machine.installation)) {
    assert.ok(value && typeof value === 'object' && !Array.isArray(value), `Missing installation object: ${key}`);
  }
  const providers = resolveProviders(readYaml(join(root, 'shared/providers.yaml')).providers, machine.providers);
  const quotas = providerQuotas(machine.quota, shared.defaults.quota, providers);
  const firecrawlBaseUrl = machine.firecrawl?.baseURL;
  const firecrawlBaseUrlYaml = firecrawlBaseUrl === undefined
    ? undefined
    : typeof firecrawlBaseUrl === 'string'
      ? JSON.stringify(firecrawlBaseUrl)
      : `!!js ${JSON.stringify(firecrawlBaseUrl.__jsExpr)}`;
  const templateData = { shared, machine, webDisabled: webDisabled(machine), providersYaml: indentYaml(providers, 6),
    quotaDisabled: machine.quota?.enabled === false, providerQuotasYaml: quotas && indentYaml(quotas, 6),
    firecrawlBaseUrlYaml, webFetchProvider: machine.webFetchProvider ?? 'firecrawl' };
  const homeRetire = homeRetiredRows(machine, shared);
  const rendered = {
    home: dropRows(applyPresetRowOverrides(templates.render('home.patch.yml.njk', templateData), machine.overrides.presetRows), homeRetire),
    web: dropRows(templates.render('web.patch.yml.njk', templateData), webRetiredRows(machine, shared)),
    agentsMd: renderAgentsMd(machine),
    globalWorkspace: JSON.stringify(machine.installation.globalWorkspace, null, 2) + '\n',
    webPackage: JSON.stringify(machine.installation.webPackage, null, 2) + '\n',
  };
  const writableRoots = imWritableRoots(machine.imChannels);
  if (writableRoots.length) {
    shared.localPlugins.push({ id: 'im-writable-root', module: 'im-writable-root.mjs',
      config: { cwd: machine.imChannels.cwd, writableRoots } });
  }
  const profiles = hotUpdateProfiles(catalog);
  if (Object.keys(profiles).length) shared.localPlugins.push({
    id: 'release-updater', module: 'release-updater.mjs', config: { profiles },
  });
  const localPlugins = planLocalPlugins(resolveLocalPlugins(shared.localPlugins, machine, { home: deploymentHome }));
  if (localPlugins.length) {
    // Local modules live outside the profile directory, which HMR's recomposition does not compare; watch their
    // directories so source changes replace the loaded plugins without a Host restart.
    const rows = localPlugins.flatMap(file => file.row ? [file.row] : []);
    const roots = [...new Set(rows.map(row => dirname(row.name)))];
    rendered.home += '\n' + YAML.stringify([{ insert: rows }, { id: 'hmr', config: { root: roots } }]);
  }
  // Validate every patch before writing any staged output.
  validatePatch(rendered.home);
  validatePatch(rendered.web);
  if (stage) {
    mkdirSync(output, { recursive: true, mode: 0o700 });
    for (const [key, file] of Object.entries({ home: 'home.patch.yml', web: 'web.patch.yml', agentsMd: 'AGENTS.md', globalWorkspace: 'global-workspace.yaml', webPackage: 'web.package.json' })) {
      writeFileSync(join(output, file), rendered[key], { mode: 0o600 });
    }
  }
  if (stage) for (const file of localPlugins) {
    const path = join(output, file.stagePath);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, file.contents, { mode: 0o600 });
  }
  return { output, rendered, localPlugins };
}

const releaseUrl = /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\/[^/]+\/[^/]+\.tgz$/;
const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function hotUpdateProfiles(catalog) {
  const profiles = Object.create(null);
  for (const item of catalog.packages) {
    if (!item.hotUpdate) continue;
    const list = item.hotUpdateProfiles ?? item.profiles;
    assert.ok(Array.isArray(list) && list.length, 'Hot Release bundles require explicit profiles');
    for (const profile of new Set(list)) (profiles[profile] ??= []).push(item.package);
  }
  return profiles;
}

export function readDependencyCatalog() {
  const catalog = readYaml(join(root, 'shared/dependencies.yaml'));
  assert.equal(catalog.schemaVersion, 2, 'Dependency catalog requires schemaVersion: 2');
  if (catalog.runtimeVersion !== undefined) assert.match(catalog.runtimeVersion, exactVersion, 'Runtime version must be exact');
  assert.ok((catalog.retiredGlobalOverrides ?? []).every(name => typeof name === 'string' && name.length), 'Invalid retired overrides');
  assert.ok((catalog.retiredProfileDependencies ?? []).every(name => typeof name === 'string' && name.length), 'Invalid retired dependencies');
  for (const enabled of Object.values(catalog.allowBuilds ?? {})) assert.equal(typeof enabled, 'boolean', 'Invalid build policy');
  const keys = new Set();
  for (const item of catalog.packages) {
    assert.ok(['global-override', 'profile'].includes(item.scope), 'Invalid dependency scope');
    assert.ok(['release', 'registry'].includes(item.policy), 'Invalid dependency policy');
    assert.match(item.version, exactVersion, 'Dependency version must be exact');
    assert.equal(typeof item.package, 'string', 'Missing package name');
    if (item.entrypoints !== undefined) {
      assert.ok(Array.isArray(item.entrypoints) && item.entrypoints.length && item.entrypoints.every(path =>
        typeof path === 'string' && /^[\w-]+(?:\/[\w-]+)*$/.test(path)), 'Invalid package entrypoints');
    }
    if (item.feature !== undefined) {
      assert.equal(item.scope, 'profile', 'Feature dependencies must be profile packages');
      assert.equal(item.feature, 'imChannels', 'Unknown dependency feature');
    }
    if (item.hotUpdate !== undefined) {
      assert.equal(typeof item.hotUpdate, 'boolean', 'Invalid hotUpdate flag');
      // Validate the source policy before candidate previews substitute local tarballs in memory.
      if (item.hotUpdate) assert.ok(item.scope === 'profile' && item.policy === 'release' && !item.patchOnly,
        'Hot updates require a profile Release bundle');
      if (item.hotUpdate && item.url) assert.equal(release(item.url)?.version, item.version, `Invalid hot Release asset for ${item.package}`);
    }
    if (item.cliDependencyFor !== undefined) {
      assert.equal(item.scope, 'global-override', 'CLI dependencies require a global override');
      assert.match(item.cliDependencyFor, exactVersion, 'CLI dependency runtime version must be exact');
    }
    const key = item.scope + ':' + item.package;
    assert.ok(!keys.has(key), 'Duplicate managed dependency');
    keys.add(key);
    if (item.policy === 'release' && item.url !== undefined) assert.match(item.url, releaseUrl, 'Invalid Release URL');
    if (item.policy === 'release' && !item.url) assert.equal(typeof item.reason, 'string', 'Missing asset reason required');
    for (const flag of ['required', 'resetSelectors', 'bundle']) if (item[flag] !== undefined) assert.equal(typeof item[flag], 'boolean', `Invalid dependency flag: ${flag}`);
    if (item.profiles !== undefined) assert.ok(Array.isArray(item.profiles) && item.profiles.every(p => typeof p === 'string' && /^[a-zA-Z0-9_-]+$/.test(p)), 'Invalid profiles');
    if (item.hotUpdateProfiles !== undefined) assert.ok(Array.isArray(item.hotUpdateProfiles) && item.hotUpdateProfiles.every(p => typeof p === 'string' && /^[a-zA-Z0-9_-]+$/.test(p)), 'Invalid hotUpdateProfiles');
  }
  hotUpdateProfiles(catalog);
  for (const [identity, runtimes] of Object.entries(catalog.verifiedCompatibility ?? {})) {
    const separator = identity.lastIndexOf('@');
    const name = identity.slice(0, separator), version = identity.slice(separator + 1);
    assert.ok(separator > 0 && catalog.packages.some(item => item.package === name && item.version === version), 'Verified compatibility must name a managed exact package version');
    assert.match(version, exactVersion, 'Verified package version must be exact');
    assert.ok(Array.isArray(runtimes) && runtimes.length && runtimes.every(runtime => typeof runtime === 'string' && exactVersion.test(runtime)), 'Verified runtime versions must be exact');
  }
  return catalog;
}

const matchesDependencyKey = (scope, name, key) => key === name || (scope === 'global-override' && key.startsWith(name + '@'));

export function resolveDependencyTargets(snapshotDir, installation, catalog = readDependencyCatalog(), features = {}, quota, live) {
  const snapshot = (file, fallback) => existsSync(join(snapshotDir, file)) ? readYaml(join(snapshotDir, file)) : fallback;
  const globalWorkspace = structuredClone(installation?.globalWorkspace ?? snapshot('global-workspace.yaml', { packages: ['.'] }));
  const profiles = structuredClone({ web: installation?.webPackage ?? snapshot('web.package.json', { private: true }), ...installation?.profiles });
  const credits = 'dsh-credits';
  const { enabled: quotaEnabled, accounts, accountsByProvider } = quotaAccountLists(quota);
  const disableCredits = quotaEnabled === false;
  const enableCredits = !disableCredits && (accounts.length > 0 || Object.keys(accountsByProvider).length > 0);
  const packages = catalog.packages.filter(item => item.package !== credits || enableCredits);
  for (const item of packages) {
    if (item.feature && features[item.feature]) {
      profiles.web.dependencies ??= {};
      profiles.web.dependencies[item.package] ??= '';
    }
  }
  if (enableCredits && packages.some(item => item.package === credits)) {
    profiles.web.dependencies ??= {};
    profiles.web.dependencies[credits] ??= '';
  }
  if (features.activeContext) {
    for (const [name, manifest] of Object.entries(profiles)) {
      if (name !== 'web' && !manifest.dependencies?.['dsh-active-context']) continue;
      manifest.dependencies ??= {};
      // The catalog resolves the placeholder; unpublished assets stay blockers.
      manifest.dependencies['dsh-active-context'] ??= '';
    }
  }
  const entries = [];
  const declarationDrift = [];
  const merge = (container, field, scope, profile) => {
    const location = profile ? { scope, profile } : { scope };
    const relevantPackages = packages.filter(item => item.scope === scope && (!profile || !item.profiles || item.profiles.includes(profile)));
    const scopeInput = input => scope === 'global-override' ? input?.globalWorkspace
      : profile === 'web' ? input?.webPackage : input?.profiles?.[profile];
    const installed = scopeInput(installation)?.[field];
    const retiredOverrides = scope === 'global-override' ? catalog.retiredGlobalOverrides ?? [] : catalog.retiredProfileDependencies ?? [];
    if (live?.declaredInstallation != null) {
      const declared = scopeInput(live.declaredInstallation)?.[field] ?? {};
      const actual = installed ?? {};
      for (const name of new Set([...Object.keys(declared), ...Object.keys(actual)])) {
        const installedHere = Object.hasOwn(actual, name);
        if (relevantPackages.some(item => matchesDependencyKey(scope, item.package, name)) ||
          (installedHere && retiredOverrides.some(item => matchesDependencyKey(scope, item, name)))) continue;
        const status = !installedHere ? 'stale-declaration'
          : !Object.hasOwn(declared, name) ? 'undeclared-installation'
          : !isDeepStrictEqual(declared[name], actual[name]) ? 'declaration-value-mismatch' : undefined;
        if (status) declarationDrift.push({ ...location, name, status });
      }
    }
    container[field] ??= {};
    for (const name of retiredOverrides) {
      for (const key of Object.keys(container[field]).filter(key => matchesDependencyKey(scope, name, key))) {
        delete container[field][key];
        entries.push({ ...location, name: key, status: profile ? 'retired-dependency' : 'retired-override', changed: true, target: '(removed)' });
      }
    }
    for (const item of relevantPackages) {
      if (scope === 'profile' && !item.required && !(item.package in container[field])) continue;
      const matchingKeys = scope === 'global-override'
        ? Object.keys(container[field]).filter(key => matchesDependencyKey(scope, item.package, key))
        : [item.package];
      const reset = scope === 'global-override' && item.resetSelectors;
      const keys = !reset && matchingKeys.length ? matchingKeys : [item.package];
      const currentSources = (matchingKeys.length ? matchingKeys : keys).map(selector => ({ selector, source: container[field][selector] }));
      if (reset) for (const key of matchingKeys) delete container[field][key];
      const current = currentSources.map(row => row.source);
      const candidate = item.policy === 'local-candidate';
      const target = candidate ? item.source : item.policy === 'registry' ? item.version : item.url;
      const status = candidate ? 'local-candidate' : item.policy === 'release'
        ? (target ? 'verified-release' : 'blocked-missing-release')
        : item.package.startsWith('@deepseek-ai/') ? 'official-registry' : 'registry-pin';
      for (const key of keys) {
        if (target) container[field][key] = target;
        else delete container[field][key];
      }
      entries.push({ scope, ...(profile ? { profile } : {}), name: item.package, version: item.version,
        status,
        ...(item.entrypoints ? { entrypoints: item.entrypoints } : {}),
        ...(target ? { target } : { reason: item.reason }),
        currentSources: currentSources.map(({ selector, source }) => ({ selector,
          source: source === undefined ? null : /^(file:|link:|workspace:|\/)/.test(source) ? '(local source)' : source })),
        changed: current.some(source => source !== target) || Boolean(reset && matchingKeys.some(key => key !== item.package)) });
    }
    const managed = new Set(entries.filter(row => row.scope === scope && row.profile === profile).map(row => row.name));
    for (const [name, source] of Object.entries(container[field])) {
      if ([...managed].some(item => matchesDependencyKey(scope, item, name))) continue;
      const status = exactVersion.test(source) ? 'unmanaged-registry-pin' : releaseUrl.test(source) ? 'unmanaged-release' : 'unmanaged-local-or-range';
      // Unmanaged values remain private and are never proposed as managed targets.
      entries.push({ ...location, name, status });
    }
    // An absent live dependency map needs no manifest rewrite when there are no targets.
    if (live && installed == null && !Object.keys(container[field]).length) {
      if (installed === undefined) delete container[field];
      else container[field] = installed;
    }
  };
  merge(globalWorkspace, 'overrides', 'global-override');
  for (const item of packages) {
    if (!item.cliDependencyFor || item.cliDependencyFor !== catalog.runtimeVersion || !globalWorkspace.overrides?.[item.package]) continue;
    // The extension supplies the missing edge. The existing override selects its source.
    const extensions = globalWorkspace.packageExtensions ??= {};
    const cli = extensions['@deepseek-ai/dsh@' + item.cliDependencyFor] ??= {};
    cli.dependencies ??= {};
    cli.dependencies[item.package] = item.cliDependencyFor;
  }
  if (catalog.allowBuilds) globalWorkspace.allowBuilds = { ...globalWorkspace.allowBuilds, ...catalog.allowBuilds };
  // pnpm 11 otherwise rejects trusted Release overrides of transitive dependencies.
  if (entries.some(row => row.scope === 'global-override' && ['verified-release', 'local-candidate'].includes(row.status))) globalWorkspace.blockExoticSubdeps = false;
  for (const [profile, manifest] of Object.entries(profiles)) {
    merge(manifest, 'dependencies', 'profile', profile);
    const patchOnly = new Set(packages.filter(item => item.scope === 'profile' && item.patchOnly
      && (!item.profiles || item.profiles.includes(profile))).map(item => item.package));
    const additions = packages.filter(item => item.bundle && item.scope === 'profile'
      && (!item.profiles || item.profiles.includes(profile)) && manifest.dependencies?.[item.package]);
    if (additions.length && !manifest.dsh?.profile?.bundles?.length) {
      if (profile !== 'web') throw new Error('Missing base bundles for profile: ' + profile);
      // An explicit bundle list replaces the CLI's shipped Web template.
      manifest.dsh ??= {};
      manifest.dsh.profile ??= {};
      manifest.dsh.profile.bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'];
    }
    const bundles = manifest.dsh?.profile?.bundles;
    if (bundles) {
      const retired = new Set(catalog.retiredProfileDependencies ?? []);
      const selected = bundles.filter(name => !patchOnly.has(name) && !retired.has(name) && !(disableCredits && name === credits));
      for (const item of additions) {
        if (!selected.includes(item.package)) selected.push(item.package);
      }
      manifest.dsh.profile.bundles = selected;
    }
  }
  return { globalWorkspace, profiles, entries, ...(live ? { declarationDrift } : {}) };
}

// A profile-owned fork may also have a global override even when the CLI never depends on it.
export function resolvesFromProfile(target, entries, profile) {
  return target.scope === 'profile' || entries.some(row => row.scope === 'profile' && row.profile === profile && row.name === target.name);
}

export function parseCommandArguments(args) {
  args = [...args];
  const command = args.shift();
  const usage = 'Usage: dsh-config <render|check|doctor|test|update|rollback> --machine <name> [--apply|--offline] [--hot] [--json] [--verbose] [--tarball package=/absolute/file.tgz] [--backup /absolute/backup-dir]';
  const fail = reason => { throw new Error(`${reason}\n${usage}`); };
  if (!command) fail('Missing command');
  if (!['render', 'check', 'doctor', 'test', 'update', 'rollback'].includes(command)) fail(`Unknown command: ${command}`);
  const selector = args.shift();
  const machineArgument = selector === '--machine' ? args.shift() : selector;
  if (selector === '--machine') {
    if (!machineArgument || machineArgument.startsWith('-')) fail('Missing machine name after --machine');
    if (!/^[a-zA-Z0-9_-]+$/.test(machineArgument)) fail(`Invalid machine name: ${machineArgument}`);
  } else if (!machineArgument || machineArgument.startsWith('-')) {
    fail('Missing machine name or path');
  }
  const options = {};
  while (args.length) {
    const flag = args.shift();
    if (flag === '--apply' && command === 'update') options.apply = true;
    else if (flag === '--offline' && command === 'update') options.offline = true;
    else if (flag === '--hot' && command === 'update') options.hot = true;
    else if (flag === '--json' && ['doctor', 'update'].includes(command)) options.json = true;
    else if (flag === '--verbose' && ['doctor', 'update'].includes(command)) options.verbose = true;
    else if (flag === '--tarball' && command === 'test') {
      const value = args.shift();
      if (!value || value.startsWith('-')) fail('Missing value for --tarball');
      (options.tarballs ??= []).push(value);
    } else if (flag === '--backup' && command === 'rollback') {
      const value = args.shift();
      if (!value || value.startsWith('-')) fail('Missing value for --backup');
      options.backup = value;
    } else if (flag.startsWith('-')) {
      fail(`Unsupported option ${flag} for ${command}`);
    } else {
      fail(`Unexpected argument ${flag} for ${command}`);
    }
  }
  if (options.apply && options.offline) fail('--offline cannot be combined with --apply');
  if (options.hot && options.offline) fail('--hot requires a live machine');
  if (command === 'rollback' && !isAbsolute(options.backup ?? '')) fail('rollback requires an absolute --backup path');
  if (machineArgument.includes('..') && !isAbsolute(machineArgument)) fail('Relative machine path cannot contain ".."');
  return { command, machineArgument, ...options };
}

export function resolveMachineArgument(arg) {
  const label = arg;
  if (/^[a-zA-Z0-9_-]+$/.test(label)) {
    return { path: join(root, 'private/machines', label, 'machine.yaml'), label };
  }
  return { path: resolve(arg), label: basename(arg).replace(/\.yaml$/, '').replace(/[^a-zA-Z0-9_-]/g, '-') };
}
