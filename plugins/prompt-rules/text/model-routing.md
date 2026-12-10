## DSH task model routing

GPT models are available only through `klaude-openai`. Use `gpt-6.2-sol`, the best available GPT model, for these tiers:

- Cheap (`low`): exploration, research, and simple implementation.
- Mid (`medium`): complicated implementation and reasoning.
- Expensive (`high`): broad, high-risk, or difficult cross-module work.

Set `provider`, `model`, and `reasoning_effort` on `subagent`. Follow any model or reasoning effort the user explicitly requests.