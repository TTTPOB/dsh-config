export default [
  {
    id: 'runtime-native', target: 'section:dsh-config:runtime-tooling-guidance:native', slot: 'runtime',
    when: { executor: 'native', hasTools: true }, add: { file: 'text/native.md' },
  },
  {
    id: 'runtime-typescript', target: 'section:dsh-config:runtime-tooling-guidance:typescript', slot: 'runtime',
    when: { sdk: true, ptcLanguage: 'typescript' }, add: { file: 'text/typescript.md' },
  },
  {
    id: 'runtime-python', target: 'section:dsh-config:runtime-tooling-guidance:python', slot: 'runtime',
    when: { sdk: true, ptcLanguage: 'python' }, add: { file: 'text/python.md' },
  },
  {
    id: 'runtime-output', target: 'section:dsh-config:runtime-tooling-guidance:output', slot: 'runtime',
    when: { sdk: true, ptcLanguage: ['typescript', 'python'] }, add: { file: 'text/output.md' },
  },
  {
    id: 'runtime-skill', target: 'section:dsh-config:runtime-tooling-guidance:skill', slot: 'runtime',
    when: { toolsPresent: ['skill'] }, add: { file: 'text/skill.md' },
  },
  {
    id: 'runtime-skill-ptc', target: 'section:dsh-config:runtime-tooling-guidance:skill-ptc', slot: 'runtime',
    when: { sdk: true, toolsPresent: ['skill'] }, add: { file: 'text/skill-ptc.md' },
  },
  {
    id: 'runtime-grep', target: 'section:dsh-config:runtime-tooling-guidance:grep', slot: 'runtime',
    when: { grepRegex: true }, add: { file: 'text/grep.md' },
  },
  {
    id: 'runtime-grep-typescript', target: 'section:dsh-config:runtime-tooling-guidance:grep-typescript', slot: 'runtime',
    when: { grepRegex: true, sdk: true, ptcLanguage: 'typescript' }, add: { file: 'text/grep-typescript.md' },
  },
  {
    id: 'runtime-background', target: 'section:dsh-config:runtime-tooling-guidance:background', slot: 'runtime',
    when: { notifications: true }, add: { file: 'text/background.md' },
  },
  {
    id: 'runtime-wait-agent', target: 'section:dsh-config:runtime-tooling-guidance:wait-agent', slot: 'runtime',
    when: { notifications: true, toolsPresent: ['wait_agent'] }, add: { file: 'text/wait-agent.md' },
  },
  {
    id: 'runtime-child', target: 'section:dsh-config:runtime-tooling-guidance:child', slot: 'runtime',
    when: { canReportToParent: true }, add: { file: 'text/child.md' },
  },
  {
    id: 'runtime-sdk-message', target: 'section:dsh-config:runtime-tooling-guidance:sdk-message', slot: 'runtime',
    when: { canReportToParent: true, sdk: true }, add: "`send_message` is an SDK binding here: call it inside the program like any other tool, not as a direct tool call.",
  },
  {
    id: 'runtime-child-blocked', target: 'section:dsh-config:runtime-tooling-guidance:child-blocked', slot: 'runtime',
    when: { canReportToParent: true, approvalNever: true }, add: { file: 'text/child-blocked.md' },
  },
  {
    id: 'runtime-delegation', target: 'section:dsh-config:runtime-tooling-guidance:delegation', slot: 'runtime',
    when: { toolsPresent: ['subagent'] }, add: { file: 'text/delegation.md' },
  },
  {
    id: 'runtime-model-routing', target: 'section:dsh-config:runtime-tooling-guidance:model-routing', slot: 'runtime',
    when: { toolsPresent: ['subagent'] }, add: { file: 'text/model-routing.md' },
  },
];
