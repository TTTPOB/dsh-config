export default [{
  id: 'klaude-cl-tool-naming', target: 'section:dsh-config:klaude-cl-tool-naming', slot: 'provider',
  when: { provider: 'klaude-cl' }, add: { file: 'text/klaude-cl-tool-naming.md' },
}, {
  id: 'gpt-delegation-review', target: 'section:dsh-config:gpt-delegation-review', slot: 'provider',
  when: { provider: 'klaude-cl', model: ['claude-opus-5-5', 'claude-fable-5-2'] },
  add: { file: 'text/gpt-delegation-review.md' },
}];
