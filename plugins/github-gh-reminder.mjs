import { randomUUID } from "node:crypto";

export const name = "github-gh-reminder";
export const inject = ["tools"];

const hosts = new Set(["github.com", "api.github.com", "raw.githubusercontent.com"]);
const isHint = message => message.role === "user" && message.source?.kind === name;

export function apply(ctx) {
  ctx.on("tools/post-execute", async (exec, result, next) => {
    const decision = await next();
    const { agent } = exec;
    if (exec.name !== "web_fetch" || !agent || decision.kind !== "accept") return decision;
    const url = URL.parse(exec.arguments?.url);
    if (!url || !["https:", "http:"].includes(url.protocol) || !hosts.has(url.hostname)) return decision;

    // Queue immediately so sibling calls see the hint before the batch finishes.
    if (agent.inbox.nextStep.some(isHint) || agent.session.deriveMessages().some(isHint)) return decision;
    agent.inject({
      id: randomUUID(), role: "user", source: { kind: name },
      content: [{ type: "text", text: "hint: use gh cli" }],
    });
    return decision;
  });
}
