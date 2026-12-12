import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveDependencyTargets } from '../scripts/lib.mjs';

test('retiring a profile package removes stale bundle entries and adds an explicit replacement once', () => {
  const webPackage = { dependencies: { old: '1.0.0', stay: '2.0.0' }, dsh: { profile: { bundles: ['base', 'old', 'stay'] } } };
  const catalog = { retiredProfileDependencies: ['old'], packages: [
    { package: 'extra', policy: 'registry', version: '1.2.3', scope: 'profile', profiles: ['web'], required: true, bundle: true },
  ] };
  const plan = input => resolveDependencyTargets('.', { globalWorkspace: {}, webPackage: input, profiles: { other: { dependencies: { old: '1.0.0' } } } }, catalog);
  const empty = { private: true, dependencies: {} };
  const initialized = plan(empty).profiles.web;
  assert.deepEqual(initialized.dsh.profile.bundles, ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'extra']);
  assert.deepEqual(plan(initialized).profiles.web, initialized);
  assert.equal(empty.dsh, undefined);
  const first = plan(webPackage);
  assert.deepEqual(first.profiles.web.dependencies, { stay: '2.0.0', extra: '1.2.3' });
  assert.deepEqual(first.profiles.web.dsh.profile.bundles, ['base', 'stay', 'extra']);
  assert.deepEqual(first.profiles.other.dependencies, {});
  assert.ok(first.entries.some(row => row.profile === 'web' && row.name === 'old' && row.changed));
  assert.deepEqual(plan(first.profiles.web).profiles.web, first.profiles.web);
  assert.deepEqual(plan({ dsh: { profile: { bundles: ['base', 'old'] } } }).profiles.web.dsh.profile.bundles, ['base', 'extra']);
  assert.deepEqual(webPackage.dsh.profile.bundles, ['base', 'old', 'stay']);
});
