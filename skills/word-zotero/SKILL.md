---
name: word-zotero
description: Bridge ztc cite output to native Word Zotero citations via word_zotero_* tools. Load together with the word and ztc skills whenever inserting, updating, refreshing, or verifying Zotero citations in a connected Word document.
---

# Word + Zotero bridge (`ztc cite` → `word_zotero_*`)

Load both the `word` and `ztc` skills first. This skill covers only the handoff between them; `word` owns Word prerequisites, field semantics, positioning, async refresh, and retry safety, while `ztc` owns CLI usage, exit codes, and error contracts.

## 1. Collect citable entries (`ztc cite`)

Run `ztc cite KEY...` (1–50 keys per batch; input order and duplicate keys are preserved, so deduplicate keys intended for the same citation group).

- Pass only entries with `status === "ok"` into Word; never pass `status === "error"`.
- For `NOT_CITABLE` with `parent_key`:
  - Child `note` or `attachment`: re-run `ztc cite <parent_key>`.
  - `annotation`: `parent_key` is the **attachment** key, not the paper; resolve one more hop (`ztc cite <parent_key>` or `ztc item get <parent_key>`) to get the owning paper's key, then run `ztc cite <paper_key>`.
- Resolve recoverable child keys before inserting a multi-item citation group so you do not insert a partial group. Report any unresolved keys and reasons to the user.

## 2. Map fields (`ztc cite` → `word_zotero_insert_citation`)

The Word item schema forbids extra properties (`additionalProperties: false`):

| `ztc cite` `ok` field | Word `items[]` field | Rule |
|---|---|---|
| `uri` | `uri` | Required. Never use `links.alternate.href`. |
| `csl` | `itemData` | Required. Pass through verbatim. |
| *(caller-supplied)* | `locator`, `label`, `prefix`, `suffix`, `suppressAuthor` | Optional. |
| `index`, `key`, `status`, `select_link`, `citation_key`, `item_type`, `title`, `warnings` | *(drop)* | Omit all extra fields. |

## 3. Deduplicate at the target location

Call `word_zotero_inspect` before inserting:

- **Citations**: check only whether a citation field already sits at the **target location** (for example, from an earlier attempt or retry). Citing the same `uri` in another paragraph or section is normal and must not be blocked.
- **Bibliography**: check whether a bibliography field already exists before calling `word_zotero_insert_bibliography`; do not insert a second one unless requested.

## 4. Batch refresh and read back

- For several consecutive insertions, pass `refresh: false` on earlier calls and `refresh: true` on the final call (or call `word_zotero_refresh` once at the end).
- Follow with `word_zotero_inspect` to read back the landed citation/bibliography text and `uris` before reporting completion (and before retrying any uncertain write).
