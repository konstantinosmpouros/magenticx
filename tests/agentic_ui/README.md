# Agentic UI Tests

Repository-level frontend tests. Two suites live here, in two languages, because
they answer two different questions.

## `test_static_contracts.py` — pytest

Static assertions about the frontend↔bridge contract, made by reading the source
as text: route prefixes, CSRF on every mutating call, the attachment-preview
registry, upload MIME inference, and that the wire transformers still read the
snake_case aliases the bridge emits. These catch drift that type-checking cannot,
because the other side of the contract is a Python service.

```bash
python -m pytest tests/agentic_ui -q          # from the repo root
```

Two conventions keep these from breaking on unrelated changes:

- `read_module_source(SHARED_LIB, name)` reads a module whether it is a single
  file or a folder behind a barrel — `api`, `types` and `consts` are all folders.
- Assertions never pin a quote character. The source is Prettier-formatted, and a
  reformat must not be able to fail a contract test.

## `*.test.ts` — Vitest

Behavioural tests, in two kinds:

- **Pure logic**, in the default `node` environment: the run-timeline reducer, the
  wire→app transforms, storage, the workflow and agent rules, catalogue parity.
- **Components and hooks**, with React Testing Library in `happy-dom`. A file opts in
  with `// @vitest-environment happy-dom` on its first line.

```bash
cd magenticx/agentic_ui
npm run test            # once; `npx vitest run <name>` for one file
npm run test:watch      # watch mode
npm run test:coverage    # v8 coverage, scoped to the modules under test
```

Config is `magenticx/agentic_ui/vitest.config.ts` — deliberately separate from
`vite.config.ts` so the app build never loads the test toolchain. It points
`include` and `setupFiles` back at this folder and re-declares the `@/` alias,
which is what lets a test two directories up import `@/features/...`.

These files are also inside `tsconfig.app.json`'s `include`, so `npm run typecheck`
covers them. That is load-bearing for at least one test: `session.test.ts` asserts
that `isSessionValid` *narrows* its argument, which is a compile-time claim — it
would still pass at runtime if the predicate regressed to a plain `boolean`.

### Setup and helpers

| File | What it gives a test |
| --- | --- |
| `setup.ts` | Runs before every file: jest-dom matchers, the browser APIs happy-dom lacks, i18next in English with every catalogue bundled |
| `i18n-test-utils.tsx` | `renderWithI18n(ui, { language })`: render in another interface language |
| `templateField.ts` | Typing into the workflow builder's template fields |
| `workflowFixture.ts`, `fixtures/workflow-catalog*.json` | A workflow's later fields and the node catalogue |
| `fixtures/mcpServers.ts`, `fixtures/pluginsPage.tsx` | MCP servers, connectors and catalogue entries; the Plugins page rendered around them |
| `fixtures/canvas/`, `fixtures/agent-tree-cases.json` | Canvas documents; sub-agent trees the agents service checks the same way |

A package a test imports directly needs an alias in `vitest.config.ts` (and a path in
`tsconfig.app.json`): the tests sit above the package, so Node never finds its
`node_modules`.
