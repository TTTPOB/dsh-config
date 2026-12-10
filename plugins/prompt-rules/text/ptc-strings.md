## PTC string construction
1. Write every multi-line text or text containing quotes, backslashes or backticks as a raw text literal: @````text```` (verbatim, no escaping or interpolation; one opening line break is dropped). The run_code description's "N backticks (N >= 2)" is a technical statement of what parses, not a practice guide: always use at least four backticks, and strictly more than the longest backtick run inside. Close with the exact same backtick count (never quotes).
2. Raw text literal pitfalls to avoid: never add a language tag after the opening backticks (@````python writes "python" as line 1); if the text ends with a backtick, put a newline before the closing backticks so they do not merge into a longer run; shorter backtick runs inside @````…```` stay literal, so never escape them with \` or substitute placeholders like \x00/\u0000.
3. Pass shell scripts on stdin with a quoted heredoc (<<'EOF') or write them to a file first; never nest scripts inside ssh '...' or python -c "...".

Wrong:
await tools.write({ file_path: "note.md", content: "Say \"hello\"\n```text\nsample\n```" });
Right:
await tools.write({ file_path: "note.md", content: @````
Say "hello"
```text
sample
```
```` });

Wrong:
await tools.edit({ file_path: "note.md", old_string: "Say \"hello\"", new_string: "Say \"hi\"" });
Right:
await tools.edit({ file_path: "note.md", old_string: @````Say "hello"````, new_string: @````Say "hi"```` });

Wrong:
await tools.bash({ description: "Run Python", command: "ssh example.invalid 'python -c \"print(\\\"hello\\\")\"'" });
Right:
await tools.bash({ description: "Run Python", command: @````
ssh example.invalid python - <<'EOF'
print("hello")
EOF
```` });