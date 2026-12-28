---
name: word-zotero
description: Bridge ztc py citation data to native Word Zotero citations via word_zotero_* tools. Load together with the word and ztc skills whenever inserting, updating, refreshing, or verifying Zotero citations in a connected Word document.
---

# Word + Zotero bridge (`zot.citations` → `word_zotero_*`)

Load both the `word` and `ztc` skills first. This skill covers only the handoff between them; `word` owns Word prerequisites, field semantics, positioning, async refresh, and retry safety, while `ztc` owns Python bindings and result contracts.

## 1. Collect citable entries

Use the same Zotero instance as Word. Pass 1–50 keys per batch. Papers, attachments, child notes and annotations can be mixed. Add `-i NAME` before `py` to select an instance.

```sh
ztc py - ABCD2345 EFGH2345 <<'PY'
import json
import sys

result = zot.citations(sys.argv[1:])
print(json.dumps(result, ensure_ascii=False))
PY
```

- A successful script can return mixed results. Inspect every `items[]` entry; pass only `status == "ok"` entries to Word.
- `zot.citations` resolves children to their paper automatically. On success, `key` identifies the paper and `requested_key`, when present, identifies the original child.
- If any entry fails, stop and report the unresolved keys and reasons. Never insert a partial group. Across all batches for one citation group, deduplicate successful entries by `uri` in first-seen order before insertion.

## 2. Map fields to `word_zotero_insert_citation`

The Word item schema forbids extra properties (`additionalProperties: false`):

| `zot.citations` `ok` field | Word `items[]` field | Rule |
|---|---|---|
| `uri` | `uri` | Required. Never use `links.alternate.href`. |
| `csl` | `itemData` | Required. Pass through verbatim. |
| *(caller-supplied)* | `locator`, `label`, `prefix`, `suffix`, `suppressAuthor` | Optional. |
| `index`, `key`, `requested_key`, `status`, `select_link`, `citation_key`, `item_type`, `title`, `warnings` | *(drop)* | Omit all extra fields. |

## 3. Deduplicate at the target location

Call `word_zotero_inspect` before inserting:

- **Citations**: check only whether a citation field already sits at the **target location** (for example, from an earlier attempt or retry). Citing the same `uri` in another paragraph or section is normal and must not be blocked.
- **Bibliography**: check whether a bibliography field already exists before calling `word_zotero_insert_bibliography`; do not insert a second one unless requested.

## 4. Batch refresh and read back

- For several consecutive insertions, pass `refresh: false` on earlier calls and `refresh: true` on the final call (or call `word_zotero_refresh` once at the end).
- Follow with `word_zotero_inspect` to read back the landed citation/bibliography text and `uris` before reporting completion (and before retrying any uncertain write).
