export const provider = 'agy-gateway';

// The provider profile runs before the generic rule set; slot markers survive
// so deployment-authored sections can be added by the same rules for all providers.
export const decisions = new Map([
  ['tools:sdk', 'keep'],
  ['sidechat:policy', 'passthrough'],
  ...[
    'harness:identity', 'harness:source', 'harness:web-surface',
    'deployment:persona-prefix', 'deployment:persona-suffix',
    'plan:policy', 'team:policy', 'tools:ptc-only', 'tools:progressive-disclosure',
    'context:file-reference', 'ui:deliverable-file-references',
    'tool:bash', 'tool:pwsh', 'tool:read', 'tool:write', 'tool:edit', 'tool:apply_patch',
    'tool:glob', 'tool:grep', 'tool:jobs', 'tool:pty', 'tool:pty-panel',
    'tool:web_search', 'tool:web_fetch', 'tool:lsp', 'tool:session-query', 'tool:goal',
    'tool:schedule', 'tool:workflow', 'tool:ralph', 'tool:subagent', 'tool:subagent:depth',
    'tool:report', 'tool:structured_output', 'active-context', 'secret-redact',
    'dsh-prompt-overlay:kernel',
  ].map(name => [name, 'drop']),
]);
