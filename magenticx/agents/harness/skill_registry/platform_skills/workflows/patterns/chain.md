# Chain: start when another workflow ends

Use it when the first workflow is useful by itself, or when several should follow it. Otherwise add the steps to the first one. Build and finish the first, then find its id with `workflow_read`.

```json
[
  {"op": "set_meta", "name": "Shorten the list of grants", "description": "Runs after the search for grants and makes a short version of it."},
  {"op": "add_node", "id": "start", "kind": "trigger.workflow", "label": "After the search for grants", "config": {"workflow_id": "REPLACE_with_another_workflow_id", "on": "succeeded"}},
  {"op": "add_node", "id": "got", "kind": "condition", "label": "Is there a result?", "after": "start", "config": {"rules": [{"path": "nodes.start.output.source.output", "op": "exists"}]}},
  {"op": "add_node", "id": "nothing", "kind": "end", "label": "Nothing to shorten", "after": "got", "branch": "false"},
  {"op": "add_node", "id": "write", "kind": "llm", "label": "Write the short version", "after": "got", "branch": "true", "config": {
    "prompt": "Write three sentences for a busy reader from this result. Use only what is in it.\n\n{{nodes.start.output.source.output}}", "context": {"mode": "none"}}},
  {"op": "add_node", "id": "done", "kind": "end", "label": "Keep the short version", "after": "write", "config": {"outputs": {"short": "{{nodes.write.output.text}}"}}}
]
```

- `source.output` is what the `end` step of the first one gives, by the names in its `outputs`: `{{nodes.start.output.source.output.items}}`. Renaming an output there breaks this one.
- It is null when the result is over 64 KiB, and when someone starts this workflow by hand. That is why the condition is there.
- `"on": "failed"` makes a workflow that reports failures. Read `source.status` and `source.runId`; there is usually no `output`.
- Only live runs start it, not tests. A chain is at most 10 workflows long and never comes back to itself, and at most 5 workflows may follow one.
- To hand over something large, or to work on it again later, save it in a connected service and pass its id.
