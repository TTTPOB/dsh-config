#!/usr/bin/env node
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCandidates, withCandidates } from './candidate-assets.mjs';
import { readDependencyCatalog, resolveMachineArgument } from './lib.mjs';
import { updateMachine } from './deployment.mjs';
import { selectReport } from './report.mjs';

export async function previewCandidates(argv, catalog = readDependencyCatalog()) {
  if (argv.length !== 3 || argv[0] !== '--machine' || argv.slice(1).some(arg => !arg || arg.startsWith('-'))) {
    throw new Error('Usage: node scripts/preview-candidates.mjs --machine <name-or-machine.yaml> <tarball-directory>');
  }
  const { path, label } = resolveMachineArgument(argv[1]);
  const assets = readCandidates(argv[2], catalog);
  if (!assets.size) throw new Error('No candidate tarballs found');
  let preview;
  try {
    preview = await updateMachine(path, label, false, { catalog: withCandidates(catalog, assets) });
  } catch (cause) {
    // Parsing or diff diagnostics can contain live configuration values.
    throw new Error('Cannot preview ' + label + ': check machine input and local deployment paths.', { cause });
  }
  // Do not export live URLs, paths or instruction diffs from the machine.
  const { entries, files, summary } = selectReport(preview, true);
  return {
    machine: label, mode: 'unpublished-candidate-preview', input: preview.input, apply: false,
    runtime: preview.runtime, blocked: preview.blocked, summary, declarationDrift: preview.declarationDrift,
    entries: entries.map(({ scope, profile, name, version, status, changed }) => ({ scope, profile, name, version, status, changed })),
    files: files.filter(file => file.changed).map(({ path, kind, added, removed, modified, preserved, retired, orderChanged }) =>
      ({ file: basename(path), kind, added, removed, modified, preserved, retired, orderChanged })),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const report = await previewCandidates(process.argv.slice(2));
    console.log(JSON.stringify(report, null, 2));
    if (report.blocked) process.exitCode = 2;
  } catch (error) {
    console.error(error?.code === 'ERR_ASSERTION' ? 'Candidate preview validation failed.' : error.message);
    process.exitCode = 1;
  }
}
