# Watch: tell the user only when something changed or broke

They asked to be told at once, so there is no `approval` before the message: say that in `assumptions`.

## Only when it changed
The last value is kept between runs. The first run only remembers.

```json
[
  {"op": "set_meta", "name": "Watch the GitHub status", "description": "Sends a message when the status of GitHub changes."},
  {"op": "add_node", "id": "start", "kind": "trigger.schedule", "label": "Again and again", "config": {"schedule_kind": "interval", "schedule_spec": {"interval_seconds": 900}, "missed": "skip"}},
  {"op": "add_node", "id": "read", "kind": "fetch", "label": "Get the status", "after": "start", "config": {"url": "https://www.githubstatus.com/api/v2/summary.json", "response_type": "json"}},
  {"op": "update_node", "id": "read", "settings_patch": {"retry": {"enabled": true, "max_attempts": 3, "backoff_seconds": 20}}},
  {"op": "add_node", "id": "changed", "kind": "condition", "label": "Changed since last time?", "after": "read", "config": {"mode": "all", "rules": [
    {"path": "state.last_status", "op": "exists"},
    {"path": "nodes.read.output.body.status.indicator", "op": "ne", "value": "{{state.last_status}}"}]}},
  {"op": "add_node", "id": "tell", "kind": "tool", "label": "Send me a message", "after": "changed", "branch": "true", "config": {"tool": {"source": "mcp", "name": "REPLACE_with_a_tool_from_workflow_options"}, "args": {"text": "GitHub: {{nodes.read.output.body.status.description}}"}}},
  {"op": "add_node", "id": "remember", "kind": "set", "label": "Remember the status", "after": "tell", "config": {"values": {"last_status": "{{nodes.read.output.body.status.indicator}}"}}},
  {"op": "connect", "source": "changed", "target": "remember", "branch": "false"},
  {"op": "add_node", "id": "done", "kind": "end", "label": "Done", "after": "remember", "config": {"outputs": {"status": "{{state.last_status}}"}, "keep": ["last_status"]}}
]
```

- `remember` comes after `tell`: if the message fails, the run fails, nothing is kept, and the next run tries again.
- For new items of a list, keep the list of their ids, and let a `code` step give back the items whose id is not in it, and the new list of ids. Keep only the newest 500 or so.
- For a page of text, keep a short part of it or a hash made in `code`, not the whole page.

## When no answer is the news
To see whether an address works, a failed request must not stop the run: it is the answer. `error_path` gives it a branch.

```json
[
  {"op": "set_meta", "name": "Is the site up", "description": "Sends a message when the site does not answer as it should."},
  {"op": "add_node", "id": "start", "kind": "trigger.schedule", "label": "Every few minutes", "config": {"schedule_kind": "interval", "schedule_spec": {"interval_seconds": 300}, "missed": "skip"}},
  {"op": "add_node", "id": "read", "kind": "fetch", "label": "Call the site", "after": "start", "config": {"url": "https://www.githubstatus.com/api/v2/status.json"}},
  {"op": "update_node", "id": "read", "settings_patch": {"retry": {"enabled": true, "max_attempts": 2, "backoff_seconds": 20}, "on_error": "error_path"}},
  {"op": "add_node", "id": "good", "kind": "condition", "label": "Answered well?", "after": "read", "config": {"rules": [{"path": "nodes.read.output.ok", "op": "eq", "value": true}]}},
  {"op": "add_node", "id": "fine", "kind": "end", "label": "All well", "after": "good", "branch": "true", "config": {"outputs": {"up": true}}},
  {"op": "add_node", "id": "bad_answer", "kind": "set", "label": "Note the wrong answer", "after": "good", "branch": "false", "config": {"values": {"reason": "it answered with status {{nodes.read.output.status}}"}}},
  {"op": "add_node", "id": "no_answer", "kind": "set", "label": "Note that nothing came", "after": "read", "branch": "error", "config": {"values": {"reason": "{{nodes.read.error.message}}"}}},
  {"op": "add_node", "id": "tell", "kind": "tool", "label": "Send me a message", "after": "bad_answer", "config": {"tool": {"source": "mcp", "name": "REPLACE_with_a_tool_from_workflow_options"}, "args": {"text": "The site has a problem: {{state.reason}}"}}},
  {"op": "connect", "source": "no_answer", "target": "tell"},
  {"op": "add_node", "id": "done", "kind": "end", "label": "Told", "after": "tell", "config": {"outputs": {"up": false, "reason": "{{state.reason}}"}}}
]
```

This one sends a message on every run while the site is down. To hear it once, keep the last state as in the first example.
