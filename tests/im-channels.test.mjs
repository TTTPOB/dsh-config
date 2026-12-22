import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { homeRetiredRows, preserveLiveRows, readYaml, renderMachine, root, validatePatch, webRetiredRows } from '../scripts/lib.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'im-channels-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const machine = readYaml(join(root, 'examples/workstation-machine.yaml'));
  const channels = { cwd: join(dir, 'chat: workspace'), storageDir: join(dir, 'wx # data'),
    telegramIdsFile: join(dir, 'bot "ids" # 1.json') };
  const path = join(dir, 'machine.yaml');
  function render(imChannels) {
    writeFileSync(path, JSON.stringify({ ...machine, imChannels }));
    const { rendered } = renderMachine(path, 'nas', undefined, { stage: false });
    const entries = text => validatePatch(text).map(row => row.entry);
    return { home: entries(rendered.home), web: entries(rendered.web), homeText: rendered.home, webText: rendered.web };
  }
  return { channels, render };
}

test('disabling IM retires all its routing and connector rows from a live profile', t => {
  const { channels, render } = fixture(t);
  const enabled = render(channels);
  const disabled = render();
  const merged = preserveLiveRows(disabled.webText, enabled.webText, webRetiredRows({}));
  assert.deepEqual(validatePatch(merged.text).map(r => r.entry), disabled.web);
});

test('a private IM root stages one local module and is retired when omitted', t => {
  const { channels, render } = fixture(t);
  const writableRoot = join(channels.cwd, '..', 'extra # files');
  const before = render(channels);
  const enabled = render({ ...channels, writableRoot });
  const row = enabled.home.find(r => r.config?.writableRoots?.includes(writableRoot));
  const cache = join(writableRoot, '..', 'cache');
  const multi = render({ ...channels, writableRoots: [writableRoot, cache, `${cache}/.`] });
  assert.deepEqual(multi.home.find(r => r.id === row.id).config.writableRoots, [writableRoot, cache]);
  assert.deepEqual(render({ ...channels, writableRoots: [] }).home, before.home);
  for (const invalid of [{ writableRoots: writableRoot }, { writableRoots: [cache, '../bad'] },
    { writableRoots: [cache], writableRoot }]) {
    assert.throws(() => render({ ...channels, ...invalid }), /imChannels.writableRoot/);
  }
  assert.equal(row.config.cwd, channels.cwd);
  assert.deepEqual(enabled.web, before.web);
  const merged = preserveLiveRows(before.homeText, enabled.homeText, homeRetiredRows({ imChannels: channels }));
  assert.deepEqual(validatePatch(merged.text).map(r => r.entry), before.home);
  for (const invalid of ['relative', '/', '/data/..', ['/one', '/two']]) {
    assert.throws(() => render({ ...channels, writableRoot: invalid }), /imChannels.writableRoot/);
  }
});

test('IM routes to a separate daily-tool preset without changing the Web default or non-IM machines', t => {
  const { channels, render } = fixture(t);
  const before = render();
  const { home, web } = render(channels);
  const route = web.find(row => row.name === 'dsh-im-channels/chat-router').config;
  assert.equal(route.cwd, channels.cwd);
  const assistant = home.find(row => row.config?.id === route.agentPreset);
  const daily = before.home.find(row => row.config?.id === 'standard-ptc');
  const tools = row => row.config.plugins.filter(plugin => plugin.id !== 'persona');
  assert.deepEqual(tools(assistant), tools(daily));
  const batch = home.find(row => row.config?.id === 'assistant-async');
  assert.deepEqual(tools(batch), tools(assistant));
  const persona = row => row.config.plugins.find(plugin => plugin.id === 'persona').config.prefix;
  assert.notEqual(persona(batch), persona(assistant));
  assert.notEqual(persona(batch), persona(daily));
  assert.deepEqual(home.filter(row => row !== assistant && row !== batch), before.home);
  assert.deepEqual(web.filter(row => !row.id.startsWith('im-')), before.web);
  assert.ok(!before.web.some(row => row.id.startsWith('im-')));
});

test('the rendered IM route resolves to the first supported reasoning tier at or above medium', {
  skip: !process.env.DSH_CLI_PACKAGE,
}, async t => {
  const { channels, render } = fixture(t);
  const { home, web } = render(channels);
  const { provider, model, initialEffort } = web.find(row => row.id === 'im-chat-router').config;
  const { models } = home.find(row => row.id === 'llm-deepseek').config;
  const runtime = createRequire(realpathSync(process.env.DSH_CLI_PACKAGE));
  const load = name => import(pathToFileURL(runtime.resolve(`@deepseek-ai/${name}`)).href);
  const { Context } = await load('cordis');
  const { default: Llm } = await load('dsh-llm');
  const { DeepSeekAdapter, resolveAdapterOptions } = await load('dsh-llm-deepseek');
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(Llm);
  const connection = resolveAdapterOptions({ models });
  ctx.llm.registerAdapter(['deepseek-official'], new DeepSeekAdapter({ options: () => connection }));
  const info = await ctx.llm.resolveModelInfo(provider, model);
  assert.ok(models.some(entry => entry.id === info.id && entry.inputModalities.includes('image')));
  const supported = info.reasoning.efforts.map(e => e.id);
  const minimum = ['medium', 'high', 'max'].find(id => supported.includes(id));
  assert.ok(minimum);
  assert.ok(initialEffort);
  const call = await ctx.llm.resolveCallConfig({ provider, model, reasoningEffort: initialEffort });
  assert.equal(call.reasoningEffort, minimum);
});

test('disabling IM removes both live presets without changing the non-IM patch', t => {
  const { channels, render } = fixture(t);
  const enabled = render(channels);
  const disabled = render();
  const merged = preserveLiveRows(disabled.homeText, enabled.homeText, homeRetiredRows({}));
  assert.deepEqual(validatePatch(merged.text).map(row => row.entry), disabled.home);
});

test('upgrading a live home patch retires the old model hook even when IM stays enabled', t => {
  const { channels, render } = fixture(t);
  const live = `- insert:
    - id: im-assistant-model
      name: /plugins/im-assistant-model.mjs
    - id: personal
      name: /plugins/personal.mjs
`;
  for (const imChannels of [channels, undefined]) {
    const { homeText } = render(imChannels);
    const merged = preserveLiveRows(homeText, live, homeRetiredRows({ imChannels }));
    assert.deepEqual(merged.retired, ['im-assistant-model']);
    assert.deepEqual(merged.preserved, ['personal']);
    assert.deepEqual(validatePatch(merged.text).map(row => row.entry.id),
      [...validatePatch(homeText).map(row => row.entry.id), 'personal']);
  }
});

test('the two connectors use independent paths and Telegram loads current IDs only at activation', t => {
  const { channels, render } = fixture(t);
  const { web } = render(channels);
  const telegram = web.find(row => row.name === 'dsh-im-channels/telegram');
  const weixin = web.find(row => row.name === 'dsh-im-channels/weixin');
  assert.equal(weixin.config.storageDir, channels.storageDir);
  const load = new Function(`return (${telegram.config.bot.__jsExpr})`);
  const bot = { appId: '101', users: ['202', '303'], chats: ['202', '-404'] };
  const router = web.find(row => row.name === 'dsh-im-channels/chat-router');
  const loadRoutes = new Function(`return (${router.config.routes.__jsExpr})`);
  const inbox = { ...bot, inboxChannelId: '-1001234567890' };
  const route = { bot: `telegram:${bot.appId}`, chat: inbox.inboxChannelId, mode: 'async',
    debounceMs: 3600000, agentPreset: 'assistant-async' };
  const notify = { ...route, capture: join(channels.cwd, 'capture'), notifyChatId: bot.users[0] };
  for (const current of [bot, inbox, { ...inbox, routes: [route] }, { ...inbox, routes: [notify] },
    { ...bot, users: bot.users.slice(1) }]) {
    writeFileSync(channels.telegramIdsFile, JSON.stringify(current));
    assert.deepEqual(load(), current);
    assert.deepEqual(loadRoutes(), current.routes ?? []);
  }
});