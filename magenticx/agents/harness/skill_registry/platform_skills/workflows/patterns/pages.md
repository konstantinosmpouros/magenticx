# Pages: read a source page by page and add it up

For a source that gives a part at a time and says whether there is a next one. Each pass adds its page to what the passes before it found.

```json
[
  {"op": "set_meta", "name": "Count the episodes", "description": "Reads every page of the list and counts what is on them."},
  {"op": "add_node", "id": "start", "kind": "trigger.manual", "label": "Start by hand"},
  {"op": "add_node", "id": "pages", "kind": "loop", "label": "Page by page", "after": "start", "config": {"max_iterations": 20, "mode": "any", "while": [{"path": "state.started", "op": "empty"}, {"path": "state.next", "op": "exists"}]}},
  {"op": "add_node", "id": "read", "kind": "fetch", "label": "Get one page", "after": "pages", "branch": "continue", "config": {"url": "https://rickandmortyapi.com/api/episode", "query": {"page": "{{nodes.pages.output.iteration}}"}, "response_type": "json"}},
  {"op": "update_node", "id": "read", "settings_patch": {"retry": {"enabled": true, "max_attempts": 3, "backoff_seconds": 5}}},
  {"op": "add_node", "id": "add", "kind": "code", "label": "Add this page", "after": "read", "config": {
    "code": "import json\n\ndata = json.load(open('/conversation/input/input.json'))\nprint(json.dumps({'total': (data['before'] or 0) + len(data['items'])}))",
    "inputs": {"items": "{{nodes.read.output.body.results}}", "before": "{{state.total}}"}, "context": {"mode": "none"}}},
  {"op": "add_node", "id": "save", "kind": "set", "label": "Is there a next page?", "after": "add", "config": {"values": {"started": true, "total": "{{nodes.add.output.result.total}}", "next": "{{nodes.read.output.body.info.next}}"}}},
  {"op": "connect", "source": "save", "target": "pages"},
  {"op": "add_node", "id": "done", "kind": "end", "label": "Keep the number", "after": "pages", "branch": "done", "config": {"outputs": {"total": "{{state.total}}", "left_out_from": "{{state.next}}"}}}
]
```

- **The loop goes on** while one of its two rules holds (`"mode": "any"`): `started` is still empty, so the first page is always read, or there is a `next`. `exists` is false for null, so it stops after the last page.
- **A `set` step replaces a value.** To add up, the `code` step gets the value from before (`state.total`, null on the first page) and gives the new one. To collect items instead, keep a list in the same way, with only the fields you need (64 KiB in all).
- `next` must be there on every page, null on the last. If the source says it in another way (`has_more`, `total_pages`), save that, and use a rule for it.
- At most 20 pages. When there were more, `left_out_from` is the next one: say it in the result, or ask the source for more items on a page.
- **No `code` in the list of step kinds?** Look for the number in the answer itself (`total`, `count`): one request is enough. Only without one, leave out `add` and put an `llm` step after `done` of the loop, with `"context": {"mode": "steps", "steps": ["read"]}`, which gets all pages. It may count wrong, so say that in `assumptions`.
