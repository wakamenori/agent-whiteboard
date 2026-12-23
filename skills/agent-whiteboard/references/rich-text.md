# Rich text on cards and text elements

`sticky`, `shape`, and `text` accept `text` as either a plain `string` (normalized form for unformatted paragraphs separated by `\n`) or an array of block objects (`Block[]`).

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
