import { DEFAULT_PORT } from '../server/daemon';
import {
  AnchorSideSchema,
  BorderStyleSchema,
  COLOR_TOKENS,
  ConnectorHeadSchema,
  ConnectorRoutingSchema,
  FillStyleSchema,
  FontSizeSchema,
  ShapeKindSchema,
  StrokeStyleSchema,
  StrokeWidthSchema,
  TextAlignSchema,
} from '../shared/index';

const OPERATIONS_HELP = `Operations (JSON):
  {"op":"upsert","element":{...}}                  create an element, or patch it if its id exists
  {"op":"update","id":"a","patch":{"text":"New"}}  change fields of an existing element
  {"op":"delete","id":"a"}                         also deletes attached connectors
  {"op":"layout","mode":"flow|grid","direction":"LR|TB","sectionId":"s","elementIds":["a"],"gap":48}
  {"op":"defineProperty","property":{"id":"effort","name":"Effort","type":"text|number"}}
                                                   add a custom property to the board, or rename it if its id exists
  {"op":"deleteProperty","id":"effort"}            also removes its value from every card
  {"op":"defineLabel","label":{"id":"bug","name":"Bug","color":"pink"}}
                                                   add a label to the board, or change its name and color if its id exists
  {"op":"deleteLabel","id":"bug"}                  also removes it from every card

Elements for "upsert":
  {"type":"sticky","text":"..."|[blocks],"fontSize":"${FontSizeSchema.options.join('|')}","textAlign":"${TextAlignSchema.options.join('|')}"}
  {"type":"shape","text":"..."|[blocks],"shape":"${ShapeKindSchema.options.join('|')}","fillStyle":"${FillStyleSchema.options.join('|')}","borderStyle":"${BorderStyleSchema.options.join('|')}","borderColor":"...|null","fontSize":"${FontSizeSchema.options.join('|')}","textAlign":"${TextAlignSchema.options.join('|')}"}
  {"type":"text","text":"..."|[blocks],"fontSize":"${FontSizeSchema.options.join('|')}","textAlign":"${TextAlignSchema.options.join('|')}"}
  {"type":"section","title":"..."}
  {"type":"connector","start":{"kind":"box","id":"a","side":"${AnchorSideSchema.options.join('|')}","offset":0.5}|{"kind":"point","x":0,"y":0},"end":{...},"waypoint":{"x":100,"y":50},"routing":"${ConnectorRoutingSchema.options.join('|')}","strokeStyle":"${StrokeStyleSchema.options.join('|')}","strokeWidth":"${StrokeWidthSchema.options.join('|')}"|1..8,"label":"...","startHead":"${ConnectorHeadSchema.options.join('|')}","endHead":"${ConnectorHeadSchema.options.join('|')}"}
  Box endpoints accept offset (0..1) only with side. Set waypoint to null to reset the bend.
  Optional on all:               id, color, sectionId, zIndex
  Optional on all but connector: x, y, width, height
  Optional on sticky and shape:  properties, labelIds
  Colors: ${COLOR_TOKENS.join(' ')}

Custom properties, for "upsert" and "update" on sticky and shape:
  "properties":{"effort":0,"reason":"...","score":null}
  Keys are property ids from "board.properties". Define a property before using it, also within a batch.
  Only the listed keys change. null clears a value. A missing key means unset, which is not 0.
  Values must match the type of the property, and that type cannot change.

Labels, any number per sticky or shape:
  "labelIds":["bug","urgent"]   for "upsert" and "update": replaces the card's labels. [] clears them
  "addLabelIds":["urgent"]      for "update": keeps the other labels
  "removeLabelIds":["bug"]      for "update": keeps the other labels
  Use label ids from "board.labels". Define a label before using it, also within a batch.
  labelIds cannot be combined with addLabelIds or removeLabelIds in one patch.

  Set your own "id" to refer to an element later, including later in the same batch.
  Omit x and y to place an element in free space, and width and height to fit its text.
  Coordinates are absolute board pixels, also inside a section.
  A batch applies completely or not at all.`;

const COMMAND_HELP: Record<string, string> = {
  serve: `wb serve [--port ${DEFAULT_PORT}] [--data-dir <dir>]
  Run the server in the foreground until Ctrl+C.
  If --port and WB_PORT are omitted and ${DEFAULT_PORT} is busy, falls back to the next free port.
  Prints {"url","dataDir","pid"}`,
  list: `wb list [--project <name> | --here]
  List boards, most recently updated first. --here filters by the current git repo (or cwd).
  Prints {"boards":[{"id","title","project","createdAt","updatedAt","elementCount"}],"focusedBoardId"}`,
  projects: `wb projects
  List all projects with board counts, most recently updated first.
  Prints {"projects":[{"project","boardCount","latestUpdatedAt"}],"unassignedCount"}`,
  create: `wb create --title <title> [--project <name> | --no-project] [--open]
  Create an empty board. Defaults --project to the current git repo (or cwd).
  Prints {"board","url"}`,
  get: `wb get <boardId>
wb get --focused
  Read a board and what the user has selected on it. --focused reads the board
  the user is looking at in the browser.
  Prints {"board":{"id","title","elements":{"<id>":{...}}},"selectedIds":[...]}`,
  apply: `wb apply <boardId> [--file <path> | --ops '<json>']
  Apply operations: [...] or {"operations":[...]}. Reads stdin without --file or --ops.
  Prints {"board","createdIds","deletedIds"}`,
  layout: `wb layout <boardId> --mode <flow|grid> [--direction <LR|TB>] [--section <id>] [--gap <n>]
  Arrange the top-level elements, or the children of --section. "flow" follows
  the connectors, left to right unless --direction is TB. "grid" ignores them.
  Prints {"board","createdIds","deletedIds"}`,
  delete: `wb delete <boardId>
  Delete a board permanently.
  Prints {"deleted":true,"id"}`,
  open: `wb open <boardId>
  Show a board in the browser.
  Prints {"url"}`,
  screenshot: `wb screenshot <boardId> [options]
wb screenshot --focused [options]
  Render a board (or a region of it) in headless Chrome/Chromium and save a PNG.
  Region flags (pick at most one; defaults to the whole board):
    --section <id>       a section and its children
    --ids <a,b,...>      specific element ids (connectors include their endpoints)
    --rect <x,y,w,h>     an explicit world-coordinate rectangle
    --selected           the user's current browser selection
  Output flags:
    --padding <n>        world-pixel margin around the region (default 40; 0 for --rect)
    --width <n>          viewport width in CSS pixels (64-4096)
    --height <n>         viewport height in CSS pixels (64-4096)
    --scale <n>          device scale factor (0.5-3, default 2)
    -o, --out <path>     output PNG path (defaults to a temp file)
    --chrome-path <path> path to Chrome/Chromium (or set WB_CHROME_PATH)
  Prints {"path","boardId","width","height","scale","region":{"x","y","width","height"}}`,
};

const GLOBAL_HELP = `Every command but "serve" starts a background server if none is running. It logs to
<data-dir>/server.log, including the pid to stop it with.
  --no-autostart  fail instead of starting a server
  WB_PORT         server port (default ${DEFAULT_PORT}; falls back to a free port when unset)
  WB_DATA_DIR     where boards are stored (default ~/.agent-whiteboard)
  WB_SERVER_URL   use the server at this URL and never start one
  WB_CHROME_PATH  Chrome/Chromium executable used by "wb screenshot"

Results are JSON on stdout. Errors are {"error":"..."} on stderr with exit code 1, or 2 for wrong usage.`;

export function mainHelp(): string {
  return `wb - draw on a local whiteboard that the user edits live in the browser

Commands:

${Object.values(COMMAND_HELP).join('\n\n')}

${OPERATIONS_HELP}

${GLOBAL_HELP}

Example:
  wb create --title "Login flow" --open
  wb apply <boardId> <<'JSON'
  [
    {"op":"upsert","element":{"type":"shape","id":"form","text":"Login form"}},
    {"op":"upsert","element":{"type":"shape","id":"ok","shape":"diamond","text":"Valid?"}},
    {"op":"upsert","element":{"type":"connector","start":{"kind":"box","id":"form"},"end":{"kind":"box","id":"ok"},"label":"submit"}},
    {"op":"layout","mode":"flow","direction":"LR"}
  ]
  JSON`;
}

export function commandHelp(command: string): string {
  const help = COMMAND_HELP[command] ?? '';
  return command === 'apply' ? `${help}\n\n${OPERATIONS_HELP}` : help;
}
