import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { root, readYaml, renderMachine, validatePatch } from '../scripts/lib.mjs';
import { planLocalPlugins } from '../scripts/local-plugins.mjs';

test('compression follows the machine gateway prefix without leaking URL parameters or targeting other providers', t => {
  const { machine, machinePath } = fixture(t);
  delete machine.quota;
  const base = new URL('https://gateway.example:9443/team/v1/?region=foo');
  machine.providers = { set: { 'klaude-openai': { baseURL: base.href } } };
  function rows() {
    writeFileSync(machinePath, JSON.stringify(machine));
    const { rendered } = renderMachine(machinePath, 'gateway', undefined, { stage: false });
    return validatePatch(rendered.home).filter(row => row.entry.id === 'request-compression');
  }
  const entries = rows();
  assert.equal(entries.length, 1);
  assert.deepEqual(entries[0].entry.config.origins, [base.origin]);
  assert.deepEqual(entries[0].entry.config.paths, ['responses', 'responses/compact'].map(p => new URL(p, base).pathname));
  machine.providers = { set: { 'klaude-cl': { baseURL: base.href } } };
  assert.equal(rows().length, 0);
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-local-plugins-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const machine = readYaml(join(root, 'examples/server-machine.yaml'));
  const target = { headersFile: join(dir, 'unread-headers.json') };
  machine.localPlugins = [{ id: 'ptc-raw-text-reminder', module: 'ptc-raw-text-reminder.mjs', modulePath: join(dir, 'home/plugins/ptc-raw-text-reminder.mjs'), config: { target } }];
  const machinePath = join(dir, 'machine.yaml');
  writeFileSync(machinePath, JSON.stringify(machine));
  return { dir, machine, machinePath };
}

test('render/check plan and stage module source without importing modules, reading creds or writing the target', t => {
  const { dir, machine, machinePath } = fixture(t);
  const generatedDir = join(dir, 'generated');
  const options = { generatedDir, stage: false };
  const checked = renderMachine(machinePath, 'local-plugin', undefined, options);
  const row = validatePatch(checked.rendered.home).find(row => row.entry.id === 'ptc-raw-text-reminder');
  assert.equal(row.operation, 'insert');
  assert.deepEqual(row.entry, { id: 'ptc-raw-text-reminder', name: machine.localPlugins[0].modulePath, config: machine.localPlugins[0].config });
  assert.equal(checked.localPlugins.find(file => file.id === 'ptc-raw-text-reminder').source, join(root, 'plugins/ptc-raw-text-reminder.mjs'));
  const hmr = validatePatch(checked.rendered.home).find(row => row.entry.id === 'hmr');
  assert.deepEqual(new Set(hmr.entry.config.root), new Set(checked.localPlugins.filter(file => file.row).map(file => dirname(file.path))));
  assert.ok(hmr.entry.config.root.includes(dirname(machine.localPlugins[0].modulePath)));
  assert.ok(!existsSync(generatedDir));
  const cli = spawnSync(process.execPath, [join(root, 'scripts/dsh-config.mjs'), 'check', machinePath], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.ok(cli.stdout.includes('machine'), 'check reports the selected machine');
  assert.ok(!existsSync(generatedDir));
  const staged = renderMachine(machinePath, 'local-plugin', undefined, { generatedDir });
  assert.equal(readFileSync(join(staged.output, 'plugins/ptc-raw-text-reminder.mjs'), 'utf8'), readFileSync(checked.localPlugins.find(file => file.id === 'ptc-raw-text-reminder').source, 'utf8'));
  assert.ok(!existsSync(machine.localPlugins[0].modulePath));
});

test('stage a directory plugin with its full tree and watch the mounted directory', t => {
  const { dir, machine, machinePath } = fixture(t);
  delete machine.deployment;
  const destination = join(dir, 'home/plugins/prompt-rules');
  const entry = { id: 'prompt-rules', module: 'prompt-rules/index.mjs', modulePath: join(destination, 'index.mjs'), config: { rules: [] } };
  machine.localPlugins = [entry];
  writeFileSync(machinePath, JSON.stringify(machine));
  const { rendered, output } = renderMachine(machinePath, 'directory-plugin', undefined, { generatedDir: join(dir, 'generated') });
  const rows = validatePatch(rendered.home).map(row => row.entry);
  assert.deepEqual(rows.filter(row => row.name?.startsWith(destination)), [{ id: entry.id, name: entry.modulePath, config: entry.config }]);
  assert.ok(rows.find(row => row.id === 'hmr').config.root.includes(destination));
  const source = dirname(join(root, 'plugins', entry.module));
  const tree = dir => readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(file => file.isFile()).map(file => relative(dir, join(file.parentPath, file.name))).sort();
  const sourceFiles = tree(source);
  assert.ok(sourceFiles.some(path => dirname(path) !== '.'), 'fixture must contain a nested asset');
  const staged = join(output, 'plugins', entry.id);
  assert.deepEqual(tree(staged), sourceFiles);
  for (const path of sourceFiles) assert.deepEqual(readFileSync(join(staged, path)), readFileSync(join(source, path)));
  assert.ok(!existsSync(destination));
});

test('unknown/missing modules, traversal, duplicate targets and unsupported declarations fail before staging', t => {
  const { dir, machine, machinePath } = fixture(t);
  const entry = machine.localPlugins[0];
  for (const localPlugins of [null, {}, [{ ...entry, module: 'missing.mjs' }], [{ ...entry, module: '../plugins/ptc-raw-text-reminder.mjs' }], [{ ...entry, modulePath: 'relative.mjs' }], [entry, entry], [{ ...entry, extra: true }], [{ ...entry, config: [] }]]) {
    writeFileSync(machinePath, JSON.stringify({ ...machine, localPlugins }));
    assert.throws(() => renderMachine(machinePath, 'invalid', undefined, { generatedDir: join(dir, 'generated') }));
    assert.ok(!existsSync(join(dir, 'generated')));
  }
  assert.deepEqual(planLocalPlugins(), []);
});

test('local plugin IDs cannot shadow existing home rows', t => {
  const { dir, machine, machinePath } = fixture(t);
  machine.localPlugins[0].id = 'progressive-tools';
  writeFileSync(machinePath, JSON.stringify(machine));
  assert.throws(() => renderMachine(machinePath, 'duplicate', undefined, { generatedDir: join(dir, 'generated') }), /Duplicate top-level id/);
  assert.ok(!existsSync(join(dir, 'generated')));
});

