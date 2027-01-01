# A step for an agent

Use an `agent` step when the way to the result is not known in advance: search, read, search again. Get its id from `workflow_options`. It gives back text, so let an `llm` step turn that into fields when a later step needs them.

```json
[
  {"op": "set_meta", "name": "Open grants", "description": "An agent looks for grants that are open, and the result is kept in fields."},
  {"op": "set_inputs", "inputs": [{"name": "for_whom", "type": "string", "default": "small theatres in Greece", "description": "Who would apply"}]},
  {"op": "add_node", "id": "start", "kind": "trigger.schedule", "label": "On the 15th of every month", "config": {"schedule_kind": "cron", "schedule_spec": {"cron_expr": "30 10 15 * *"}, "timezone": "Europe/Athens"}},
  {"op": "add_node", "id": "search", "kind": "agent", "label": "Look for open grants", "after": "start", "config": {
    "agent_id": "REPLACE_with_an_id_from_workflow_options",
    "prompt": "Find grants that are open now for {{input.for_whom}}. It is now {{nodes.start.output.firedAt}} (UTC).\n\nGive at most five items. For each: one sentence on what it pays for, the last day to apply, and the address of the official page. Leave out what has closed, and anything without an official page. If there is nothing, answer exactly: nothing found.\n\nNobody can answer questions, so decide by yourself.",
    "context": {"mode": "none"}, "approval_mode": "ask_changes"}},
  {"op": "update_node", "id": "search", "settings_patch": {"timeout_seconds": 900}},
  {"op": "add_node", "id": "fields", "kind": "llm", "label": "Sort the findings", "after": "search", "config": {
    "prompt": "Turn these findings into the fields. Change nothing and add nothing.\n\n{{nodes.search.output.text}}",
    "context": {"mode": "none"}, "output": "json",
    "json_schema": {"type": "object", "properties": {"found": {"type": "boolean", "description": "False when nothing was found"}, "items": {"type": "array", "items": {"type": "object", "properties": {"what": {"type": "string"}, "last_day": {"type": "string"}, "source": {"type": "string"}}, "required": ["what", "last_day", "source"], "additionalProperties": false}}}, "required": ["found", "items"], "additionalProperties": false}}},
  {"op": "add_node", "id": "done", "kind": "end", "label": "Keep the findings", "after": "fields", "config": {"outputs": {"found": "{{nodes.fields.output.data.found}}", "items": "{{nodes.fields.output.data.items}}"}}}
]
```

A good prompt for an agent step has all of these:
- the task and the period, with the time of the run, because it does not know it;
- how much, in which form, in which language;
- what counts as a source, and what to leave out;
- what to answer when there is nothing;
- that nobody will answer questions.

Leave `approval_mode` at `ask_changes`, unless the user said that it may act without asking. An agent that only reads then never stops the run. A test lasts 60 seconds, so a long agent step may not finish in one: say that it was not tested.
