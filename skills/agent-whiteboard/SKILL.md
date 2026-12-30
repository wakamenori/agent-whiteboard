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

## Design diagrams spatially

Use position, containment, alignment, and connectors to encode meaning—not just to avoid overlapping boxes.

- **Define spatial grammar before coordinates**: decide what left→right means (e.g. time, trust/deployment boundary, Read vs Write) and what top→bottom means (e.g. entry → auth → use case → domain → persistence).
- **Enclose real boundaries**: wrap everything sharing a process, DB, or trust boundary in one frame. Never place internal modules (ports, adapters, SSE endpoints) in an external service column.
- **Show isolation, prohibitions, and loops visually**:
  - Draw independent or mutually isolated modules as separate islands side by side—never list their names inside one merged bar.
  - Show forbidden dependencies with red dashed connectors labeled `×` rather than prose alone.
  - Close realtime/async feedback paths (SSE, webhooks, callbacks) with a return arrow back to their consumer.
- **Match structure to content** (avoid stacking full-width prose cards):
  - System / deployment topology → nested boundary frames + edge membranes (auth gate on top inner wall, ports/adapters on side inner wall aligned with external peers) + Read/Write lanes + isolated islands.
  - Workflows / retries / failure handling → horizontal phase chain + parallel outcome branches (success / failure / unknown).
  - Dependency & access rules → layered graph with solid allowed arrows and red dashed `×` forbidden shortcuts.
  - Matrices / comparisons / checklists → card grid or table.
- **`wb` layering idioms**: when a boundary needs dashed borders, custom border colors, or narrow sub-lanes (<480px), draw it as a `shape` with `"fillStyle": "soft"`, `"borderStyle": "dashed"|"solid"`, `"borderColor": "<color>-bold"`, **`"text": ""`**, and lower `zIndex`, with its title as a separate top-left `type: "text"` element (text on a large container shape vertically centers behind children). Layer `zIndex` cleanly: outer frames (`640`) → sub-lanes (`660`) → frame headers (`700`) → cards (`720`) → connectors (`780`). Use `section` for top-level chapters/boards that benefit from `--outline`, `--section` reads/screenshots, and auto-sizing around children.

## Edit and verify

Send one atomic JSON batch to `wb apply <boardId>`. Prefer `--summary` for `createdIds`, `deletedIds` and `warnings`. Add `--dry-run` to validate and inspect `warnings` plus resolved `bounds` (`x, y, width, height`) for touched boxes before writing. Omit `--summary` for the updated board or generated label/property IDs. With `--compact`, mix shorthand (plain text or RichText blocks; connectors accept `{"start":{"side":...,"offset":...},"end":{...}}` port overrides) and regular operations. Use fresh IDs for additions.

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

- **Separate macro placement from micro packing**:
  - Place macro boundaries, islands, banners, and return corridors explicitly so spatial meaning stays intact. Avoid top-level `layout` on arranged or multi-boundary boards.
  - Let `wb` compute micro geometry: set `width` when you want a column width (and always set explicit `width` on single-line `type: "text"` headers so they do not wrap unexpectedly), and **omit `height`** so boxes fit their text automatically (updating `width` alone also grows `height` as needed).
  - For vertical card stacks or table cells inside a region, use local `layout` with `elementIds` (or `sectionId`) and `"mode":"grid","columns":1` (stack) or `"columns":N` (table/row) rather than hand-summing every `y`.
- On arranged boards, patch specific fields with `[["update","a",{"text":"Browser"}]]` using `--compact`. Preserve positions, ports and bends. For full redesigns (e.g. archiving an old diagram and replacing it), do not reuse the old box coordinates as a text template—rebuild the spatial layout from scratch.
- Resolve `warnings` (`TEXT_OVERFLOW`, `OVERLAP`, `OUTSIDE_SECTION`, `CONNECTOR_CROSSING`, `LABEL_OVERLAP`) from `wb apply --summary` before taking a screenshot. Check `suggestedHeight` on `TEXT_OVERFLOW` and `bounds` from `--dry-run --summary` to size surrounding frames cleanly.
- Place local images with `wb image <boardId> <file> [--alt "..."] --summary`, or run `wb upload <file>` first to batch image upserts in `wb apply`.
- Inspect the PNG at `path` from `wb screenshot <boardId>` with `--selected`, `--ids a,b` or `--section <id>` as final visual verification. Reject and fix if any check fails:
  1. _Squint test_: blurring the text, does the geometry still convey boundaries, flow, and isolation—or does it look like an arbitrary grid or stacked prose cards?
  2. _Containment test_: is every component inside its true process/trust frame, with no internal pieces mixed into external columns?
  3. _Path & crossing test_: are return loops closed back to their consumer, and do zero connectors cross unrelated boxes or text headers?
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
