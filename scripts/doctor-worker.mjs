import { readFileSync } from 'node:fs';
import { validationMessage } from './report.mjs';
import { inspectInstallation } from './deployment.mjs';

try {
  const { machine, targets } = JSON.parse(readFileSync(0, 'utf8'));
  console.log(JSON.stringify(await inspectInstallation(machine, targets)));
} catch (error) {
  console.error(validationMessage(error));
  process.exitCode = 1;
}
