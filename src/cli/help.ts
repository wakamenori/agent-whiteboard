import { DEFAULT_DATA_DIR_NAME, DEFAULT_PORT } from '../server/daemon';
import {
  AnchorSideSchema,
  BorderStyleSchema,
  COLOR_TOKENS,
  ConnectorHeadSchema,
  ConnectorRoutingSchema,
  FillStyleSchema,
  FontSizeSchema,
  PropertyTypeSchema,
  ShapeKindSchema,
  StrokeStyleSchema,
  StrokeWidthSchema,
  TextAlignSchema,
} from '../shared/index';

const OPERATIONS_HELP = `Operations (JSON):
  {"op":"upsert","element":{...}}                  create an element, or patch it if its id exists
  {"op":"update","id":"a","patch":{"text":"New"}}  change fields of an existing element
  {"op":"delete","id":"a"}                         also deletes attached connectors
  {"op":"layout","mode":"flow|grid","direction":"LR|TB","sectionId":"s","elementIds":["a"],"gap":48,"columns":1}
  {"op":"defineProperty","property":{"id":"effort","name":"Effort","type":"${PropertyTypeSchema.options.join('|')}"}}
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
  {"type":"image","assetId":"...","naturalWidth":800,"naturalHeight":600,"alt":"..."}
  {"type":"connector","start":{"kind":"box","id":"a","side":"${AnchorSideSchema.options.join('|')}","offset":0.5}|{"kind":"point","x":0,"y":0},"end":{...},"waypoint":{"x":100,"y":50},"routing":"${ConnectorRoutingSchema.options.join('|')}","strokeStyle":"${StrokeStyleSchema.options.join('|')}","strokeWidth":"${StrokeWidthSchema.options.join('|')}"|1..8,"label":"...","startHead":"${ConnectorHeadSchema.options.join('|')}","endHead":"${ConnectorHeadSchema.options.join('|')}"}
  Box endpoints accept offset (0..1) only with side, measured from the left or top.
  For elbow routing, waypoint can also be {"axis":"x","values":[100,50]}.
  Values position successive interior segments, alternating x (vertical) and y (horizontal), starting on axis.
  Set waypoint, borderColor or sectionId to null to clear that field.
  Optional on all:               id, sectionId, zIndex
  Optional on all but image:     color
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
  list: `wb list [--project <name> | --here] [--summary]
  List boards, most recently updated first. --here filters by the current git repo (or cwd).
  Prints {"boards":[{"id","title","project","createdAt","updatedAt","elementCount"}],"focusedBoardId"}
  --summary omits timestamps and prints compact JSON.`,
  projects: `wb projects
  List all projects with board counts, most recently updated first.
  Prints {"projects":[{"project","boardCount","latestUpdatedAt"}],"unassignedCount"}`,
  create: `wb create --title <title> [--project <name> | --no-project] [--open]
  Create an empty board. Defaults --project to the current git repo (or cwd).
  Prints {"board","url"}`,
  get: `wb get <boardId> [options]
wb get --focused [options]
  Without options, prints the complete {"board","selectedIds"}.
  Pick one filter and one view at most. Options print compact JSON.
  --ids a,b     only these IDs. Missing IDs fail with missingIds on stderr.
  --selected    only selected elements. An empty selection is an error.
  --section ID  include the section and all descendants.
  Only --section expands sections. selectedIds is limited to returned elements.
  --summary     keep type, parent, bounds, plain text, titles, image assets, connector endpoints and labels.
  --text-only   map IDs to text, section titles, connector labels or image alt (empty when absent).
  Whole-board alternatives, used alone:
  --outline     section IDs, titles, parents and descendant counts. count includes all
                elements, outside counts non-sections without a parent.
  --diff FILE   compare with a saved full wb get for this board. Prints added and
                updated elements by ID, deletedIds, selectedIds, boardId, revision
                and replacement metadata when changed. Leaves FILE untouched.`,
  search: `wb search <keyword> [--board <boardId>] [--section <id>]
  Search text, section titles, connector labels and image alt on the focused or specified board.
  Matches literal substrings after Unicode NFKC normalization and lowercasing.
  Prints board.elements keyed by matching ID with type, parent and text, plus selectedIds.`,
  apply: `wb apply <boardId> [--dry-run] [--summary] [--compact] [--file <path> | --ops '<json>']
  Apply operations: [...] or {"operations":[...]}. Reads stdin without --file or --ops.
  Prints {"board","createdIds","deletedIds"} with warnings when present
  (TEXT_OVERFLOW, OVERLAP, OUTSIDE_SECTION, CONNECTOR_CROSSING, LABEL_OVERLAP).
  --dry-run validates and computes diagnostics locally without saving the board.
  --summary prints only {"createdIds","deletedIds","warnings"} as compact JSON
  (with --dry-run, also includes "dryRun":true and resolved "bounds" for touched boxes).
  All three arrays are present even when empty.
  --compact also accepts these arrays mixed with ordinary operations in a batch:
    ["sticky"|"shape"|"text"|"section",id,textOrTitle]
    ["connector",id,startBoxId,endBoxId]
    ["update",id,patch]
    ["delete",id]
  The first two forms upsert (sticky/shape/text accept plain string or RichText blocks).
  Append an optional object of additional element fields, e.g. [["sticky","a","Idea",{"x":20,"y":10}]].
  For connectors, extras may merge port fields via {"start":{"side":"right","offset":0.5},"end":{"side":"left"}}. Do not repeat other fields.`,
  layout: `wb layout <boardId> --mode <flow|grid> [--direction <LR|TB>] [--section <id>] [--gap <n>] [--columns <n>] [--summary]
  Arrange the top-level elements, or the children of --section. "flow" follows
  the connectors, left to right unless --direction is TB. "grid" ignores them
  (set --columns 1 for a vertical stack, or N for an N-column table/row).
  Prints {"board","createdIds","deletedIds"}.
  --summary prints only {"boardId","revision","elementCount"} as compact JSON.`,
  upload: `wb upload <filePath>
  Upload a local PNG, JPEG, WebP or GIF image to the server asset store.
  Prints {"assetId","mimeType","width","height","sizeBytes","url"}`,
  image: `wb image <boardId> <filePath> [--id <id>] [--x <n>] [--y <n>] [--width <n>] [--height <n>] [--section <id>] [--alt <text>] [--summary]
  Upload a local image and place it on a board.
  Omit --width/--height to fit proportionally; omit --x/--y to place in free space.
  Prints {"board","createdIds","deletedIds","asset"}.
  --summary prints compact {"createdIds","deletedIds","assetId","width","height"}.`,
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
  WB_DATA_DIR     where boards are stored (default ~/${DEFAULT_DATA_DIR_NAME})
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
  wb apply <boardId> --summary <<'JSON'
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
