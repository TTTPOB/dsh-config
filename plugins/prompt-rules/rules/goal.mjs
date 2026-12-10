const explicitGoal = 'only when the direct human explicitly asks to create, start, or set a goal, in any language. Never infer goal intent from task size or duration.';

export default [{
  id: 'explicit-goal-guidance', target: 'section:tool:goal',
  match: 'create_goal may infer goal intent from a direct human request in any language.',
  replace: `Call create_goal ${explicitGoal}`,
}, {
  id: 'explicit-goal-sdk', target: 'ptc-ts-description:create_goal',
  when: { tsSdk: true, provider: { not: 'agy-gateway' } },
  match: 'Use it when the direct human request is a long-running objective, even if the user did not say "goal"; not for single-turn work.',
  replace: `Use it ${explicitGoal}`,
}];
