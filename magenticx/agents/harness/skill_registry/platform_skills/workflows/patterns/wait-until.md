# Wait until something is ready

Check, remember the state, pause, check again. The loop stops when it is ready or after `max_iterations`, and a `condition` after it says which of the two it was.

```json
[
  {"op": "set_meta", "name": "Wait for GitHub", "description": "Checks until GitHub works normally again, for ten minutes at most."},
  {"op": "add_node", "id": "start", "kind": "trigger.manual", "label": "Start"},
  {"op": "add_node", "id": "again", "kind": "loop", "label": "Check until it is ready", "after": "start", "config": {"max_iterations": 10, "while": [{"path": "state.status", "op": "ne", "value": "none"}]}},
  {"op": "add_node", "id": "read", "kind": "fetch", "label": "Get the status", "after": "again", "branch": "continue", "config": {"url": "https://www.githubstatus.com/api/v2/status.json", "response_type": "json"}},
  {"op": "update_node", "id": "read", "settings_patch": {"retry": {"enabled": true, "max_attempts": 3, "backoff_seconds": 10}}},
  {"op": "add_node", "id": "remember", "kind": "set", "label": "Remember the status", "after": "read", "config": {"values": {"status": "{{nodes.read.output.body.status.indicator}}"}}},
  {"op": "add_node", "id": "pause", "kind": "wait", "label": "Wait a minute", "after": "remember", "config": {"seconds": 60}},
  {"op": "connect", "source": "pause", "target": "again"},
  {"op": "add_node", "id": "ready", "kind": "condition", "label": "Is it ready?", "after": "again", "branch": "done", "config": {"rules": [{"path": "state.status", "op": "eq", "value": "none"}]}},
  {"op": "add_node", "id": "yes", "kind": "end", "label": "Ready", "after": "ready", "branch": "true", "config": {"outputs": {"ready": true}}},
  {"op": "add_node", "id": "no", "kind": "end", "label": "Gave up", "after": "ready", "branch": "false", "config": {"outputs": {"ready": false, "last_status": "{{state.status}}"}}}
]
```

- Passes times pause must stay well under 1 hour, the longest a run may last. For hours or days, use a schedule that checks once in each run (`watch.md`).
- If there is more than one end state ("done" or "failed"), add a rule for each: `while` with `"mode": "all"` goes on as long as it is none of them.
