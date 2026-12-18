import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { planLocalPlugins } from '../scripts/local-plugins.mjs';

test('the deployed updater compares SemVer outside the repository without a CLI or host', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'dsh-updater-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const [file] = planLocalPlugins([{
    id: 'release-updater', module: 'release-updater.mjs', modulePath: join(cwd, 'updater.mjs'), config: {},
  }]);
  writeFileSync(file.path, file.contents);
  const result = execFileSync(process.execPath, ['--no-global-search-paths', '--input-type=module', '-e', `
    import { releaseTarget } from './updater.mjs';
    const url = v => 'https://github.com/demo/plugin/releases/download/v' + v + '/plugin-' + v + '.tgz';
    const accepts = v => releaseTarget(url('1.0.0-rc.9'), url(v), v);
    console.log(JSON.stringify(['1.0.0-rc.10', '1.0.0-rc.01', '1.0.0-rc.8'].map(accepts)));
  `], { cwd, encoding: 'utf8' });
  assert.deepEqual(JSON.parse(result), [true, false, false]);
});
