import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { provider } from './rules/agy.mjs';

// Match pi-ai's systemText for both assembly sections and frozen request blocks.
function systemText(parts) {
  return parts.map(part => part.text.trim()).filter(Boolean).join('\n\n');
}

export function installAgyGuard(ctx) {
  const promptForRequest = new AsyncLocalStorage();
  const expectedBySession = new Map();
  ctx.on('session/disposed', session => { expectedBySession.delete(session.id); });

  ctx.on('llm-pi-ai/request-headers', (request, _headers, next) => {
    const headers = next();
    const promptHash = promptForRequest.getStore();
    if (request.provider === provider && request.purpose === undefined && promptHash) {
      headers.set('X-Agy-Tool-Prompt-Sha256', promptHash);
    }
    return headers;
  });

  // Later prompt writers and complete presets can change the approved text.
  // Check the frozen request before I/O. Auxiliary requests own their prompts.
  ctx.on('llm/stream', (request, next) => {
    if (request.provider !== provider || request.purpose !== undefined) return next();
    return (async function* () {
      const expected = expectedBySession.get(request.sessionId);
      const directives = request.messages.filter(item => item.role === 'system'
        || (item.role === 'developer' && !(item.source?.kind === 'tool-registry' && Array.isArray(item.content)
          && item.content.every(block => block.type === 'tool-addition' || block.type === 'tool-removal'))));
      const content = directives[0]?.content;
      const actual = Array.isArray(content) && content.every(item => item.type === 'text')
        ? systemText(content) : undefined;
      if (!expected) throw new Error('prompt-rules: agy-gateway: missing prompt-rules approval for this session');
      if (request.system || directives.length !== 1 || directives[0] !== request.messages[0]
        || directives[0].role !== 'system' || actual !== expected) {
        throw new Error('prompt-rules: agy-gateway: check for a later prompt writer or complete preset override');
      }
      // The hash header binds the exact authorized text to this lazy request, not the SDK revision.
      const hash = createHash('sha256').update(actual, 'utf8').digest('hex');
      const stream = promptForRequest.run(hash, () => next()[Symbol.asyncIterator]());
      try {
        while (true) {
          const item = await promptForRequest.run(hash, () => stream.next());
          if (item.done) break;
          yield item.value;
        }
      } finally {
        await promptForRequest.run(hash, () => stream.return?.());
      }
    })();
  });

  return (sessionId, sections) => expectedBySession.set(sessionId, systemText(sections));
}
