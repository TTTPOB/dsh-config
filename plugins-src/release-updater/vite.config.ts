import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mergeConfig } from 'vite';
import { pluginConfig } from '../shared/vite.ts';

const license = readFileSync(createRequire(import.meta.url).resolve('semver/LICENSE'), 'utf8');
export default mergeConfig(pluginConfig('release-updater', 'index.mjs'), {
  build: { rolldownOptions: { output: { footer: `/* semver\n${license}*/` } } },
});
