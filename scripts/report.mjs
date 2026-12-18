import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { readYaml, parseYaml, validatePatch } from './lib.mjs';

// Node appends a diff of private values to custom assertion messages.
export function validationMessage(error) {
  if (error?.code !== 'ERR_ASSERTION') return error.message;
  return error.generatedMessage === false ? error.message.split('\n', 1)[0] : '配置校验失败';
}

// Report row identities, never configuration values that may contain credentials.
export function summarizeFiles(manifests, patches, localPlugins = []) {
  return [
    ...manifests.map(([path, contents]) => ({ path, kind: 'installation',
      changed: !existsSync(path) || !isDeepStrictEqual(readYaml(path), parseYaml(contents)) })),
    ...localPlugins.map(({ path, source, contents }) => ({ path, source, kind: 'local-plugin',
      changed: !existsSync(path) || !readFileSync(path).equals(contents) })),
    ...patches.map(([path, contents, meta]) => {
      const previous = existsSync(path) ? readFileSync(path, 'utf8') : '';
      // Compare meaning, not formatting: preserved rows are re-emitted by the YAML writer.
      const changed = !isDeepStrictEqual(parseYaml(previous || '[]'), parseYaml(contents));
      const preserved = meta?.preserved ?? [];
      const retired = meta?.retired ?? [];
      const extra = { ...(preserved.length ? { preserved } : {}), ...(retired.length ? { retired } : {}) };
      if (!changed) return { path, kind: 'configuration', changed, ...extra };
      const before = new Map(validatePatch(previous || '[]').map(row => [row.entry.id, row]));
      const after = new Map(validatePatch(contents).map(row => [row.entry.id, row]));
      return { path, kind: 'configuration', changed, ...extra,
        added: [...after.keys()].filter(id => !before.has(id)),
        removed: [...before.keys()].filter(id => !after.has(id)),
        modified: [...after.keys()].filter(id => before.has(id) && !isDeepStrictEqual(before.get(id), after.get(id))),
        orderChanged: !isDeepStrictEqual([...before.keys()], [...after.keys()]),
      };
    }),
  ];
}

export function summarizeAgentsMd({ path, source, kind, contents }, { withDiff = false } = {}) {
  const present = existsSync(path);
  const changed = !present || readFileSync(path, 'utf8') !== contents;
  const file = { path, source, kind, changed };
  if (changed && withDiff) {
    const diff = spawnSync('git', ['diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--', present ? path : '/dev/null', '-'], {
      input: contents, encoding: 'utf8',
    });
    if (diff.error) throw diff.error;
    if (diff.status !== 0 && diff.status !== 1) throw new Error('AGENTS.md diff failed: ' + diff.stderr.trim());
    file.diff = diff.stdout;
  }
  return file;
}

const scopeOf = row => row.profile ?? 'global';
const releaseAssetPath = /^\/([^/]+)\/([^/]+)\/releases\/download\/([^/]+)\/([^/]+)$/;
const formatSource = (source, verbose = false) => {
  if (source === undefined || source === null) return '(未声明)';
  if (!verbose && typeof source === 'string') {
    const parsed = URL.parse(source);
    if (parsed?.protocol === 'https:' && parsed.hostname === 'github.com' && !parsed.username && !parsed.password && !parsed.port) {
      const match = releaseAssetPath.exec(parsed.pathname);
      if (match) return `${match[1]}/${match[2]}@${match[3]}/${match[4]}${parsed.search}${parsed.hash}`;
    }
  }
  return source;
};
const formatDoctorActual = (actual, verbose = false) => {
  if (typeof actual !== 'string') return formatSource(actual, verbose);
  return actual.split(', ').map(part => {
    const eq = part.indexOf('=');
    return eq > 0 ? `${part.slice(0, eq)}=${formatSource(part.slice(eq + 1), verbose)}` : formatSource(part, verbose);
  }).join(', ');
};

export function selectReport(report, verbose = false) {
  if (report.entries) {
    const summary = {
      changed: report.entries.filter(row => row.changed && !row.status.startsWith('blocked')).length,
      unchanged: report.entries.filter(row => row.changed === false && !row.status.startsWith('blocked')).length,
      unmanaged: report.entries.filter(row => row.status.startsWith('unmanaged')).length,
      blocked: report.entries.filter(row => row.status.startsWith('blocked')).length,
    };
    return { ...report, summary,
      entries: verbose ? report.entries : report.entries.filter(row => row.changed || row.status.startsWith('blocked')),
      ...(report.files ? { files: verbose ? report.files : report.files.filter(row => row.changed || row.planned) } : {}),
    };
  }
  const { checks, hostManifest, ...summary } = report;
  return verbose ? report : { ...summary, ...(report.files ? { files: report.files.filter(row => row.changed) } : {}) };
}

export function formatUpdate(report, verbose = false) {
  const changed = report.entries.filter(row => row.changed && !row.status.startsWith('blocked'));
  const blocked = report.entries.filter(row => row.status.startsWith('blocked'));
  const unchanged = report.summary.unchanged;
  const unmanaged = report.summary.unmanaged;
  const files = report.files ?? [];
  if (report.noOp && !verbose) return '✓ 无需更新';
  const heading = report.apply ? (report.noOp ? '✓ 无需更新' : report.restartRequired ? '✓ 安装完成' : '✓ 更新完成') : '更新预览';
  const lines = [`${heading} · ${report.input}${report.hot ? ' · 热更新' : ''}`];
  if (report.hot) lines.push('仅更新已启用的 Release bundle，不部署配置、本地插件或 AGENTS.md。');
  for (const profile of report.layoutMigration ?? []) lines.push(`[${profile}] 切换到 hoisted 安装布局（需要一次冷安装）`);
  if (report.hot && (report.blocked || report.cold)) lines.push('! 存在阻塞或需要冷安装的变化，--hot 不执行任何写入。');
  for (const update of report.updates ?? []) lines.push(`✓ [${update.profile}] ${update.name} ${update.from} → ${update.version} · 已激活`);
  if (!report.apply || verbose || changed.length || blocked.length) {
    lines.push(`依赖：${changed.length} 项声明变化，${unchanged} 项不变，${unmanaged} 项非受管保留，${blocked.length} 项阻塞`);
  }
  if (report.runtime && (verbose || report.runtime.changed || !report.apply)) {
    const { installedVersion, targetVersion, changed } = report.runtime;
    lines.push(`CLI runtime: ${installedVersion && changed !== false ? installedVersion + ' → ' : ''}${targetVersion}`);
  }
  for (const row of blocked) lines.push(`! [${scopeOf(row)}] ${row.name}: ${row.status} — ${row.reason ?? '缺少精确发布资产'}`);
  for (const row of changed) {
    const removal = row.status === 'retired-override' ? '(移除旧 override)' : row.status === 'retired-dependency' ? '(移除旧 profile 依赖)' : undefined;
    const action = !report.apply && report.hot && row.action ? (row.action === 'hot-bundle' ? ' · 热更新候选' : ' · 冷安装') : '';
    lines.push(`~ [${scopeOf(row)}] ${row.name} → ${removal ?? row.version}${action}`);
    const groupedOld = new Map();
    for (const old of row.currentSources ?? []) {
      const key = old.source ?? null;
      if (!groupedOld.has(key)) groupedOld.set(key, []);
      groupedOld.get(key).push(old.selector);
    }
    const targetText = formatSource(row.target, verbose);
    if (groupedOld.size === 1) {
      const [[source, selectors]] = groupedOld.entries();
      const selectorNote = selectors.every(selector => selector === row.name) ? '' : `[${selectors.join(', ')}] `;
      lines.push(`  ${selectorNote}${formatSource(source, verbose)} → ${targetText}`);
    } else if (groupedOld.size > 1) {
      for (const [source, selectors] of groupedOld) {
        lines.push(`  原 ${selectors.join(', ')}: ${formatSource(source, verbose)}`);
      }
      lines.push(`  新: ${targetText}`);
    } else if (!removal) {
      lines.push(`  新: ${targetText}`);
    }
  }
  for (const file of files.filter(row => row.changed)) {
    lines.push(`~ ${file.kind === 'configuration' ? '配置' : file.kind === 'local-plugin' ? '本地插件' : '安装声明'}: ${file.path}`);
    for (const [key, label] of [['added', '新增'], ['removed', '移除'], ['modified', '修改']]) {
      if (file[key]?.length) lines.push(`  ${label}行: ${file[key].join(', ')}`);
    }
    if (file.added && !file.added.length && !file.removed.length && !file.modified.length) {
      lines.push(file.orderChanged ? '  行顺序变化' : '  仅文本格式变化');
    }
    if (file.diff) lines.push(file.diff.replace(/\n$/, ''));
    if (file.preserved?.length) lines.push('  保留行: ' + file.preserved.join(', '));
    if (file.retired?.length) lines.push('  移除锚点生效: ' + file.retired.join(', '));
  }
  for (const file of files.filter(row => row.planned)) {
    lines.push('计划' + (file.kind === 'configuration' ? '配置' : '本地插件') + ': ' + file.source + ' → ' + file.path);
  }
  if (verbose && report.declarationDrift?.length) {
    lines.push('安装声明差异');
    const descriptions = {
      'stale-declaration': 'installation 中的过时声明，实际未安装，可删除',
      'declaration-value-mismatch': '声明与实际取值不同，以实际安装为准',
      'undeclared-installation': '实际已安装，installation 中未声明',
    };
    for (const row of report.declarationDrift) lines.push(`  [${scopeOf(row)}] ${row.name}: ${descriptions[row.status]}`);
  }
  if (report.granted?.length) lines.push(`兼容授权 ${report.granted.length} 项`);
  if (report.backup) lines.push(`备份: ${report.backup}`);
  if (report.restartRequired) lines.push('需要重启 Host。');
  if (verbose) {
    for (const row of report.entries.filter(row => !row.changed && !row.status.startsWith('blocked'))) lines.push(`= [${scopeOf(row)}] ${row.name}: ${row.target ?? row.status}`);
    for (const file of files.filter(row => row.changed === false)) lines.push(`= 文件不变: ${file.path}`);
  }
  return lines.join('\n');
}

export function formatDoctor(report, verbose = false) {
  const count = report.checked === undefined ? '' : `${report.checked} 项`;
  const summary = report.blocked
    ? `✗ ${report.blocked} 项问题${count ? `（检查 ${count}）` : ''}`
    : `✓ ${count}检查通过`;
  const lines = [`${summary} · runtime ${report.runtimeVersion}`];
  for (const issue of report.issues) {
    lines.push(`! [${scopeOf(issue)}] ${issue.name ?? 'profile'}: ${issue.status}`);
    if (issue.actual !== undefined || issue.expected !== undefined) lines.push(`  当前: ${formatDoctorActual(issue.actual, verbose)} → 目标: ${formatSource(issue.expected, verbose)}`);
    if (issue.entry) lines.push(`  解析入口: ${issue.entry}`);
    if (issue.manifestPath) lines.push(`  包声明: ${issue.manifestPath}`);
    if (issue.reason) lines.push(`  原因: ${issue.reason}`);
    if (issue.detail) lines.push(`  详情: ${issue.detail}`);
  }
  for (const file of report.files ?? []) {
    if (file.changed) lines.push('~ 配置与目标不同: ' + file.path);
    else if (verbose) lines.push('= 文件不变: ' + file.path);
  }
  for (const row of report.unresolvedAssets ?? []) lines.push(`! [${scopeOf(row)}] ${row.name}: ${row.status} — ${row.reason}`);
  if (verbose) {
    if (report.hostManifest) lines.push(`Host: ${report.hostManifest}`);
    for (const check of report.checks ?? []) {
      lines.push(`= [${scopeOf(check)}] ${check.name}: ${check.installedVersion ?? '(未安装)'} → ${check.targetVersion}`);
      if (check.entry) lines.push(`  入口: ${check.entry}`);
    }
  }
  if (report.next) lines.push(report.next);
  return lines.join('\n');
}
