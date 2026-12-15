---
name: agent-whiteboard
description: Create, read, and update FigJam-like local whiteboards via the `wb` CLI so the AI agent and user can co-edit diagrams, flows, and sticky notes in real time. Use when visualizing architecture, workflows, specs, or brainstorming instead of HTML/SVG, ASCII art, or Mermaid, or when the user asks to inspect or update a whiteboard.
---

# agent-whiteboard (`wb`)

Use `wb` to collaborate with the user on a local FigJam-like infinite canvas (`http://127.0.0.1:4173`). Boards persist under `~/.agent-whiteboard/boards/` and never touch the current repository.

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
   - Always create nodes before connectors that reference them (`fromId`, `toId`).
   - Prefer `layout` (`flow` or `grid`) over computing manual `x`/`y` coordinates so elements never overlap.
   - Omit `width`/`height` unless fixed dimensions are needed; the engine auto-sizes boxes for both Latin and Japanese text.
   - When updating a board the user already arranged by hand, use `upsert`/`update` on specific elements instead of re-running top-level `layout`.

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
wb delete <boardId>
wb serve [--port 4173] [--data-dir <dir>]
```

`wb` auto-starts the local server if it is not running. All output is JSON on stdout (errors as JSON on stderr).

## Operation schema

Allowed `color` tokens: `yellow`, `blue`, `green`, `pink`, `purple`, `orange`, `gray`, `white`.

- **Section**: `{ "op": "upsert", "element": { "id": "sec1", "type": "section", "title": "Overview", "color": "blue" } }`
- **Shape**: `{ "op": "upsert", "element": { "id": "n1", "type": "shape", "shape": "rectangle"|"rounded"|"ellipse"|"diamond", "text": "...", "color": "white", "sectionId": "sec1" } }`
- **Sticky**: `{ "op": "upsert", "element": { "id": "s1", "type": "sticky", "text": "...", "color": "yellow", "sectionId": "sec1" } }`
- **Text**: `{ "op": "upsert", "element": { "id": "t1", "type": "text", "text": "...", "fontSize": "sm"|"md"|"lg"|"xl", "color": "gray" } }`
- **Connector**: `{ "op": "upsert", "element": { "id": "c1", "type": "connector", "fromId": "n1", "toId": "n2", "label": "optional", "startHead": "none"|"arrow", "endHead": "arrow", "color": "gray" } }`
- **Update**: `{ "op": "update", "id": "n1", "patch": { "text": "...", "color": "green" } }`
- **Delete**: `{ "op": "delete", "id": "n1" }` (cascades to attached connectors)
- **Layout**: `{ "op": "layout", "mode": "flow"|"grid", "direction": "LR"|"TB", "sectionId": "sec1" }`

## Example

```bash
wb apply board_abc123 << 'EOF'
[
  { "op": "upsert", "element": { "id": "sec-auth", "type": "section", "title": "Auth flow", "color": "blue" } },
  { "op": "upsert", "element": { "id": "client", "type": "shape", "shape": "rounded", "text": "Client", "color": "white", "sectionId": "sec-auth" } },
  { "op": "upsert", "element": { "id": "api", "type": "shape", "shape": "rectangle", "text": "API Server", "color": "blue", "sectionId": "sec-auth" } },
  { "op": "upsert", "element": { "id": "note", "type": "sticky", "text": "Token refresh edge case", "color": "yellow", "sectionId": "sec-auth" } },
  { "op": "upsert", "element": { "id": "c1", "type": "connector", "fromId": "client", "toId": "api", "label": "POST /login", "endHead": "arrow" } },
  { "op": "upsert", "element": { "id": "c2", "type": "connector", "fromId": "api", "toId": "note", "endHead": "arrow" } },
  { "op": "layout", "mode": "flow", "direction": "LR", "sectionId": "sec-auth" }
]
EOF
```

## Notes

- If you put elements into multiple sections, run `layout` inside each section first, then run a top-level `layout` (`mode: "grid"` or `"flow"`) so sections do not overlap.
- Always share the board URL (`http://127.0.0.1:4173/b/<boardId>`) with the user after creating or updating a board.
