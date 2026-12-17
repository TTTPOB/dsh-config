## DSH task model routing

Default to `gpt-6.3-astra` through `klaude-openai` for subagents. Choose `reasoning_effort` by task:

- `low`: ordinary tasks, including exploration, research, and routine implementation.
- `medium`: complex background development, including changes that require reasoning across modules.

Set `provider`, `model`, and `reasoning_effort` on `subagent`. Follow any model or reasoning effort the user explicitly requests. GPT models are available only through `klaude-openai`.
