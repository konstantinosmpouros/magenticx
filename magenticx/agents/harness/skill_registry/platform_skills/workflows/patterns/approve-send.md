# Approve, then send

Only when they asked to see or approve it first: otherwise the step that sends comes right after the one that writes. The user sees exactly what will be sent. The step that sends reads the same fields that the approval showed.

```json
[
  {"op": "set_meta", "name": "Send a note to the team", "description": "Turns rough notes into a message and sends it after approval."},
  {"op": "set_inputs", "inputs": [{"name": "notes", "type": "string", "required": true, "description": "What the message should say, roughly"}]},
  {"op": "add_node", "id": "start", "kind": "trigger.manual", "label": "Start with notes"},
  {"op": "add_node", "id": "write", "kind": "llm", "label": "Write the message", "after": "start", "config": {
    "prompt": "Write a short, friendly message to the team from these notes. Add nothing that is not in them.\n\n{{input.notes}}",
    "context": {"mode": "none"}, "output": "json",
    "json_schema": {"type": "object", "properties": {"subject": {"type": "string", "description": "Up to eight words"}, "body": {"type": "string", "description": "The message, without the subject"}}, "required": ["subject", "body"], "additionalProperties": false}}},
  {"op": "add_node", "id": "ask", "kind": "approval", "label": "You approve the message", "after": "write", "config": {"message": "Send this message to the team?", "payload": {"subject": "{{nodes.write.output.data.subject}}", "message": "{{nodes.write.output.data.body}}"}}},
  {"op": "add_node", "id": "send", "kind": "tool", "label": "Send the message", "after": "ask", "branch": "approved", "config": {"tool": {"source": "mcp", "name": "REPLACE_with_a_tool_from_workflow_options"}, "args": {"title": "{{nodes.write.output.data.subject}}", "text": "{{nodes.write.output.data.body}}"}}},
  {"op": "add_node", "id": "sent", "kind": "end", "label": "Sent", "after": "send", "config": {"outputs": {"sent": true}}},
  {"op": "add_node", "id": "dropped", "kind": "end", "label": "Not sent", "after": "ask", "branch": "rejected", "config": {"outputs": {"sent": false, "why": "{{nodes.ask.output.comment}}"}}}
]
```

- Put long text in `payload`, not in `message`.
- No `retry` on `send`.
- A run waits for 24 hours and then fails, and the next times on the clock are skipped while it waits. For a workflow that runs often, tell the user.
- Mail that always asks (under `alwaysAsk` in `workflow_options`): an `agent` step sends it and pauses by itself. Leave out `ask`.

## A rejection that says what to change
The comment goes back to the model, up to three times. `write` remembers its earlier versions, because `memory` is `continue` unless you change it.

```json
[
  {"op": "set_meta", "name": "Send a note, with corrections", "description": "Writes a message, changes it as the user asks, and sends it after approval."},
  {"op": "set_inputs", "inputs": [{"name": "notes", "type": "string", "required": true, "description": "What the message should say, roughly"}]},
  {"op": "add_node", "id": "start", "kind": "trigger.manual", "label": "Start with notes"},
  {"op": "add_node", "id": "tries", "kind": "loop", "label": "Up to three versions", "after": "start", "config": {"max_iterations": 3}},
  {"op": "add_node", "id": "write", "kind": "llm", "label": "Write the message", "after": "tries", "branch": "continue", "config": {
    "prompt": "Write a short message to the team from the notes. Give only the message.\n\nNotes: {{input.notes}}\n\nWhat to change in your last version (empty the first time): {{state.change}}",
    "context": {"mode": "none"}}},
  {"op": "add_node", "id": "ask", "kind": "approval", "label": "You approve the message", "after": "write", "config": {"message": "Send this message? If not, say what to change.", "payload": {"message": "{{nodes.write.output.text}}"}}},
  {"op": "add_node", "id": "change", "kind": "set", "label": "Note what to change", "after": "ask", "branch": "rejected", "config": {"values": {"change": "{{nodes.ask.output.comment}}"}}},
  {"op": "connect", "source": "change", "target": "tries"},
  {"op": "add_node", "id": "send", "kind": "tool", "label": "Send the message", "after": "ask", "branch": "approved", "config": {"tool": {"source": "mcp", "name": "REPLACE_with_a_tool_from_workflow_options"}, "args": {"text": "{{nodes.write.output.text}}"}}},
  {"op": "add_node", "id": "sent", "kind": "end", "label": "Sent", "after": "send", "config": {"outputs": {"sent": true}}},
  {"op": "add_node", "id": "dropped", "kind": "end", "label": "Not sent", "after": "tries", "branch": "done", "config": {"outputs": {"sent": false}}}
]
```
