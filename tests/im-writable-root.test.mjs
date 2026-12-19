import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../plugins/im-writable-root.mjs';

test('IM grants follow live directories, session identity and workspace-write mode', t => {
  const cwd = '/workspace', dir = mkdtempSync(join(tmpdir(), 'im-roots-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = join(dir, 'archive'), cache = join(dir, 'cache'), file = join(dir, 'file');
  mkdirSync(archive);
  writeFileSync(file, '');
  const scope = new EventEmitter();
  const records = new Map(), agents = new Map(), grants = new Map();
  const create = (id, preset = 'assistant', owner = 'chat-router') => {
    const agent = { session: { id, mode: 'workspace-write', cwd }, ctx: { preset } };
    agents.set(id, agent);
    records.set(id, { sessionId: id, owner, composition: { cwd, agentPreset: preset } });
    return agent;
  };
  const dm = create('direct');
  scope.agents = agents;
  scope.im = { sessions: { list: () => [...records.values()], get: id => records.get(id) } };
  scope.agentPresets = { composedPreset: context => context.preset };
  scope.sandboxPolicy = {
    resolve: ({ session }) => ({ mode: session.mode, workspaceRoot: session.cwd }),
    registerWritableRoot(session, root) {
      const active = grants.get(session) ?? new Set();
      assert.ok(!active.has(root));
      active.add(root);
      grants.set(session, active);
      return () => {
        active.delete(root);
        if (!active.size) grants.delete(session);
      };
    },
  };
  apply({ inject: (_, bind) => bind(scope) }, { cwd, writableRoots: [archive, cache, file] });
  assert.deepEqual([...grants.get(dm.session)], [archive]);
  const call = () => scope.emit('session/event', dm.session, { type: 'tool/call' });
  mkdirSync(cache);
  call();
  assert.deepEqual([...grants.get(dm.session)], [archive, cache]);
  rmdirSync(cache);
  call();
  assert.deepEqual([...grants.get(dm.session)], [archive]);
  mkdirSync(cache);
  call();
  scope.emit('agent/disposed', { agent: dm });
  assert.equal(grants.size, 0);
  const resumed = create('direct');
  const batch = create('batch', 'assistant-async');
  const web = create('web');
  records.delete('web');
  const moved = create('moved');
  moved.session.cwd = '/elsewhere';
  const changed = create('changed');
  changed.ctx.preset = 'standard-ptc';
  const elsewhere = create('elsewhere');
  records.get('elsewhere').composition.cwd = '/elsewhere';
  for (const agent of [resumed, batch, web, moved, changed, elsewhere, create('other', 'standard-ptc'),
    create('dispatcher', 'assistant', 'dispatcher')]) {
    scope.emit('agent/created', { agent, source: 'resume' });
  }
  assert.deepEqual([...grants.keys()], [resumed.session, batch.session]);
  for (const roots of grants.values()) assert.deepEqual([...roots], [archive, cache]);
  scope.emit('im/session/reset', records.get('batch'));
  resumed.session.cwd = '/elsewhere';
  scope.emit('session/event', resumed.session, { type: 'working-directory/change' });
  assert.equal(grants.size, 0);
  resumed.session.cwd = cwd;
  for (const mode of ['read-only', 'danger-full-access', 'workspace-write']) {
    resumed.session.mode = mode;
    scope.emit('session/event', resumed.session, { type: 'sandbox/mode' });
    assert.deepEqual([...grants.keys()], mode === 'workspace-write' ? [resumed.session] : []);
  }
});