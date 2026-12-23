# Custom properties on cards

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
- Set an `id` when defining a property. If you omit it, run `wb apply` without `--summary` and read the generated id from `board.properties` in the output.
- An undefined property id or a value of the wrong type rejects the whole batch.
