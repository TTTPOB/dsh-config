import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readYaml, renderMachine, root, validatePatch } from '../scripts/lib.mjs';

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
    return { home: entries(rendered.home), web: entries(rendered.web) };
  }
  return { channels, render };
}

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
  assert.deepEqual(home.filter(row => row !== assistant && row.id !== 'im-assistant-model'), before.home);
  assert.deepEqual(web.filter(row => !row.id.startsWith('im-')), before.web);
  assert.ok(!before.web.some(row => row.id.startsWith('im-')));
});

test('the two connectors use independent paths and Telegram loads current IDs only at activation', t => {
  const { channels, render } = fixture(t);
  const { web } = render(channels);
  const telegram = web.find(row => row.name === 'dsh-im-channels/telegram');
  const weixin = web.find(row => row.name === 'dsh-im-channels/weixin');
  assert.equal(weixin.config.storageDir, channels.storageDir);
  const load = new Function(`return (${telegram.config.bot.__jsExpr})`);
  const bot = { appId: '101', users: ['202', '303'], chats: ['202', '-404'] };
  for (const current of [bot, { ...bot, users: bot.users.slice(1) }]) {
    writeFileSync(channels.telegramIdsFile, JSON.stringify(current));
    assert.deepEqual(load(), current);
  }
});