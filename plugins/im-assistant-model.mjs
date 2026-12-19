export const name = 'im-assistant-model';
export const inject = ['im'];

// IM composition passes only the provider and model to newly created and resumed agents.
export function apply(ctx) {
  ctx.on('agent/created', ({ agent }) => {
    const record = ctx.im.sessions.get(agent.session.id);
    if (record?.owner !== 'chat-router' || record.composition.agentPreset !== 'assistant') return;
    const { provider, model } = record.composition;
    agent.model.select({ provider, model, reasoningEffort: 'off' });
  });
}
