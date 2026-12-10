export default [{
  id: 'team-notes', when: { teamEnabled: true }, target: 'section:team:collaboration-notes', slot: 'team',
  add: 'You are notified only when your own direct subagents finish, not when siblings or other agents do. '
    + 'When you need another agent\'s result, ask it to send the result to you with `send_message` when it is done.',
}];
