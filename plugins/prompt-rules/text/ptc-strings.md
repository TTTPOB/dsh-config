## PTC string construction
1. For multiline text or text containing quotes, backslashes or backticks, use a named raw literal. Write @<<END immediately followed by LF or CRLF. Close with END alone at column one, without spaces or punctuation. Resume JavaScript on the next line. Choose another tag matching [A-Za-z_][A-Za-z0-9_]* if END occurs as a whole line in the text.
2. No escapes or interpolation. Only the opening newline and the newline just before the closing tag are omitted. Preserve a final newline by adding a blank line before the tag. Closing immediately on the next line gives an empty string.
3. Pass shell scripts on stdin with a quoted heredoc (<<'EOF') or write them to a file first; never nest scripts inside ssh '...' or python -c "...".

Wrong:
await tools.write({ file_path: "note.md", content: "Say \"hello\"\n```text\nsample\n```" });
Right:
await tools.write({ file_path: "note.md", content: @<<NOTE
Say "hello"
```text
sample
```
NOTE
});

Wrong:
await tools.edit({ file_path: "note.md", old_string: "Say \"hello\"", new_string: "Say \"hi\"" });
Right:
await tools.edit({ file_path: "note.md", old_string: @<<OLD
Say "hello"
OLD
, new_string: @<<NEW
Say "hi"
NEW
});

Wrong:
await tools.bash({ description: "Run Python", command: "ssh example.invalid 'python -c \"print(\\\"hello\\\")\"'" });
Right:
await tools.bash({ description: "Run Python", command: @<<COMMAND
ssh example.invalid python - <<'EOF'
print("hello")
EOF
COMMAND
});
