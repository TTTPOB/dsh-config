export const name = 'im-assistant-model';
export const inject = ['im', 'sessionProjections'];

export function apply(ctx) {
  ctx.on('agent/created', ({ agent, source }) => {
    if (source !== 'startup') return;
    const record = ctx.im.sessions.get(agent.session.id);
    if (record?.owner !== 'chat-router' || record.composition.agentPreset !== 'assistant') return;
    const { provider, model } = record.composition;
    if (provider !== 'deepseek-official' || model !== 'deepseek-flash') return;
    // The projected next selection is pending ?? lastUsed, excluding AgentOptions defaults.
    const { modelSelection } = ctx.sessionProjections.getProjections(agent.session, ['modelSelection']).values;
    if (modelSelection?.next !== null) return;
    const current = agent.model.current();
    if (current?.provider !== provider || current.model !== model || current.reasoningEffort !== undefined) return;
    agent.model.select({ provider, model, reasoningEffort: 'off' });
  });
}
