# Loop: the same work for each item

First ask whether you need it. One `llm` or `code` step can take a whole list at once. A loop is for a step that takes one item, such as an address or a tool with one id.

A `code` step picks the item of this pass and says whether there are more.

```json
[
  {"op": "set_meta", "name": "Holidays of several countries", "description": "Reads the next public holidays of each country and writes one overview."},
  {"op": "set_inputs", "inputs": [{"name": "countries", "type": "array", "default": ["GR", "IT", "FR"], "description": "Country codes, up to 20"}]},
  {"op": "add_node", "id": "start", "kind": "trigger.manual", "label": "Start with the countries"},
  {"op": "add_node", "id": "none", "kind": "condition", "label": "No countries?", "after": "start", "config": {"rules": [{"path": "input.countries", "op": "empty"}]}},
  {"op": "add_node", "id": "nothing", "kind": "end", "label": "Nothing to do", "after": "none", "branch": "true", "config": {"outputs": {"overview": "No countries were given."}}},
  {"op": "add_node", "id": "each", "kind": "loop", "label": "For each country", "after": "none", "branch": "false", "config": {"max_iterations": 20, "while": [{"path": "state.more", "op": "ne", "value": false}]}},
  {"op": "add_node", "id": "pick", "kind": "code", "label": "Take the next country", "after": "each", "branch": "continue", "config": {
    "code": "import json\n\ndata = json.load(open('/conversation/input/input.json'))\nitems, number = data['items'], data['pass']\nprint(json.dumps({'item': items[number - 1], 'more': number < len(items)}))",
    "inputs": {"items": "{{input.countries}}", "pass": "{{nodes.each.output.iteration}}"}, "context": {"mode": "none"}}},
  {"op": "add_node", "id": "read", "kind": "fetch", "label": "Get its holidays", "after": "pick", "config": {"url": "https://date.nager.at/api/v3/NextPublicHolidays/{{nodes.pick.output.result.item}}", "response_type": "json"}},
  {"op": "update_node", "id": "read", "settings_patch": {"retry": {"enabled": true, "max_attempts": 2, "backoff_seconds": 5}, "on_error": "continue"}},
  {"op": "add_node", "id": "next", "kind": "set", "label": "Are there more?", "after": "read", "config": {"values": {"more": "{{nodes.pick.output.result.more}}"}}},
  {"op": "connect", "source": "next", "target": "each"},
  {"op": "add_node", "id": "write", "kind": "llm", "label": "Write the overview", "after": "each", "branch": "done", "config": {
    "prompt": "For each country, give its next two public holidays with their dates. An entry that is null could not be read: say how many there were. Use only the data below.",
    "context": {"mode": "steps", "steps": ["read"]}}},
  {"op": "add_node", "id": "done", "kind": "end", "label": "Keep the overview", "after": "write", "config": {"outputs": {"overview": "{{nodes.write.output.text}}"}}}
]
```

- On the first pass `state.more` is null, which is not `false`, so the loop begins.
- After the loop, `{{nodes.read.outputs}}` has the result of every pass, and `context` with `steps` gives them all. `{{nodes.read.output}}` is only the last one.
- The condition before the loop is needed: with no pass, `read` has no result and the run would fail.
- `"on_error": "continue"` lets one bad item pass. Leave it out if the overview must be complete.
- At most 20 passes. For more items, let `pick` give a group of them in each pass, or say in `assumptions` that only the first 20 are done.
- A step in the loop that sends does it once for each item. If they asked to approve first, put one `approval` before the loop that shows the whole list, not one in each pass.
- **Pages**: no `pick` step. Give the number of the pass to the source, `"query": {"page": "{{nodes.each.output.iteration}}"}`. A `set` step saves `{"started": true, "next": "{{nodes.read.output.body.next}}"}`, and the loop has `"mode": "any"` with the rules `state.started` `empty` and `state.next` `exists`. This needs a source that always gives `next`, null on the last page.
