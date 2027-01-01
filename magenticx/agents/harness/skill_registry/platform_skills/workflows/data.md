# Data between steps

## Paths
`{{nodes.<id>.output.<field>}}`. What a step brought back sits one level down: `body` for `fetch`, `result` for `tool` and `code`, `text` or `data` for `llm`, `text` for `agent`. Items of a list are numbers from 0: `{{nodes.read.output.body.items.0.title}}`.

- A value that is **only** a placeholder keeps its kind: a list stays a list. Inside other text it becomes text.
- There is no calculation, no filter and no default inside the braces, and no placeholder inside a placeholder. Use `code`.
- A path that is not there fails the step.

## A step that may not have run
Validation cannot see this, and it is the most common failure of a valid workflow. These have no output to read:
- a step on the branch that was not taken, read after the branches met;
- a step in a loop that made no pass;
- a field of a step that failed with `"on_error": "continue"`.

The fix: on each branch, a `set` step writes the same variable, and the step after them reads `{{state.<name>}}`. A variable nobody wrote is null, and reading it never fails. `patterns/route.md` does this.

## Sizes
| Where | Most |
| --- | --- |
| A prompt with its placeholders filled in | 20,000 characters |
| Data added by `context` | 64 KiB |
| `inputs` of a `code` step | 64 KiB |
| The question of an `approval` | 2,000 characters; put long text in `payload` |

So give a long text to a model with `context`, not with a placeholder. More than 64 KiB cannot go to a `code` step or a model at all: ask the source for less, with its own parameters (`limit`, `per_page`, `fields`, a start date), or read one part of the answer by its path.

## Dates
No placeholder gives today's date. Take the time the run started from the trigger and let `code` make what you need, in the user's zone. This reads what happened yesterday:

```json
[
  {"op": "set_meta", "name": "Yesterday's strong earthquakes", "description": "Lists the strong earthquakes of the day before."},
  {"op": "add_node", "id": "start", "kind": "trigger.schedule", "label": "Every morning", "config": {"schedule_kind": "cron", "schedule_spec": {"cron_expr": "0 7 * * *"}, "timezone": "Europe/Athens"}},
  {"op": "add_node", "id": "dates", "kind": "code", "label": "Work out yesterday's date", "after": "start", "config": {
    "code": "import json\nfrom datetime import datetime, timedelta\nfrom zoneinfo import ZoneInfo\n\ndata = json.load(open('/conversation/input/input.json'))\nnow = datetime.fromisoformat(data['fired_at']).astimezone(ZoneInfo('Europe/Athens'))\nprint(json.dumps({'today': now.date().isoformat(), 'yesterday': (now.date() - timedelta(days=1)).isoformat()}))",
    "inputs": {"fired_at": "{{nodes.start.output.firedAt}}"}, "context": {"mode": "none"}}},
  {"op": "add_node", "id": "read", "kind": "fetch", "label": "Get the earthquakes", "after": "dates", "config": {
    "url": "https://earthquake.usgs.gov/fdsnws/event/1/query", "response_type": "json",
    "query": {"format": "geojson", "minmagnitude": 5, "limit": 50, "starttime": "{{nodes.dates.output.result.yesterday}}", "endtime": "{{nodes.dates.output.result.today}}"}}},
  {"op": "update_node", "id": "read", "settings_patch": {"retry": {"enabled": true, "max_attempts": 3, "backoff_seconds": 10}}},
  {"op": "add_node", "id": "done", "kind": "end", "label": "Keep the list", "after": "read", "config": {"outputs": {"day": "{{nodes.dates.output.result.yesterday}}", "earthquakes": "{{nodes.read.output.body.features}}"}}}
]
```

Without a `code` step, give `{{nodes.start.output.firedAt}}` to an `llm` or `agent` step and say that it is the current time in UTC.

## Memory
- In one run: `set` writes `{{state.<name>}}`. Writing it again replaces it.
- Into the next run: name it in `keep` of **every** `end` step a run may finish at. It is saved only when a live run finishes. A failed run and a test save nothing, so write what was handled after the step that handled it.
- On the first run it is null. `{"path": "state.last", "op": "exists"}` says whether there is a value.
- In a loop, an `llm` step remembers its earlier passes. Set `"memory": "fresh"` when each pass is on its own.

## Two sources at once
Two connections from one step run side by side, and `join` waits for both. The step after it gets both results by itself, because its `context` is `previous`:

```json
[
  {"op": "set_meta", "name": "Morning check", "description": "Reads two sources and writes one short note."},
  {"op": "add_node", "id": "start", "kind": "trigger.manual", "label": "Start"},
  {"op": "add_node", "id": "service", "kind": "fetch", "label": "Get the service status", "after": "start", "config": {"url": "https://www.githubstatus.com/api/v2/summary.json", "response_type": "json"}},
  {"op": "add_node", "id": "holidays", "kind": "fetch", "label": "Get the public holidays", "after": "start", "config": {"url": "https://date.nager.at/api/v3/NextPublicHolidays/GR", "response_type": "json"}},
  {"op": "add_node", "id": "both", "kind": "join", "label": "Wait for both", "after": "service"},
  {"op": "connect", "source": "holidays", "target": "both"},
  {"op": "add_node", "id": "write", "kind": "llm", "label": "Write the note", "after": "both", "config": {"prompt": "Write two sentences: is GitHub working normally, and when is the next public holiday in Greece. Use only the data below."}},
  {"op": "add_node", "id": "done", "kind": "end", "label": "Keep the note", "after": "write", "config": {"outputs": {"note": "{{nodes.write.output.text}}"}}}
]
```

To read one path by hand: `{{nodes.both.output.holidays.body}}`. For an `llm` or `agent` step at the end of a path it is the answer itself: `{{nodes.both.output.<id>}}`.
