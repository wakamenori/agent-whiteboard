---
name: agent-whiteboard
description: Create, read, and update FigJam-like local whiteboards via the `wb` CLI so the AI agent and user can co-edit diagrams, flows, and sticky notes in real time. Use when visualizing architecture, workflows, specs, or brainstorming instead of HTML/SVG, ASCII art, or Mermaid, or when the user asks to inspect or update a whiteboard.
---

# agent-whiteboard (`wb`)

Use `wb` to collaborate with the user on a local FigJam-like infinite canvas (default `http://127.0.0.1:43817`, automatically falling back to a free port if busy). Boards persist under `~/.agent-whiteboard/boards/` (v2 schema) and never touch the current repository.

## Core workflow

1. **Create or reuse a board.**
   - Check existing boards in this repo: `wb list --here` (or `wb projects` across all repos)
   - New topic: `wb create --title "<title>" --open` (`--project` defaults to the current git repo name; pass `--no-project` to omit)
   - Keep the returned `board.id` for the rest of the session. Always pass `<boardId>` explicitly so parallel sessions never collide.
   - User already has a board open and says "look at this board": `wb get --focused`
2. **Read board state and browser selection.**
   - `wb get <boardId>` returns `{ board, selectedIds }`.
   - When the user says "fix what I selected" or "expand this", read `selectedIds` first to see the exact element IDs highlighted in the browser.
3. **Draw with batch operations (`wb apply`).**
   - Pass a JSON array of operations (or `{ "operations": [...] }`) via stdin.
   - Always create nodes before connectors that reference them (`start` / `end` with `{ "kind": "box", "id": "..." }`). Free-point endpoints use `{ "kind": "point", "x": ..., "y": ... }`.
   - Prefer `layout` (`flow` or `grid`) over computing manual `x`/`y` coordinates so elements never overlap.
   - Omit `width`/`height` unless fixed dimensions are needed; the engine auto-sizes boxes for both Latin and Japanese text (passing `width` while omitting `height` auto-computes the height for that width). When an explicit `height` is too small for the text or labels, `wb apply` includes `warnings` (`TEXT_OVERFLOW` with `suggestedHeight`).
   - When updating a board the user already arranged by hand, use `upsert`/`update` on specific elements instead of re-running top-level `layout`.
4. **Visually inspect any region (`wb screenshot`).**
   - Capture the whole board, a section (`--section <id>`), specific elements (`--ids a,b`), the user's selection (`--selected`), or a world-coordinate rectangle (`--rect x,y,w,h`) as a PNG via headless Chrome/Chromium.
   - Read the returned `path` image to verify layout, overlaps, text wrapping, and connector routing; use `region` in the JSON response to zoom into a sub-rectangle if needed.

## Requests copied from the browser

The user can select elements, click **Ask agent**, and paste the copied request into your chat. It starts with a fixed board ID and element IDs:

```text
agent-whiteboard request: Summarize
Board ID: board_abc123
Element IDs (3): ["n1","n2","n3"]
```

- Read that board with `wb get <boardId>`, even if the user has switched boards since copying. Do not use `wb get --focused` or the current `selectedIds`, because they may point somewhere else now.
- Check that every listed ID is still in `board.elements`. If any is missing, stop, name the missing IDs, and change nothing.
- **Summarize**: write the summary in the board order of the listed elements and add it as one new `text` element with `wb apply <boardId>`. Leave the listed elements where they are.
- **Suggest labels**: propose labels in chat and wait. After the user agrees, define only the agreed labels with `defineLabel` and add them with `update` and `addLabelIds`.
- **Extend diagram**: add new elements and connectors with new IDs. Do not move, edit, or delete existing elements, and do not run a top-level `layout`.
- The user may have edited the request. Their wording wins over these defaults.
- The browser does not track the request. Reply with the IDs you created or changed.

## Commands

```bash
wb list [--project <name> | --here]
wb projects
wb create --title "<title>" [--project <name> | --no-project] [--open]
wb get <boardId>
wb get --focused
wb apply <boardId> [--file <path> | --ops '<json>']   # reads stdin if omitted
wb layout <boardId> --mode <flow|grid> [--direction <LR|TB>] [--section <id>] [--gap <n>]
wb open <boardId>
wb screenshot <boardId> [--section <id> | --ids <a,b> | --rect <x,y,w,h> | --selected] [--padding <n>] [--width <n>] [--height <n>] [--scale <n>] [-o <path>]
wb screenshot --focused [same options]
wb delete <boardId>
wb serve [--port 43817] [--data-dir <dir>]
```

`wb` auto-starts the local server if it is not running. All output is JSON on stdout (errors as JSON on stderr).

## Operation schema (v2)

Allowed `color` tokens:

- Light (pastel): `white`, `gray`, `red`, `orange`, `yellow`, `green`, `teal`, `blue`, `purple`, `pink`
- Bold (vivid): `black`, `gray-bold`, `red-bold`, `orange-bold`, `yellow-bold`, `green-bold`, `teal-bold`, `blue-bold`, `purple-bold`, `pink-bold`

- **Section**: `{ "op": "upsert", "element": { "id": "sec1", "type": "section", "title": "Overview", "color": "blue" } }`
- **Shape**: `{ "op": "upsert", "element": { "id": "n1", "type": "shape", "shape": "rectangle"|"rounded"|"ellipse"|"diamond", "text": "..."|[blocks], "color": "white", "fillStyle": "solid"|"soft"|"none", "borderStyle": "solid"|"dashed"|"none", "borderColor": "blue"|null, "textAlign": "left"|"center"|"right", "fontSize": "sm"|"md"|"lg"|"xl", "sectionId": "sec1" } }`
- **Sticky**: `{ "op": "upsert", "element": { "id": "s1", "type": "sticky", "text": "..."|[blocks], "color": "yellow", "textAlign": "left"|"center"|"right", "fontSize": "sm"|"md"|"lg"|"xl", "sectionId": "sec1" } }`
- **Text**: `{ "op": "upsert", "element": { "id": "t1", "type": "text", "text": "..."|[blocks], "fontSize": "sm"|"md"|"lg"|"xl", "textAlign": "left"|"center"|"right", "color": "gray" } }`
- **Connector geometry**: When a box endpoint specifies a side, an optional `offset` from 0 to 1 measures from the top or left of that side. Set `"waypoint": { "x": 100, "y": 50 }` to pin a bend, or `"waypoint": null` to restore automatic routing.
- **Connector**: `{ "op": "upsert", "element": { "id": "c1", "type": "connector", "start": { "kind": "box", "id": "n1", "side": "top"|"right"|"bottom"|"left" } | { "kind": "point", "x": 0, "y": 0 }, "end": { "kind": "box", "id": "n2" } | { "kind": "point", "x": 200, "y": 0 }, "routing": "curved"|"elbow"|"straight", "strokeStyle": "solid"|"dashed"|"dotted", "strokeWidth": "thin"|"thick"|1..8, "label": "optional", "startHead": "none"|"arrow"|"dot"|"diamond", "endHead": "none"|"arrow"|"dot"|"diamond", "color": "gray" } }`
  - A box endpoint can include an `offset` with its `side`. It runs from 0 to 1, left to right or top to bottom. Use a point endpoint for a free end.
  - Set `waypoint` to a board point such as `{"x":150,"y":240}` to route through it, or to null to clear it. Preserve existing ports and bends during unrelated edits.
- **Update**: `{ "op": "update", "id": "n1", "patch": { "text": "...", "color": "green", "borderColor": null } }` (`null` clears optional `borderColor` or `sectionId`)
- **Delete**: `{ "op": "delete", "id": "n1" }` (cascades to attached box-endpoint connectors)
- **Layout**: `{ "op": "layout", "mode": "flow"|"grid", "direction": "LR"|"TB", "sectionId": "sec1" }`
- **Define property**: `{ "op": "defineProperty", "property": { "id": "effort", "name": "Effort", "type": "text"|"number" } }` (renames the property if the id exists; its type cannot change)
- **Delete property**: `{ "op": "deleteProperty", "id": "effort" }` (also removes its value from every card)
- **Define label**: `{ "op": "defineLabel", "label": { "id": "bug", "name": "Bug", "color": "pink" } }` (changes the name and color if the id exists; cards keep the label)
- **Delete label**: `{ "op": "deleteLabel", "id": "bug" }` (also removes it from every card)

### RichText on cards and text elements

`sticky`, `shape`, and `text` accept `text` as either a plain `string` (normalized form for unformatted paragraphs separated by `\n`) or an array of block objects (`Block[]`):

- Each block is `{ "list"?: "bullet"|"ordered", "runs": [...] }`.
- Each run is a plain `string`, a soft line break `{ "br": true }`, or a styled run `{ "text": "...", "bold"?: true, "italic"?: true, "strike"?: true, "code"?: true, "href"?: "https://..." }`.
- `code: true` is exclusive and cannot be combined with `bold`, `italic`, `strike`, or `href`. Links must use `http://` or `https://`.

```json
[
  {
    "op": "upsert",
    "element": {
      "id": "spec",
      "type": "shape",
      "shape": "rounded",
      "color": "green",
      "fillStyle": "soft",
      "borderStyle": "none",
      "textAlign": "left",
      "text": [
        { "runs": [{ "text": "Release checklist", "bold": true }] },
        { "list": "bullet", "runs": ["Run ", { "text": "pnpm check", "code": true }] },
        {
          "list": "ordered",
          "runs": [
            "Inspect ",
            { "text": "docs", "href": "https://example.com/docs" },
            { "br": true },
            { "text": "Verify migration", "italic": true }
          ]
        }
      ]
    }
  }
]
```

### Custom properties on cards

Use properties to attach typed columns (estimates, scores, rationale) to `sticky` and `shape` elements instead of writing them into `text`. Definitions are in `board.properties`, which is absent until the first one is defined. Values are in each card's `properties`, keyed by property id.

```json
[
  { "op": "defineProperty", "property": { "id": "effort", "name": "Effort", "type": "number" } },
  { "op": "defineProperty", "property": { "id": "reason", "name": "Reason", "type": "text" } },
  {
    "op": "upsert",
    "element": {
      "id": "s1",
      "type": "sticky",
      "text": "Cache results",
      "properties": { "effort": 0.5, "reason": "Small change" }
    }
  },
  { "op": "update", "id": "s1", "patch": { "properties": { "effort": 0, "reason": null } } }
]
```

- Only the listed keys change. Other values, the text, and the position and size stay as they are.
- `null` clears a value. A missing key means unset, which is different from `0`, so never write `0` for an unknown number.
- Set an `id` when defining a property. Without one, read the generated id from `board.properties` in the output.
- An undefined property id or a value of the wrong type rejects the whole batch.

### Labels on cards

Use labels to categorize `sticky` and `shape` elements. A card can have any number of them. Definitions are in `board.labels`, which is absent until the first one is defined. Each card lists its labels in `labelIds`, which is absent when it has none.

```json
[
  { "op": "defineLabel", "label": { "id": "bug", "name": "Bug", "color": "pink" } },
  { "op": "defineLabel", "label": { "id": "urgent", "name": "Urgent", "color": "orange" } },
  {
    "op": "upsert",
    "element": {
      "id": "s1",
      "type": "sticky",
      "text": "Login fails",
      "labelIds": ["bug", "urgent"]
    }
  },
  { "op": "update", "id": "s1", "patch": { "addLabelIds": ["urgent"], "removeLabelIds": ["bug"] } }
]
```

- `addLabelIds` and `removeLabelIds` work in `update` only and keep the card's other labels. Prefer them on cards the user may have labeled.
- `labelIds` replaces the whole list, and `[]` clears it. It cannot be combined with the other two in one patch.
- Changing labels keeps the text, properties, position and size as they are.
- Set an `id` when defining a label. Without one, read the generated id from `board.labels` in the output.
- An undefined label id rejects the whole batch, also in `removeLabelIds`.

## Example

```bash
wb apply board_abc123 << 'EOF'
[
  { "op": "upsert", "element": { "id": "sec-auth", "type": "section", "title": "Auth flow", "color": "blue" } },
  { "op": "upsert", "element": { "id": "client", "type": "shape", "shape": "rounded", "text": "Client", "color": "white", "sectionId": "sec-auth" } },
  { "op": "upsert", "element": { "id": "api", "type": "shape", "shape": "rectangle", "text": "API Server", "color": "blue", "sectionId": "sec-auth" } },
  { "op": "upsert", "element": { "id": "note", "type": "sticky", "text": "Token refresh edge case", "color": "yellow", "sectionId": "sec-auth" } },
  { "op": "upsert", "element": { "id": "c1", "type": "connector", "start": { "kind": "box", "id": "client" }, "end": { "kind": "box", "id": "api" }, "label": "POST /login", "strokeWidth": "thick", "endHead": "arrow" } },
  { "op": "upsert", "element": { "id": "c2", "type": "connector", "start": { "kind": "box", "id": "api", "side": "bottom" }, "end": { "kind": "box", "id": "note", "side": "top" }, "routing": "elbow", "strokeStyle": "dashed", "endHead": "dot" } },
  { "op": "upsert", "element": { "id": "axis", "type": "connector", "start": { "kind": "point", "x": 0, "y": 400 }, "end": { "kind": "point", "x": 500, "y": 400 }, "routing": "straight", "endHead": "arrow" } },
  { "op": "layout", "mode": "flow", "direction": "LR", "sectionId": "sec-auth" }
]
EOF
```

## Notes

- If you put elements into multiple sections, run `layout` inside each section first, then run a top-level `layout` (`mode: "grid"` or `"flow"`) so sections do not overlap.
- Always share the exact board `url` returned by `wb create` or `wb open` (e.g. `http://127.0.0.1:43817/b/<boardId>`) with the user after creating or updating a board. Do not hardcode the port because the server may fall back to another free port.
