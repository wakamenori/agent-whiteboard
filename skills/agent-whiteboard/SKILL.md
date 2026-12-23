---
name: agent-whiteboard
description: Create, inspect, and co-edit local whiteboards with the wb CLI. Use for visualizing architecture, workflows and specs, brainstorming with sticky notes, and handling requests copied from the board.
---

# Agent whiteboard

`wb` starts the server on demand and returns JSON. Errors go to stderr.

## Find and read

- Use `wb list --here --summary` in the repo or `wb projects` across repos. For a new topic, run `wb create --title "<title>" --open`. Keep `board.id` for subsequent calls.
- Use `wb get <boardId>` or `wb get --focused` with the narrowest useful flags. For “these”, check `--selected`. For known IDs use `--ids a,b`.
- Find IDs with `wb search "phrase" --board <boardId>` (defaults to the focused board). For a large board, use `--outline` on get, then `--section <id>` to include descendants.
- Add `--summary` for geometry and plain text or `--text-only` for ID → text. Omit both for styles, labels and properties. Use `--diff <file>` with a saved full, unfiltered get to check changes since that snapshot.

## Edit and verify

Send one atomic JSON batch to `wb apply <boardId>`. Prefer `--summary` for `createdIds`, `deletedIds` and `warnings`. Omit it for the updated board or generated label/property IDs. With `--compact`, mix shorthand and regular operations. Use fresh IDs for additions.

```bash
wb apply board_abc123 --summary --compact <<'EOF'
[
  ["shape","a","Client"],
  ["shape","b","API"],
  ["connector","ab","a","b",{"endHead":"arrow"}],
  {"op":"layout","mode":"flow"}
]
EOF
```

- On arranged boards, patch specific fields with `[["update","a",{"text":"Browser"}]]` using `--compact`. Preserve positions, ports and bends. Avoid top-level layout.
- Omit coordinates for free space and dimensions to fit text. Check `suggestedHeight` on `TEXT_OVERFLOW`.
- Use `wb layout <boardId> --mode flow --summary` for diagrams or `grid` for cards. Lay out new sections inside first with `--section <id>`.
- Place local images with `wb image <boardId> <file> [--alt "..."] --summary`, or run `wb upload <file>` first to batch image upserts in `wb apply`.
- Inspect the PNG at `path` from `wb screenshot <boardId>` with `--selected`, `--ids a,b` or `--section <id>`.
- Share the exact `url` from create or `wb open <boardId>` after edits. The port can change.

## Requests copied from the browser

```text
agent-whiteboard request: Summarize
Board ID: board_abc123
Element IDs (3): ["n1","n2","n3"]
```

Use the pasted board ID and `--ids` even if focus or selection changed. If IDs are missing, list `missingIds` and stop without edits.

- **Summarize** in board order. Add one new `text` element and preserve existing elements.
- **Suggest labels** in chat and wait for approval. Define only agreed labels and use `addLabelIds` to preserve existing labels.
- **Extend diagram** with fresh IDs and connectors. Leave existing elements unchanged and skip top-level layout.

Follow the user's edits to these defaults. Report IDs created or changed.

## Details on demand

Use `wb apply --help` for operations, fields and allowed values, `wb <command> --help` for flags, or `wb --help` for all commands. Read only the relevant example for [rich text and links](references/rich-text.md), [custom properties](references/properties.md) or [labels](references/labels.md).
