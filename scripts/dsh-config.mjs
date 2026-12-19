#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { renderMachine, renderAgentsMd, planAgentsMd, resolveMachineArgument, parseCommandArguments, validateMachine, validatePatch, readYaml, dependencyFeatures, readDependencyCatalog, resolveDependencyTargets } from './lib.mjs';
import { deploymentTargets, doctor, isolatedTest, updateMachine, rollbackMachine, normalizeDeployment, verifiedPairs } from './deployment.mjs';
import { formatDoctor, formatUpdate, selectReport, summarizeAgentsMd, validationMessage } from './report.mjs';

try {
  const { command, machineArgument, apply, offline, hot, json, verbose, tarballs, backup } = parseCommandArguments(process.argv.slice(2));
  const { path, label } = resolveMachineArgument(machineArgument);
  if (!existsSync(path)) throw new Error('Machine configuration not found; provide --machine with an existing private machine name or a machine YAML path');
  const snapshotDir = join(dirname(path), 'snapshot');
  if (command === 'render') {
    const { output, rendered } = renderMachine(path, label);
    console.log(`Rendered ${label}: home=${validatePatch(rendered.home).length} rows, web=${validatePatch(rendered.web).length} rows`);
    console.log(`Private staging output: ${output}`);
  } else if (command === 'check') {
    renderMachine(path, label, undefined, { stage: false });
    const machine = readYaml(path);
    const pending = resolveDependencyTargets(snapshotDir, machine.installation, undefined, dependencyFeatures(machine), machine.quota).entries
      .filter(row => row.status.startsWith('blocked'));
    console.log(`✓ ${label} 配置检查通过`);
    if (pending.length) console.log(`待发布来源：${[...new Set(pending.map(row => row.name))].join(', ')}`);
  } else if (command === 'update') {
    const report = selectReport(await updateMachine(path, label, apply, { offline, hot, verbose }), verbose);
    console.log(json ? JSON.stringify(report, null, 2) : formatUpdate(report, verbose));
    if (report.blocked || report.cold) process.exitCode = 2;
  } else if (command === 'rollback') {
    console.log(JSON.stringify(await rollbackMachine(path, backup), null, 2));
  } else if (command === 'test') {
    console.log(JSON.stringify(isolatedTest(path, label, tarballs), null, 2));
  } else if (command === 'doctor') {
    const machine = validateMachine(readYaml(path));
    machine.deployment = normalizeDeployment(machine.deployment);
    const catalog = readDependencyCatalog();
    const targets = deploymentTargets(machine, snapshotDir, catalog);
    const report = await doctor(machine, targets);
    const unresolvedAssets = targets.entries.filter(row => row.status.startsWith('blocked'));
    const files = [summarizeAgentsMd(planAgentsMd(machine.deployment.home, renderAgentsMd(machine)))];
    if (!unresolvedAssets.length && verifiedPairs(targets, report, catalog).length) {
      const selector = /^[\w-]+$/.test(machineArgument) ? `--machine ${machineArgument}` : `'${path.replaceAll("'", "'\\''")}'`;
      report.next = `兼容授权：node scripts/dsh-config.mjs update ${selector} --apply`;
    }
    const result = selectReport({ ...report, files, unresolvedAssets, blocked: report.blocked + unresolvedAssets.length }, verbose);
    console.log(json ? JSON.stringify(result, null, 2) : formatDoctor(result, verbose));
    if (result.blocked) process.exitCode = 2;
  }
} catch (error) {
  console.error(validationMessage(error));
  process.exitCode = 1;
}
