# Labels on cards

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
- Set an `id` when defining a label. If you omit it, run `wb apply` without `--summary` and read the generated id from `board.labels` in the output.
- An undefined label id rejects the whole batch, also in `removeLabelIds`.
