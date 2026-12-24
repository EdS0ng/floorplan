# architecture.json schema

`floorplan/architecture.json` describes the structure: systems, domains, modules, outside services, flows. How to choose them is in [choosing-boundaries.md](choosing-boundaries.md). Names and descriptions for individual files and routes go in `floorplan/descriptions/*.json` instead (see [writing-descriptions.md](writing-descriptions.md)). They're kept separate so parallel agents can write them without conflicts. `build.mjs` checks both against the scan and reports problems by field.

Contents: [Top level](#top-level) · [git](#git) · [lanes](#lanes) · [tests](#tests) · [declarations](#declarations) · [call links](#call-links) · [nodes](#nodes) · [lane, role and level](#lane-role-and-level) · [Assignment rules](#how-files-get-assigned) · [edges](#edges) · [annotations](#annotations) · [flows](#flows) · [Recent work](#recent-work) · [Change plans](#change-plans) · [Full example](#full-example)

## Top level

| field | type | required | meaning |
|---|---|---|---|
| `$schema` | `"floorplan/architecture@1"` | no | marker |
| `project` | object | yes | `name` (string, required), `summary` (1–3 sentences), `entrypoints` (file paths) |
| `git` | `"authored"` | no | which of the map's files git keeps. New maps set it. See [git](#git) |
| `lanes` | array | no | where the code runs, callers first. New maps declare it. It turns on `lane`, `role`, `level` and `tests`. See [lanes](#lanes) |
| `tests` | object | no | extra test file names: `{ "patterns": ["**/*.sample-data.ts"] }`. Only with `lanes`. See [tests](#tests) |
| `nodes` | array | yes | systems, domains, modules and outside services. See [nodes](#nodes) |
| `edges` | array | no | connections the scanner can't see |
| `annotations` | array | no | notes pinned to specific files |
| `flows` | array | no | guided walkthroughs through the board |
| `tour` | array | no | the "Start here" tour shown on first open: 3–8 stops `{ "node": "<node id or file path>", "title": "…", "note": "…" }`, in plain language, in the order a newcomer should see them. The first flow is appended automatically |
| `audience` | `"everyone"` \| `"developers"` | no | who names and descriptions are written for. Default `"everyone"`: plain language a non-technical owner understands (what it does for the business, in everyday words). `"developers"`: technical style for engineers |
| `include` | string[] | no | file categories to map. Default `["code"]`. Others: `config`, `docs`. The scan and the build list what's left out, by category, on their `NOT MAPPED` line |
| `ignore` | string[] | no | globs for files to leave off the board entirely (generated code, vendored libs, fixtures) |
| `editor` | string | no | the editor **Open in editor** opens. Default VS Code. A name (`vscode`, `vscode-insiders`, `vscodium`, `cursor`, `windsurf`, `zed`, `idea`, `phpstorm`) or a link with `{path}`, `{line}` and `{column}` in an editor's own scheme, like `"zed://file/{path}:{line}"`. Set it only when the user says which editor they use |

Keep every key you find when you change an existing file. Leaving `git` out of a map that is kept in git gets a warning at the next build ([git](#git)).

## git

`"git": "authored"` leaves the files people write for git to track: `architecture.json`, `custom-flows.json`, `health-dismissed.json`, and the JSON files in `descriptions/` and `plans/`, next to the folder's own `.gitignore`. Everything generated stays ignored, and so does `recent-work.json`. The build writes the `.gitignore`; it never commits anything.

- `"authored"` is the only value. Anything else is a build error: `git "all" must be "authored" (keep the files people write in git), or left out to keep the whole map folder out of git`.
- Without the key, the folder ignores itself and nothing in it reaches git.
- A map that is already in git stays there when the key goes missing. The build changes nothing in the folder's `.gitignore`, and its `GIT` line warns that the key is missing. Put the key back.
- To take a map out of git on purpose, do both: take the key out, and run `git rm -r --cached floorplan`. Then build again, and the folder ignores itself. Your files stay on disk. Once you commit that, git removes them from other clones at their next pull.
- It works with or without `lanes`.
- Leave it out of a blueprint: `plan.json` isn't one of the files git keeps, and the map can't be drawn without it.

## lanes

```json
"lanes": [
  { "id": "web", "label": "Storefront", "kind": "ui" },
  { "id": "api", "label": "Server", "kind": "service" },
  { "id": "shared", "label": "Shared code", "kind": "library" }
]
```

A lane is a place code runs. List them once, in order from callers to callees: a board of modules draws one column per lane, in this order.

| field | meaning |
|---|---|
| `id` | what a node's `lane` names. Unique; letters, digits, `_ - .` |
| `label` | the column's name on the board |
| `kind` | the kind of a node in this lane that has none of its own. Any node kind but `external` |

All three are required, and the list can't be empty (`lanes must be a non-empty array of { id, label, kind }`).

A map without `lanes` still builds, the older way: no levels, roles or columns, and tests are ordinary files. On such a map `lane`, `role`, `level` and `tests` are errors, e.g. `nodes[7] ("shop.orders") has lane and role, but architecture.json declares no "lanes".`

## tests

On a map with lanes a test file isn't a card. It belongs to the module it tests and is counted there ("3 tests"), and its links are kept off the boards.

These names are tests already: `*.test.*`, `*.spec.*`, anything in a folder called `test`, `tests`, `__tests__`, `spec`, `e2e` or ending in `Tests`, `test_*.py`, `*_test.py`, `conftest.py`, `*_test.go`, `*_spec.rb` and `*_test.rb`. `tests.patterns` adds the project's own names (sample data, mocks, stories), as globs. `tests.exclude` does the opposite: globs for files that are never tests, whatever else matches them. Use it for product code in a folder with a test-like name, such as an exam app's `src/app/tests/page.tsx`: `"tests": { "exclude": ["src/app/tests/**"] }`. An excluded file is an ordinary file, so a real test in that folder needs a narrower glob. `tests` takes no other keys.

Each test file gets its module by the first rule that applies:
1. **By glob.** A module's `paths` claim it. A glob always wins. A domain or system with no smaller parts counts as a module here.
2. **By sibling.** The module that owns the file it is named after, in the same folder: `pay.ts` for `pay.test.ts` or `pay.spec.ts`, `pay.py` for `test_pay.py` or `pay_test.py`, `pay.go` for `pay_test.go`, `pay.rb` for `pay_spec.rb`. For a file in `__tests__/`, also one folder up. When no file has the exact name, the last dotted part comes off until one fits: `rpc.live.test.ts` looks for `rpc.live.ts`, then for `rpc.ts`.
3. **By imports.** The module that owns most of the files it imports.
4. **By directory.** The module with the most code in the nearest folder.

The build reports how many went by each rule. Rules 3 and 4 are guesses, so it lists those files, up to 200, and so does `refresh.mjs`. A longer list says how many more there are: `build.mjs --check --json` has them all, in `tests.placements`. A guess by imports is marked `weak` when the module owns under half of the files the test imports (`by imports, weak: 3 of the 14 files it imports`, and `"weak": true` in the placement). Weak ones are listed first.

```
TESTS  3 of 3 test files placed (1 by glob, 2 by imports) · 3 links kept off the map
  shop-api/tests/orders.test.ts → shop.orders.server  (by imports: 1 of the 1 file it imports)
```

To move a test, name it in the `paths` of the right module.

When a folder's name alone made files tests, a line names the folder (up to 8, and all of them in `tests.folders` of `--json`), because product code may have been taken for tests. "Used by code" means that code which isn't a test imports them, which is a strong sign of that. A `__tests__` folder isn't named, and neither is a file whose own name or `tests.patterns` makes it a test:

```
  tests by folder name only: src/LabTests/ (4 files, used by code), tests/ (2 files). Is any of it product code? List it in "tests.exclude".
```

## declarations

On a map with lanes the build lists every declaration of a TypeScript, TSX or Python file, exported or not: functions, classes, methods, constants, types and test blocks. Other languages list their exports, as a map without lanes does. There is nothing to write for this in architecture.json.

The page shows them with technical detail on, where it showed the exports. `query.mjs show <file>` returns them as `declarations`, and `find` and `show` give each its `lines` and whether it is `exported`. `find` returns test blocks only with `--kind symbol`.

In `graph.json`, a file's `s` holds one row per declaration, in the order of the file:

```
[name, kind, line, default, doc, end, exported, sig, as?]
```

| slot | meaning |
|---|---|
| `name` | a method is `Class.method`, a test is `describe title > test title`, a default export without a name is `default`. A name never holds code: a test title that is worked out is `(computed)`, what a template puts in is `${…}`, and a method whose key is an expression is `Class.[…]`. Two rows can share a name (overloads) |
| `kind` | `function` `class` `method` `const` `type` `test` |
| `line`, `end` | first and last line. Rows can nest: a class holds its methods |
| `default` | 1 for the default export |
| `doc` | the comment above it. Only on an export |
| `exported` | 1 when code outside the file can reach it, else 0. In Python that is a function, class or type whose name starts with no `_`, and a variable only when `__all__` lists it |
| `sig` | hash of the signature, see below. Empty on every row of a copy to share (Export and `--artifact`), and on a name the file imports and exports again: it is declared elsewhere, its `kind` is `export` or `default`, and it comes after the declarations |
| `as` | a list of the names importers use, only when that is not just `name`: `["b"]` for `export { a as b }`, `["default"]` for a default export |

A signature is what a declaration offers to other code, without comments or layout, and never the value it is given:

| kind | what its signature covers |
|---|---|
| `function`, `method` | everything up to the body, so also the default values of parameters and the arguments of decorators |
| `class` | everything up to the body, and its fields that are not private: modifiers, name and written type. In Python: the fields with a type, and the names of an enum |
| `const` | its name, `const` or `let`, and its type when one is written. A default export of a value has nothing to compare |
| `type` | all of it |
| `test` | its title |

A file without declarations has rows of the first five slots, one per export. The id of a row is its place in the list, `s:<path>#<index>`, so it changes when the file does. Saved flows name a row as `sym:<path>#<name>`: the first of that name, or else the one importers call that.

`meta.leaves` says what was read: `version`, `files`, `count`, `tests` (test blocks), `exported`, `outside`, `skipped` (`[{ path, reason }]`: files that show their exports only, see below) and `partial` (paths of files with syntax the parser doesn't know, where a declaration may be missing). `outside` counts the lines of code in no declaration and no import, without test files. A few are normal: `void name;`, or an `export { … }` list. The build prints the same, and `--json` has it as `leaves`, with `outsideFiles`:

```
LEAVES  412 declarations in 58 files, 96 test blocks among them · 6 lines of code outside declarations and imports, tests not counted
```

A file is skipped for one of these reasons, and a map never fails for it:
- `too-large`, `unreadable`, `changed`: over the size limit of the scan, not readable, or edited since the scan.
- `outside-root`: a link to a file outside the project.
- `too-deep`, `too-many-angles`: left out as a precaution, because text with very many open brackets can break the parser. It counts over 1,000 brackets open at once, or over 2,000 `<` with no `>` or `;` after them. Brackets in strings, comments and regular expressions count too, so an ordinary file full of them can be left out.
- `too-many`, `too-many-in-all`: over 20,000 declarations in the file, or over 500,000 in the files up to it.
- `too-slow`, `too-much-memory`, `parser-failed`: the parser gave up.

## call links

On a map with lanes, `calls.mjs` finds which declaration uses which, for TypeScript and TSX. It has `scip-typescript` read the code, when that is on `PATH`, and saves the links in `floorplan/.cache/calls.json`. There is nothing to write for this in architecture.json.

A link starts at the innermost [declaration](#declarations) of any kind around the place where a name is used, test blocks included. It ends at the function, method or class with that name. Any use counts: a call, a component in JSX, a function passed on as a value, a class named as a type. Reading or setting an accessor links to its getter and its setter, both. A name imported from another package of the same repository has a link when the import leads to its source.

There is no link:

- to a property, a constant that holds no function, a type, or a declaration from itself;
- from code at the top level of a file, or in a test hook such as `beforeEach`: it is in no declaration;
- for `super(...)`, a method of an object literal, a call through an interface, or a method of a named class expression;
- to a default export without a name, or to any but the last name of `const { x, y } = make()`;
- to another package of the repository when the import leads to its built `.d.ts` files, or to a package outside it;
- when a name could mean more than one declaration: a static and an instance method with the same name in one class, or the same name in the same place of two packages without a `name`;
- from or to a file with a line separator (U+2028, U+2029) or a carriage return alone in it. TypeScript counts those as line ends, and Floorplan doesn't.

The page draws the links of a file on its board with technical detail on, and lists them in the side panel of a declaration as "Called from", "Calls" and "Called from tests". Lines from tests are not drawn. A board gets at most 100 lines for call links, between at most 40 declarations: the lines that stand for the most uses first. The page says how many declarations it left out for that. Where a call line and an import line join the same two cards, only the call line is drawn. The side panel says so when the links of a file may be incomplete.

`query.mjs show <declaration>` returns `callers` and `callees`, each with a `count`. When they are not known, both are left out and `callsMissing` says why:

| `callsMissing` | meaning |
|---|---|
| `unknown` | the file is one of `meta.calls.unknown`, below: some of its links may be missing until `calls.mjs` runs again |
| `none` | the file isn't TypeScript or TSX, so it has no call links |
| `off` | call links are off for the whole map: `meta.calls.why` says why |

A map without lanes has none of the three fields.

In `graph.json`, `calls` holds one row per link. It is not part of `links`, and is there only when call links are on:

```
[from path, from index, to path, to index, count]
```

An index is the place of the declaration in the file's `s`, so `s:<path>#<index>` is its id. `count` is how often the first uses the second.

`meta.calls` is `{ "on": false, "why": … }` without them. `why` is `none` (no calls.json), `no-typescript`, `version` (made by another version of floorplan) or `unreadable`. With them it has:

| key | meaning |
|---|---|
| `on`, `at` | `true`, and when the code was read |
| `indexer` | `{ name, version }` |
| `count`, `fromTests` | the links on the map, and how many of them start in a test file |
| `files` | the files that calls.json covers |
| `stale` | `{ files, links, projects }`: files that changed or went since then, the links left out for it, and how many `tsconfig.json` files changed |
| `notIndexed` | how many TypeScript files on the map calls.json doesn't cover |
| `unknown` | the paths, sorted, of the TypeScript and TSX files on the map whose links may be incomplete: a file that changed or isn't covered, and a file at either end of a link that was left out. For a declaration in one of them, no callers means that none are known. When a `tsconfig.json` changed, that is every file |

The build prints the same, and `--json` has it as `calls`, with the paths in `staleFiles`, `staleProjects` (folders) and `notIndexedFiles`:

```
CALLS  1,204 call links between declarations, 310 of them from test files · 2 files changed since, so 37 links left out, by a best guess at which ones still hold: run calls.mjs to make them exact
```

`calls.json` is `{ schema, at, leaves, indexer, projects, files, others, imports, unclear, links }`:

| key | meaning |
|---|---|
| `leaves` | the version of the declarations |
| `projects` | `[folder, hash of its tsconfig.json]` for each folder that was read |
| `files` | `[path, hash]` for each file the links come from, with the content it had then |
| `others` | `[path, hash]` for the TypeScript files on the map that the index lacks, and for other code that `files` import. The hash is `null` for a file that was edited while the indexer ran |
| `imports` | `[path, [paths]]`: what each of `files` imported |
| `unclear` | paths of files with a use left out because the name could mean more than one declaration |
| `links` | the rows above |

A build uses a link only when both of its files, and every `tsconfig.json`, still have the same hash. A link between two files that don't import each other directly goes through something in between, such as an `index.ts` that exports names again. It is used only when no file that the first one imports has changed. This is a best effort: a change further away can still leave a link that no longer holds, or one that is missing. Running `calls.mjs` again is what makes the links exact.

`calls.mjs` reads the project of each TypeScript file: the nearest folder above it with a `tsconfig.json`. The indexer runs only when one of the hashes, the list of files or the list of projects changed since. `--force` runs it anyway, which is worth it after installing packages. It exits 0 when there is nothing to do, such as no indexer, and 1 when the indexer fails, takes too long (`--timeout <seconds>`, 600 when left out) or names an error and reads nothing in one of the projects. A `tsconfig.json` that is valid and covers no file is a warning. A failure leaves the last calls.json as it was.

The indexer is looked for on `PATH`. A copy in the project's own `node_modules/.bin` is used only with `--project-indexer`, which is for a person to pass: the project decides what that program is. Unattended mode refuses the flag, and a copy that git keeps in the project is never run.

## nodes

Each node is a chip on the board. Hierarchy comes from `parent`. A node with no parent sits on the top-level board.

| field | type | meaning |
|---|---|---|
| `id` | string | unique; letters, digits, `_ - .`. Convention: dotted by parent (`shop.orders.server`) |
| `label` | string | short display name ("Order handling") |
| `kind` | enum | `ui` `service` `worker` `library` `feature` `data` `config` `test` `script` `infra` `external`. Required, except on a node with a `lane`, which takes the lane's kind |
| `lane` | string | the id of the lane it runs in. Required on a node that has `paths` and no smaller parts, unless its role is `tooling` |
| `role` | enum | `product` (the default) `shared` `root` `tooling`. Inherited by the nodes below |
| `level` | enum | `system` `domain` `module`. Leave it out: the build works it out from the parent |
| `parent` | string | id of the enclosing node |
| `summary` | string | one sentence: what it's responsible for |
| `details` | string | optional longer notes; blank lines separate paragraphs |
| `paths` | string[] | globs claiming files (see below) |
| `exclude` | string[] | globs to carve files back out of `paths`. **Inherited by all descendants**, e.g. `"exclude": ["**/*.generated.ts"]` on a system keeps generated files out of every part of it. Not for tests on a map with lanes: they find their module by themselves |
| `packages` | string[] | **external nodes:** package names this node stands for, e.g. `"stripe"`, `"npm:@stripe/*"`, `"pypi:sqlalchemy"`. Imports of them become edges to this node |
| `hosts` | string[] | **external nodes:** hostnames called from code, e.g. `"api.stripe.com"`, `"*.squareup.com"`. Calls become `http` edges |
| `tags` | string[] | free-form, shown in the panel |

Kinds, briefly:
- `ui`: frontends and apps
- `service`: a deployable server, or a system with one inside
- `worker`: background jobs and queues
- `library`: shared code
- `feature`: a domain, or a vertical slice inside a service or UI
- `data`: models, migrations, the DB layer
- `config`
- `test`: a tests node, on a map without lanes only
- `script`: one-off and ops scripts
- `infra`: deploy, CI, IaC
- `external`: databases and third-party APIs. These own no files.

Give systems and domains `service`, `feature` or `library`. The Health check and Screens read a node's kind together with the kinds of everything above it, so `ui` on a system makes them treat its server code as browser code, and `data` or `test` on a domain colours every file in it.

### lane, role and level

Only on a map that declares `lanes`. [choosing-boundaries.md](choosing-boundaries.md) says how to choose them; this is what the build enforces.

- **`lane`** must be one of the declared ids. A node with `paths` and no children needs one: `nodes[10] ("shop.reports") owns files and has no smaller parts, so it needs a lane: one of web, api, shared. (A node with the role "tooling" needs none.)` A node with children needs none.
- **`role`** comes from the node, else from its nearest ancestor that has one, else it's `product`.
- **`level`** comes from the parent: no parent makes a system, a child of a system is a domain, a child of a domain or of a module is a module. Set it only where that is wrong. The build then checks that it fits under the level above it: the order is system, domain, module, and only modules nest. The nodes below go by the level you set.
- **External nodes** have none of the three. The build warns and ignores them there.

The boards use them: a board of modules has one column per lane, and a board with a system or domain on it has one per role (Root, Product, Shared, External, Tooling). Cards that all fall in one column get no brackets. A blueprint's boards have no columns.

### Glob syntax
- `**` matches any number of directories, `*` stays within one path segment, `?` matches one character, `{a,b}` is alternation.
- A whole folder name in brackets, like `[id]`, `[...slug]` or `[[...slug]]` (Next.js, SvelteKit), matches that folder literally: `app/orders/[id]/**`. Elsewhere, `[abc]` matches one of those characters.
- A pattern with no wildcard also matches as a directory: `backend/app` equals `backend/app/**`.
- Paths are relative to the codebase root. In a multi-repo root they start with the repo folder.
- A pattern must be valid (every `[` and `{` closed, ranges like `[a-z]` in order) and modest: at most 300 characters, 12 wildcards and 8 `{…}` groups, and at most 500 patterns in one list. Anything else is a build error naming the field, e.g. `nodes[3] ("web").paths[0] "[evil" is not a valid pattern: it has a "[" with no "]" to close it`.

### How files get assigned
Every included file goes to exactly one node:
1. Collect the nodes whose `paths` match the file and whose `exclude` doesn't.
2. The **deepest** node wins, so a child beats its parent. You can give a parent a broad glob (`web/**`) and children narrower ones; files no child claims stay on the parent.
3. Between nodes at the same depth, the glob with the longer literal prefix wins. Real ties are warned about.
4. Files no node claims go to an automatic **Unassigned** chip. Keep it under ~10%.
5. On a map with lanes, a test file no module claims then goes to the module it tests (see [tests](#tests)), so it never counts as unassigned once any module owns code.

In the viewer, a node with more than ~24 files of its own groups them into folder chips automatically, so you don't need a node for every directory. Make a node when it means something.

## edges

Only add what static analysis can't find. Imports (`import`) and HTTP calls matched to routes (`http`) are already in the scan.

| field | type | meaning |
|---|---|---|
| `from`, `to` | string | node id **or** file path |
| `kind` | enum | `import` `call` `http` `rpc` `event` `queue` `data` `config` |
| `label` | string | short, e.g. `"POST /orders"`, `"order.paid"`, `"reads/writes"` |
| `description` | string | optional sentence shown when the trace is clicked |

Good candidates:
- service → database (`data`)
- publisher → queue → consumer (`queue` / `event`)
- webhooks coming in from third parties (`http`, from the external node to the handler)
- cron/scheduler → job (`call`)
- Firebase background functions (schedules, Firestore/Storage/Pub/Sub triggers, from the scan's FIREBASE FUNCTIONS list) → a `worker` node; link the collection or topic that triggers them (`event`)
- calls through env-configured base URLs that the matcher missed (`http`)

## annotations

`{ "path": "<file>", "note": "…", "tags": ["hotspot"] }` pins a note to a file. The file's chip gets an accent outline. Use these sparingly, for god-files, tricky invariants, or deprecated code still in use.

## flows

```json
{ "id": "checkout", "title": "Checkout", "description": "optional",
  "steps": [ { "node": "web.cart", "note": "User clicks Pay" }, { "node": "api.orders", "note": "Creates the order" } ] }
```
- Each step's `node` is a node id or a file path. There must be at least 2 steps.
- The viewer moves to the board where each pair of consecutive steps is visible and animates a signal between them.
- Write the notes as a narration a new engineer would want.

## recent work

`floorplan/recent-work.json` is a separate file, rewritten on every make and update. It holds what was just worked on, framed against what the user asked for. The viewer gives those cards a green "Changed"/"New" tag, shows "N changed" on the parts containing them, adds each `note` to the card's hover, and lists the tasks under a **Recent work** button and in the overview panel.

```json
{
  "updatedAt": "2026-10-27T10:30:00Z",
  "tasks": [
    {
      "title": "Refunds from the order page",
      "request": "Let staff refund an order straight from its order page",
      "summary": "Staff can now refund all or part of an order from its page. The money goes back to the customer's card through Stripe, and they get an email. Refunds over $500 need a manager.",
      "items": [
        { "ref": "shop-api/src/orders/refunds.ts", "change": "new", "note": "New: works out how much to refund, sends it back through Stripe and records it on the order. This is the heart of what was asked." },
        { "ref": "POST /api/orders/:id/refund", "change": "new", "note": "The request the Refund button sends; it checks the manager limit before anything is refunded." }
      ]
    }
  ]
}
```

| field | meaning |
|---|---|
| `tasks[].title` | 2–5 words, shown on hover and as the board title |
| `tasks[].request` | what the user asked for, in their words (shortened). Shown as "You asked: …" |
| `tasks[].summary` | 1–2 sentences: what was done toward it, and where it stands. Mention deletions here; deleted files aren't on the map |
| `items[].ref` | a file path, a node id, or `"METHOD /path"` exactly as on the map. Not a test file on a map with lanes, which has no card: use the module or file it tests. Refs that aren't on the map are left out with a warning |
| `items[].change` | `"new"` or `"changed"` (default) |
| `items[].note` | 1–2 plain sentences: what changed on this card, and how it serves the request |

`{ "tasks": [] }` clears all highlights.

## Change plans

A change plan says how a change that isn't built yet alters the map: which parts it adds, changes or removes, and which links. Each is a file of its own, `floorplan/plans/<slug>.json`. The build draws the open ones over the map, under a **Changes** button, and never in it: planned parts are in no board, count, Health check or lookup of the real map. A change plan is not a blueprint, which is `plan.json` and describes a whole system before it has code.

```json
{
  "$schema": "floorplan/change-plan@1",
  "id": "gift-cards", "title": "Pay with a gift card", "request": "Let customers pay with a gift card.", "status": "proposed",
  "ops": [
    { "op": "add", "node": { "id": "shop.orders.gift-cards", "parent": "shop.orders", "lane": "api", "label": "Gift cards", "summary": "Keeps the balance of every gift card." }, "note": "The balance lives apart from the order." },
    { "op": "change", "node": "shop.orders.server", "interface": true, "note": "Takes a card number with the order." },
    { "op": "remove", "node": "shop.reports", "note": "The bank's own reports replace it." },
    { "op": "link", "from": "shop.orders.server", "to": "shop.orders.gift-cards", "kind": "import", "note": "Takes the amount off the balance." },
    { "op": "unlink", "from": "shop.orders.pages", "to": "shop.basics.prices", "kind": "import", "note": "The server sends prices as text." }
  ]
}
```

| field | required | meaning |
|---|---|---|
| `$schema` | yes | `"floorplan/change-plan@1"` |
| `id` | no | the file name without `.json`. A plan always goes by its file name |
| `title` | yes | a few words |
| `request` | no | what was asked for |
| `status` | no | `proposed` (the default) or `approved`: open, drawn on the map. `done` or `dropped`: closed, listed by `query.mjs overview` and not drawn |
| `ops` | yes | the changes, each with an optional `note` that says why |

| op | fields | what it says | landed when |
|---|---|---|---|
| `add` | `node`: `id` and `label`, and as needed `parent`, `lane`, `kind`, `role`, `level`, `summary`, with the meanings they have under [nodes](#nodes) | a new part. With `"kind": "external"`, a new outside service. A plan can add a part and the parts in it | a node with that id is on the map, under the planned parent and in the planned lane |
| `change` | `node`: an id. `interface: true` when what other parts import from it changes | the code of a part changes | a fresh [delta](#deltas) shows a change in the part, or with `interface` a change in what it exports to others. Without a delta it can't be told |
| `remove` | `node`: an id | the part goes, with the parts in it, its files and its links | no node with that id is on the map. So a mistyped id counts as landed: check the count in the build's report |
| `link` | `from`, `to`: node ids. `kind`: a kind from [edges](#edges) | a new connection. An end can be a part the same plan adds | the map has a link of that kind from inside `from` to inside `to` |
| `unlink` | the same | a connection that goes | the map has no such link |

- **Landed** means the map already matches the op. The build works it out each time; nothing writes it into the plan. Imports and matched web requests land by themselves. A link of another kind lands once it is an `edges` entry in architecture.json.
- **Altitude** is the highest level the plan reaches, by the delta's rule on the map with all the ops done. It stays the same while ops land.
- The build prints one line per plan: `gift-cards (proposed): altitude domain · 0 of 5 ops landed`.
- Problems are only ever warnings. A file that isn't valid JSON, has another `$schema`, or has an unknown op is left out whole. An op that names something that isn't on the map is left out alone, and so is an `add` whose parents lead back to the part itself.
- Change plans need a map with `lanes`. On a map without them, `plans/` gives one warning and is ignored.
- `"git": "authored"` keeps `plans/*.json` in git. An exported copy of the map never holds a plan.

### Deltas

`delta.mjs` compares the map of the code now with the map at a base commit, and writes `floorplan/.cache/delta.json`. With `--plan <slug>` it also compares the change with a plan, and adds:
- `plan`: the plan's id, title, altitude, and how many of its ops landed.
- `unplanned`: what the change did that the plan doesn't say. Entries read like ops, with a `text` in plain words. A `change` entry has the `files` that changed, `interface` when exports changed, and `fields` when its place on the map did. A new or removed lane has `lane` in place of `node`.
- `untouched`: the plan's ops that aren't on the map after the change.

How it compares:
- A file that moved or was renamed is one file, not one removed and one added. Files under 32 bytes are never paired this way: every empty `__init__.py` is the same, so they count as one removed and one added.
- When the base has no committed architecture.json (`"arch": "current"`), today's is used for both sides, and a warning says how many files of the base its globs don't cover. A renamed file counts as in the part that owns it now. A part that owns code now and owned none at the base is listed as added with `"inferred": true`, and `why` says that it is inferred.

- `interfaces` lists the files whose exports changed and that another part imports. A file has `added` and `removed` names, and `usedBy`. With [declarations](#declarations) it can also have `changed`: names that are still exported, with another signature. So an edit inside a function is no change, and neither is another value for a constant or a field. Every overload counts, and so do the methods and fields of an exported class.
- Only names are compared when either side's declarations can't be relied on: the parser skipped the file, or met syntax it doesn't know. A warning names the edited files this holds for. When one of the two maps declares no lanes, it has no declarations, and all files are compared by name. So are files in a language without a grammar, without a warning. A file too large to read is not compared, and a warning names it when it was edited.
- A default export that got another name of its own isn't in `changed`, whatever else changed in its signature.

What follows from an op counts as planned: everything inside a part the plan adds, the links that go with a removed part, and edits in the part a planned link starts from. Test files, and files that aren't on the map, aren't compared.

## Full example

An online shop in one repo, with the storefront in `shop-web/`, the server in `shop-api/` and code both use in `shop-shared/`:

```json
{
  "$schema": "floorplan/architecture@1",
  "git": "authored",
  "project": {
    "name": "Acme Shop",
    "summary": "An online shop. Customers browse and order on the storefront, and the server takes the payments and keeps the records. Built with Next.js, Express and Postgres.",
    "entrypoints": ["shop-api/src/server.ts", "shop-web/src/app/layout.tsx"]
  },
  "lanes": [
    { "id": "web", "label": "Storefront", "kind": "ui" },
    { "id": "api", "label": "Server", "kind": "service" },
    { "id": "shared", "label": "Shared code", "kind": "library" }
  ],
  "tests": { "patterns": ["**/*.sample-data.ts"] },
  "ignore": ["shop-api/src/generated/**"],
  "nodes": [
    { "id": "shop", "label": "Online shop", "kind": "service", "summary": "Everything customers use to browse, order and pay." },

    { "id": "shop.start", "parent": "shop", "label": "Startup", "kind": "library", "role": "root", "summary": "Where each side of the shop starts and its parts are put together." },
    { "id": "shop.start.web", "parent": "shop.start", "label": "Storefront start", "lane": "web", "summary": "The frame around every page, and the home page.", "paths": ["shop-web/src/app/layout.tsx", "shop-web/src/app/page.tsx"] },
    { "id": "shop.start.server", "parent": "shop.start", "label": "Server start", "lane": "api", "summary": "Starts the server and switches on each area of the shop.", "paths": ["shop-api/src/server.ts"] },

    { "id": "shop.catalog", "parent": "shop", "label": "Catalog", "kind": "feature", "summary": "The products customers can browse." },
    { "id": "shop.catalog.pages", "parent": "shop.catalog", "label": "Product pages", "lane": "web", "summary": "Lists the products and shows each one.", "paths": ["shop-web/src/app/products/**"] },
    { "id": "shop.catalog.server", "parent": "shop.catalog", "label": "Product lookup", "lane": "api", "summary": "Finds products and what they cost.", "paths": ["shop-api/src/catalog/**"] },

    { "id": "shop.orders", "parent": "shop", "label": "Orders", "kind": "feature", "summary": "Paying for a basket, following an order and getting a refund." },
    { "id": "shop.orders.pages", "parent": "shop.orders", "label": "Checkout and order pages", "lane": "web", "summary": "Where customers pay and follow their orders.", "paths": ["shop-web/src/app/checkout/**", "shop-web/src/app/orders/**"] },
    { "id": "shop.orders.server", "parent": "shop.orders", "label": "Order handling", "lane": "api", "summary": "Creates orders, takes payments and gives refunds.", "paths": ["shop-api/src/orders/**"] },

    { "id": "shop.reports", "parent": "shop", "label": "Sales reports", "lane": "api", "summary": "Adds up each day's sales for the shop's owner.", "paths": ["shop-api/src/reports/**"] },

    { "id": "shop.basics", "parent": "shop", "label": "Shared building blocks", "kind": "library", "role": "shared", "summary": "Pieces every area of the shop is built from." },
    { "id": "shop.basics.web", "parent": "shop.basics", "label": "Buttons and server calls", "lane": "web", "summary": "The buttons every page uses, and the one place pages contact the server from.", "paths": ["shop-web/src/components/**", "shop-web/src/lib/**"] },
    { "id": "shop.basics.data", "parent": "shop.basics", "label": "Saved data", "lane": "api", "kind": "data", "summary": "Reads and saves the shop's records.", "paths": ["shop-api/src/db/**"] },
    { "id": "shop.basics.prices", "parent": "shop.basics", "label": "Prices", "lane": "shared", "summary": "Adds up and writes out prices the same way on both sides.", "paths": ["shop-shared/src/**"] },

    { "id": "tools", "label": "Setup scripts", "kind": "script", "role": "tooling", "summary": "Fills a new copy of the shop with products to try.", "paths": ["scripts/**"] },

    { "id": "pg", "label": "Database", "kind": "external", "summary": "Keeps the products and orders.", "packages": ["npm:pg"] },
    { "id": "stripe", "label": "Stripe", "kind": "external", "summary": "Takes card payments and sends refunds.", "packages": ["npm:stripe"], "hosts": ["api.stripe.com"] }
  ],
  "edges": [
    { "from": "stripe", "to": "shop.orders.server", "kind": "http", "label": "payment news", "description": "Stripe says when a payment has gone through, and the order is marked as paid." }
  ],
  "annotations": [
    { "path": "shop-api/src/orders/routes.ts", "note": "Every change to an order's state happens here.", "tags": ["hotspot"] }
  ],
  "flows": [
    { "id": "checkout", "title": "Paying for an order", "steps": [
      { "node": "shop.orders.pages", "note": "The customer presses Pay on the checkout page" },
      { "node": "shop.basics.web", "note": "The page sends the basket to the server" },
      { "node": "shop.orders.server", "note": "The server creates the order" },
      { "node": "stripe", "note": "Stripe takes the payment" }
    ]}
  ],
  "tour": [
    { "node": "shop", "title": "The shop", "note": "Everything customers use is in here." },
    { "node": "shop.orders", "title": "Orders", "note": "Paying, following an order and getting a refund." },
    { "node": "stripe", "title": "Payments", "note": "Card payments go through Stripe." },
    { "node": "shop-web/src/app/checkout/page.tsx", "title": "Checkout", "note": "The page where customers pay." }
  ]
}
```

What it shows: `shop.start` is the composition root, one module per lane. `shop.reports` is a domain too small to split, so it owns its files and takes a lane. `shop.basics` is a shared domain with a part in every lane. `tools` needs no lane. No node sets `level`, and nothing mentions tests but the one extra pattern.
