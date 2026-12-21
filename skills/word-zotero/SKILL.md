---
name: word-zotero
description: Insert, update, style, refresh, and verify native Zotero citations and bibliographies in a connected Word document using citation data from ztc cite. Use whenever a task bridges a local Zotero library (ztc) to live Word document citations via word_zotero_* tools.
---

# Word + Zotero citations (`ztc cite` → `word_zotero_*`)

Orchestrate citation data from `ztc cite` into native Word Zotero fields using `word_zotero_*` tools. Do not write plain-text citations or hand-made field codes; the Add/Edit Citation picker is not automated.

## Prerequisites

1. Local Zotero 10+ is running with the official Word template loaded (`ztc doctor` if unreachable).
2. The target Word document is open in the connected Word pane and **saved**. If several panes are connected, call `word_list_documents`, then `word_select_document` with the chosen `sessionId`.
3. Only body Field citations are supported (footnote, endnote, and Bookmark citation insertion are unsupported).

## 1. Fetch citation data with `ztc cite`

Find bibliographic item keys first if needed (e.g. `ztc search "..."` or DOI lookup), then fetch 1–50 keys per batch:

```sh
ztc cite KEY1 KEY2
# Optional for large batches:
ztc cite KEY1 KEY2 --output citations.json
```

`ztc cite` preserves input order and duplicate keys. Deduplicate keys intended for the same citation group before inserting.

Handle exit codes and per-entry outcomes before calling Word:

- **Exit `0`**: every entry in `items[]` has `status: "ok"`.
- **Exit `1` with JSON on stdout (or `--output PATH`)**: partial or all-entry failure; inspect each entry's `status`.
- **Exit `1` with `{"error": {...}}` on stderr**: runtime, connectivity, or validation error (for example, Zotero unreachable, >50 keys, or invalid key format). Resolve before continuing.
- **Exit `2` with `{"error": {"code": "INVALID_ARGUMENT", ...}}` on stderr**: CLI usage error.
- If `--output PATH` cannot be written, `ztc` still prints the computed JSON to stdout, writes an error to stderr, and exits `1`.

Never pass any entry with `status === "error"` into Word:

| Condition | Action |
|---|---|
| `NOT_CITABLE` on child `note` or `attachment` (`parent_key` present) | Re-run `ztc cite <parent_key>` for the owning bibliographic item. |
| `NOT_CITABLE` on `annotation` (`parent_key` present) | `parent_key` is the **attachment** key, not the paper. Re-run `ztc cite <parent_key>` (or `ztc item get <parent_key>`) to get the paper's parent key, then run `ztc cite <paper_key>`. |
| `NOT_CITABLE` without `parent_key` (or empty) | Standalone note/attachment/annotation; cannot be cited. Report to the user. |
| `NOT_FOUND` | Key is missing or not an item key (e.g., a collection key). Verify the key; never fabricate metadata. |
| `CITATION_DATA_INVALID` | Missing/invalid CSL-JSON or unsupported library metadata from Zotero. Report the error; do not patch CSL manually. |
| `warnings[]` contains `DUPLICATE_CITATION_KEY` | Batch-scoped collision warning for Pandoc/LaTeX keys. Word uses `uri`, so it does not block insertion, but confirm the chosen item matches the intended paper before inserting. |

For multi-item citation groups, resolve recoverable child keys **before** calling `word_zotero_insert_citation` so you do not insert a partial group that later needs rework. If some keys remain unresolvable, tell the user which keys failed and why.

## 2. Map `ztc cite` entries to `word_zotero_insert_citation`

The Word citation item schema sets `additionalProperties: false` and requires `uri` and `itemData`.

| `ztc cite` field (`status === "ok"`) | Word `items[]` field | Rule |
|---|---|---|
| `uri` | `uri` | Required. Must start with `http://zotero.org/users/` or `http://zotero.org/groups/`. Never use `links.alternate.href`. |
| `csl` | `itemData` | Required. Pass through verbatim. Never invent fields, rewrite `csl.id`, or guess local `itemID`/`libraryID`. |
| *(caller-supplied)* | `locator`, `label`, `prefix`, `suffix`, `suppressAuthor` | Optional citation modifiers. |
| `index`, `key`, `status`, `select_link`, `citation_key`, `item_type`, `title`, `warnings` | *(omit)* | Drop all extra fields or schema validation fails. |

Minimal mapped item:

```json
{
  "uri": "http://zotero.org/users/123/items/ABCD1234",
  "itemData": { "...": "verbatim entry.csl" }
}
```

## 3. Inspect and prevent duplicates

Always call `word_zotero_inspect` before inserting or retrying:

1. Check `preferences`: a document without Zotero preferences requires `style_id` on its first `word_zotero_insert_citation` (confirm the CSL style ID if the user did not specify one). Existing preferences are preserved.
2. Check `fields` (`kind`, `text`, `start`, and `citationID`/`uris` for citations):
   - Check the target location for an existing field with the intended URIs and locators before retrying. Citing the same source elsewhere in the document is valid.
   - Before calling `word_zotero_insert_bibliography`, check whether a bibliography field already exists. Do not insert a second bibliography unless the user explicitly asks for it.
3. Choose an unambiguous `anchor_text` and `position` (`before`, `after`, `replace`, `end`, `selection`). Read the surrounding paragraph first if the anchor might repeat.

## 4. Insert, style, refresh, and verify

1. Insert citations with `word_zotero_insert_citation` using the mapped `items[]`, `anchor_text`, `position`, `style_id` (when needed), and optional `refresh` (defaults to `true`).
   - When inserting several citations consecutively, you may pass `refresh: false` on earlier insertions and finish with `refresh: true` (or `word_zotero_refresh`).
2. Insert a bibliography with `word_zotero_insert_bibliography` (same positioning options; `refresh` defaults to `true`).
3. Change document style with `word_zotero_set_style` (`style_id`, optional `refresh` defaulting to `true`).
4. Re-render existing fields with `word_zotero_refresh`.

Verify every change:

- `refreshTriggered: true` means Zotero's official macro was dispatched asynchronously, **not** that formatting finished.
- `pendingFormatting` detects only blank or placeholder results, **not** completion of a style update.
- Call `word_zotero_inspect` to confirm the expected formatted citation/bibliography text and `uris`.
- After a timeout, transport error, or uncertain write, **never retry blindly** (writes are never automatically replayed). Call `word_zotero_inspect` first to determine whether the field landed, then perform only what is still missing.
- When visual layout or pagination matters, locate and inspect the affected pages with Word's page tools (`word_find_page` / `word_render_page`).
