# Fork notes

## What this fork is

This is a fork of [haydenschmitty/floorplan](https://github.com/haydenschmitty/floorplan), based on Floorplan 0.11.0.

Upstream's map follows the folders of a codebase. The fork adds a second way to cut the map: by system, then domain, then module. It also shows what a plan or a code change does to that map, and can keep the map in git. On such a map it lists every declaration, shows its code, and can show which declaration uses which.

## What differs

Each feature has a switch. With every switch off, a map is cut, drawn and kept out of git the way upstream does it. Paths are under `skills/floorplan/` unless they start with `tests/`. `references/schema.md` documents every field.

### The model: lanes, roles and levels

`lanes` lists the places the code runs, such as client, server and shared, ordered from callers to callees. A module sits in one lane and takes its kind from it. A role says what a part is for: `product`, `shared`, `root` or `tooling`. The build works out each node's level (system, domain or module) from its parent. `graph.json` and `query.mjs` carry all three.

- Switch: `lanes` in `architecture.json`.
- Files: `scripts/lib/model.mjs`, called from `scripts/build.mjs`; `assets/graph-query.js`; the fields in `workflow.json`. The guidance for writing such a map is in `SKILL.md`, `references/choosing-boundaries.md` and `references/schema.md`.
- Tests: `tests/fork-model.test.mjs`, `tests/fork-guidance.test.mjs`.

### Lane and role bands

A board of modules is drawn in columns by lane. A board of domains or systems is drawn in columns by role.

- Switch: `lanes`.
- Files: `assets/model-ext.js` decides the bands; `assets/viewer.html` lays them out and draws them.
- Tests: `tests/fork-bands.test.mjs`, `tests/fork-elk.test.mjs`. The second one runs the vendored layout engine in Node.

### Tests as an attribute

A test file is not a card. It belongs to a module, which shows how many tests it has. Links to and from test files are kept apart from the links the map draws.

- Switch: `lanes`. `tests.patterns` in `architecture.json` adds to the built-in file name patterns.
- Files: `scripts/lib/tests.mjs`, called from `scripts/build.mjs`; `assets/viewer.html`; `assets/graph-query.js`.
- Tests: `tests/fork-tests-attr.test.mjs`.

### Tracked authored files

Git keeps the files people write: `architecture.json`, `custom-flows.json`, `health-dismissed.json`, and the JSON files in `descriptions/` and `plans/`. The generated files stay ignored. In a fresh clone, `refresh.mjs` builds the map from them. After a pull, it does not ask again for a description that git shows was rewritten with the code or after it. When the `git` key goes missing from a committed map, the build and the refresh say so, and NEXT asks for it back (`restore_git_key`).

- Switch: `"git": "authored"` in `architecture.json`. It works with or without `lanes`. Switching it off takes two steps, so a lost key can't untrack a team's map: see "git" in `references/schema.md`.
- Files: `scripts/lib/tracked.mjs`, called from `scripts/lib/common.mjs`, `scripts/build.mjs`, `scripts/refresh.mjs`, `scripts/status.mjs` and `scripts/recent.mjs`.
- Tests: `tests/fork-tracked.test.mjs`.

### Change delta

`delta.mjs` maps the code at a base commit, compares it with the map of the code now, and says how high the change reaches: system, domain, module or code. The next build draws the change as recent work.

- Switch: running `scripts/delta.mjs` on a map with `lanes`.
- Files: `scripts/delta.mjs`, `scripts/lib/delta.mjs`; `scripts/build.mjs` reads the result and has a `--graph-only` flag for the base map.
- Tests: `tests/fork-delta.test.mjs`.

### Change plans and the Changes board

A change plan is a proposed change to the map, written down before the code. The Changes board draws it over the map, with planned parts and links dashed. `delta.mjs --plan <slug>` compares the finished change with its plan. A copy made to share (Export or `--artifact`) never holds a plan. This is not upstream's blueprint, which is `plan.json`.

- Switch: a `plans/` folder in the map folder with at least one plan, on a map with `lanes`.
- Files: `scripts/lib/plans.mjs`, `assets/ui/26-changes.js`; hooks in `assets/viewer.html`; `withoutPlans` in `assets/page-safety.mjs`.
- Tests: `tests/fork-plans.test.mjs`.

### Pi detection

A map built from the Pi coding agent records `pi` as its agent, and the build leaves `CLAUDE.local.md` alone. Questions on the map run through the Claude Code CLI.

- Switch: `AI_AGENT=pi` in the environment, which Pi sets. `--agent pi` does the same.
- Files: one entry in `scripts/lib/agent.mjs`.
- Tests: `tests/agents.test.mjs`.

### Declarations

The scan lists every declaration of a TypeScript, TSX or Python file, exported or not: functions, classes, methods, constants, types and test blocks. Each has its first and last line, whether other files can reach it, and a short hash of its signature. In `graph.json` they are the rows of a file's `s`, where upstream has the exports. The page shows them with technical detail on, and `query.mjs` finds them. The delta compares the signature hashes, so in a file that another part imports, a changed parameter of an exported function is an interface change, and an edit inside its body is not.

The parser is tree-sitter, in `assets/vendor/tree-sitter/`: a loader, its `.wasm` file, one `.wasm` grammar each for TypeScript, TSX and Python, and the licenses. The files are byte for byte those of three npm packages: `web-tree-sitter@0.27.3`, `tree-sitter-typescript@0.23.2` and `tree-sitter-python@0.25.0`. Two kinds of file have a new name: `web-tree-sitter.js` is `web-tree-sitter.mjs` here, and each `LICENSE` has its package's name in front. `tests/supply-chain.test.mjs` pins the SHA-256 of each.

- Switch: `lanes`.
- Files: `scripts/lib/leaves.mjs` reads the declarations, called from `scripts/scan.mjs`; `scripts/lib/graph-leaves.mjs` puts them in the graph and compares interfaces, called from `scripts/build.mjs`, `scripts/refresh.mjs` and `scripts/lib/delta.mjs`; `assets/leaves-ext.js` reads them for the page and `query.mjs`; hooks in `assets/viewer.html` and `assets/graph-query.js`.
- Tests: `tests/fork-leaves-load.test.mjs`, `tests/fork-leaves.test.mjs`, `tests/fork-leaves-graph.test.mjs`, `tests/fork-page.test.mjs`; the interface check is in `tests/fork-delta.test.mjs` too.

### The code panel

The side panel of a file or a declaration has a Code section. The map's server reads the lines from disk each time and sends them to the page (`GET /api/source`). It sends only files that are on the map and inside the project. It refuses files named for secrets, settings files that often hold a password, and files in which Health found one. The map itself holds no code. Opened without the server, the section says how to get one. An exported copy and the `--artifact` copy have no Code section.

- Switch: `lanes`.
- Files: `assets/source.mjs`, which the build copies next to `serve.mjs`; one line in `assets/serve.mjs`; `assets/ui/27-code.js`.
- Tests: `tests/fork-source.test.mjs`, `tests/fork-page.test.mjs`.

### Call links

`calls.mjs` finds which function, method or class each declaration of a TypeScript or TSX file uses. It has an indexer, `scip-typescript`, read the code, saves the links in `.cache/calls.json` and builds the map. The indexer is optional and not part of the skill: see "The indexer for call links" under Installing. The links are in `graph.calls`, apart from `graph.links`. The page draws them on a file's board with technical detail on. The side panel of a declaration lists "Called from", "Calls" and "Called from tests". `query.mjs show` returns them as `callers` and `callees`.

- Switch: running `scripts/calls.mjs` on a map with `lanes`. `workflow.json` has it as an optional last step, so a program that follows that file starts the indexer when it is on `PATH`.
- Files: `scripts/calls.mjs`; `scripts/lib/indexer.mjs` finds the indexer, `scripts/lib/program.mjs` starts it, `scripts/lib/scip.mjs` reads its index, and `scripts/lib/graph-calls.mjs` makes the links and says which still hold; `assets/calls-ext.js` draws the board's lines; `assets/ui/28-calls.js` makes the panel's lists; hooks in `scripts/build.mjs`, `assets/viewer.html` and `assets/graph-query.js`.
- Tests: `tests/fork-calls.test.mjs`, `tests/fork-page.test.mjs`. They read stored indexes of two made-up projects and never run the real indexer.

### Without a switch

- On/off flags such as `--no-claude-md` or `--check` never take the argument after them as a value, so a folder can follow one (`scripts/lib/common.mjs`, `tests/fork-args.test.mjs`).
- With technical detail off, a request that leaves a file starts at the file's own card on its board, not at an export that has no card there (`assets/viewer.html`, `tests/fork-leaves-graph.test.mjs`).
- Every build puts `source.mjs` in the map folder. On a map without `lanes`, it sends no code.

## Installing

Each release is a tag, and hosts install straight from this repo at that tag. `<owner>` is the GitHub account that holds the fork.

### Claude Code

Add an entry to the `plugins` list of a marketplace you keep:

```json
{
  "name": "floorplan",
  "source": {
    "source": "github",
    "repo": "<owner>/floorplan",
    "ref": "v0.11.0-es.3",
    "sha": "<the tag's commit>"
  }
}
```

`git rev-parse 'v0.11.0-es.3^{commit}'` prints the `sha`. Claude Code checks out the `sha` when both are set, so change the two together. Leave `version` out of the entry: the one in the plugin's own manifest wins.

This repo's `.claude-plugin/marketplace.json` also works as a marketplace. Name the tag when you add it, because `main` holds upstream's plugin:

```bash
claude plugin marketplace add <owner>/floorplan@v0.11.0-es.3
claude plugin install floorplan@floorplan
```

### Pi

```bash
pi install git:github.com/<owner>/floorplan@v0.11.0-es.3
```

`package.json` needs no `pi` manifest: without one, Pi finds the skill in the `skills/` folder at the root of the repo.

### The indexer for call links

Call links need one more program, `scip-typescript`. Everything else works without it. The skill never downloads it. A person installs it:

```bash
npm install -g @sourcegraph/scip-typescript@0.6.2
```

It needs Node 22.23.4 or later, while the skill itself runs on Node 18.

`calls.mjs` looks for it on `PATH` only. A copy inside the project is not used, because the project decides what that program is. `--project-indexer` allows the copy in the project's `node_modules/.bin`. That flag is for a person to pass. Unattended mode refuses it. A copy that git tracks is never run, and neither is one that git can't answer for.

## Upstream files the fork edits

From `git diff main --stat`. Files that only the fork has are not listed.

| File | Why |
|---|---|
| `skills/floorplan/assets/viewer.html` | Bands, test counts, level, lane and role in words, and the hooks for change plans, declarations and call links. 103 changed lines |
| `skills/floorplan/scripts/build.mjs` | Calls the fork's modules and puts what they return into `graph.json`, the report and the `--json` result. Places `source.mjs`. 91 changed lines |
| `skills/floorplan/scripts/scan.mjs` | Reads the declarations on a map with lanes |
| `skills/floorplan/scripts/describe.mjs` | Lists only the exports in a worksheet, not every declaration; takes its rule for secret files from `source.mjs` |
| `skills/floorplan/scripts/refresh.mjs` | Builds a fresh clone first; does not flag a description git shows was rewritten with or after the code; asks for a missing `git` key; compares exports, not all declarations, with the last map; passes the new report lines on |
| `skills/floorplan/scripts/status.mjs` | Reports a fresh clone as a map; leaves the map folder out of the project's changes |
| `skills/floorplan/scripts/recent.mjs` | Leaves the map folder out of the project's changes |
| `skills/floorplan/scripts/lib/common.mjs` | The `.gitignore` for tracked mode, and the on/off flags. It passes on `startScript`, which is in the fork's own `scripts/lib/program.mjs` |
| `skills/floorplan/scripts/lib/screens.mjs` | Reads only the exports of a file, not every declaration |
| `skills/floorplan/scripts/lib/agent.mjs` | The Pi entry |
| `skills/floorplan/assets/graph-query.js` | Level, lane, role, tests, delta, plans, declarations and call links in the lookups |
| `skills/floorplan/assets/page-safety.mjs` | `forSharing`, used for both kinds of copy: it takes out the signature hashes and, through `withoutPlans`, the change plans |
| `skills/floorplan/assets/serve.mjs` | Leaves plans and signature hashes out of an exported copy, and the delta unless recent work is included; answers `/api/source` |
| `skills/floorplan/workflow.json` | The new fields in the schemas, the instructions for the architecture jobs, the `restore_git_key` procedure, and the optional `call_links` step |
| `skills/floorplan/SKILL.md` | The steps for the model, tracked files, deltas, change plans and call links, and two more pre-approved scripts: `calls.mjs` and `delta.mjs` |
| `skills/floorplan/references/choosing-boundaries.md` | How to cut a map into systems, domains and modules |
| `skills/floorplan/references/schema.md` | The new fields, declarations and call links |
| `skills/floorplan/references/blueprint.md` | One line: a blueprint leaves `git` out, and declares `lanes` early |
| `docs/is-it-safe.md` | What the fork adds to the page's claims: `git worktree`, the vendored parser, `scip-typescript`, and the code the map's server shows. `tests/supply-chain.test.mjs` pins much of what it says |
| `.gitattributes` | Marks `.wasm` and `.scip` files as binary |
| `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json` | The fork's version, one line in each |
| `tests/release.test.mjs` | Compares upstream's part of the version with upstream's files |
| `tests/agents.test.mjs` | Pi cases |
| `tests/supply-chain.test.mjs` | Lists it pins: the scripts, the programs they start, and the vendored files with their hashes |
| `tests/unattended.test.mjs` | The new fields in the schemas it pins |
| `tests/read-only-install.test.mjs` | `source.mjs` among the files the build places |

`viewer.html` and `build.mjs` are the two to watch. Upstream changes them most, so they are where a merge is most likely to conflict. Together the fork's diff in them is 144 lines added and 50 removed.

## Known limits

- The fork's tests run no real page. They run the viewer's scripts in Node. For `v0.11.0-es.3` the page was checked by hand in a headless Chromium: boards, the code panel, call lists, an exported copy and a map without `lanes`. It was not checked on Windows or on a real phone. Look at the page yourself after a change to it.
- Declarations:
  - They exist for TypeScript, TSX and Python only. Other languages keep upstream's exported symbols.
  - The parser has safety limits: 1,000 brackets open at once, 2,000 `<` in one statement, 20,000 declarations in a file, 500,000 in a map, and a limit on time and on memory. A file over one of them shows its exports only, and the scan and the build say so. After the limit for a map, that goes for every later file too. Brackets in strings and comments count, so an unusual but valid file can be left out.
  - Some malformed text overruns the parser's stack. The scan notices. That file and every later TypeScript or Python file in the same scan get no declarations. The scan gives the number and names the first five; `meta.leaves.skipped` in `graph.json` lists them all.
  - Syntax the pinned grammar doesn't know makes a file "partial". Examples are variance annotations (`in` and `out`), `export type * from` and `import defer`. The declarations the parser did read are kept, and one may be missing. The delta compares such a file by its export names only, and warns when it was edited.
  - Two declarations in one file can share a name. A `sym:` reference picks the first.
  - With technical detail on, the search also finds declarations that are not exported. One ranks below an exported one that matches equally well. A better match can still push a file down the list.
- The interface check in a delta compares signatures as written:
  - A signature covers a function up to its body, a class up to its body with its fields that are not private, a constant's name and written type, and the whole of a type.
  - It misses the value or shape of a constant with no written type, and a return type that is only inferred.
  - Another quote style, brackets around the one parameter of an arrow function, and a renamed parameter count as changes.
  - `export … from` lines are not seen, so a changed barrel file (an `index.ts` that only passes names on) shows no change.
  - A Python variable counts only when `__all__` lists it.
- Call links:
  - They exist for TypeScript and TSX only.
  - Between runs of `calls.mjs` they are a best effort. Which links survive an edit is judged from file hashes and direct imports. A change two re-exports away is missed. Running `calls.mjs` again makes them exact.
  - Some uses never get a link. `references/schema.md` has the full list:
    - a use of a property, a type, or a constant that holds no function;
    - code at the top level of a file, or in a test hook such as `beforeEach`;
    - `super(...)`, a method of an object literal, a call through an interface, or a method of a named class expression;
    - a default export without a name, or any but the last name of `const { x, y } = make()`;
    - another package of the repo when the import leads to its built `.d.ts` files, or a package outside the repo;
    - a name that could mean more than one declaration;
    - a file with U+2028, U+2029 or a lone carriage return in it.
  - A `calls.mjs` that is killed outright (SIGKILL) can leave the indexer running until it finishes.
  - Most tests of call links are skipped on Windows, because their stand-in for the indexer is a shell script.
  - A file's board draws at most 100 call lines, between at most 40 of its declarations, the most used first. Declarations with other lines can come on top of those 40.
- The code panel:
  - Any program on the same computer can ask the map's server for the page, and gets the token with it. That is upstream's design. New with the code panel is that the token also gives code: on a computer shared with other users, they can read the mapped files while the server runs.
  - A password that Health didn't recognize, in an ordinary code file, shows like the rest of that file.
- An exported copy and the `--artifact` copy carry the names of declarations, also of those that are not exported, with their lines and the call links between them. They carry no code and no signature hash of a declaration. The two hashes upstream keeps for each file are still in them.
- A delta needs a map with `lanes`, in a single git repo whose top folder is the root of the map.
- A delta against a base commit that has no committed map is approximate. It cuts the old code with today's `architecture.json`.
- A blueprint is not tracked in `authored` mode: git ignores its `plan.json`, so a clone can't draw it.
- `refresh.mjs` leaves a changed file's description unflagged only when its text is new to this copy and the commit that brought the text in is, or comes after, the last commit that touched the file. Both files must have no uncommitted change. What that misses:
  - A text written before the code changed, when both landed in one commit, as after a squash merge. It is not flagged, though it may be stale.
  - A teammate who decided the old text still fits, or who committed the new text before a last small edit to the file. Other clones flag that entry once more.
- Under Pi, the map's prompts still name Claude, because the Claude Code CLI answers them.
- Upstream's `README.md` and `docs/` describe upstream's behaviour, and the fork does not update them, apart from `docs/is-it-safe.md`. They differ from the fork on:
  - Git tracking. They say that nothing in `floorplan/` is ever committed, and that a tracked file there is a leftover to untrack.
  - Status states. A fresh clone of a tracked map is `map` with `built: false`.
  - The build result. It can also hold `tests`, `plans`, `leaves`, `calls` and `notes.gitMode`.
  - The agent list. It also has `pi`.
  - The NEXT codes of `refresh.mjs`. There is also `restore_git_key`: the map is kept in git, and its `git` key is missing.
  - The map's server. `docs/privacy-and-security.md` says that only the map page receives the token, but any program on the computer can ask for the page. It says that the token guards asking questions and saving flows; it guards reading code too. It says that the server sends nothing on its own; it hands code to the page on the same computer.
  - Running without an agent. `docs/unattended.md` does not cover `calls.mjs` or `delta.mjs`: not their `--json` results or exit codes, nor the `calls.mjs` step in the workflow file.
  - The files. `docs/project-files.md` does not list `source.mjs`, nor `calls.json` and `delta.json` in `.cache/`. `docs/development.md` does not list the fork's scripts or the parser, and says that no code is loaded at run time. `docs/privacy-and-security.md` names the layout engine and the fonts as the bundled files, and not the parser.
  - Technical detail. `docs/using-the-map.md` says that it shows each file's exports. On a map with `lanes` it shows the declarations.
- `CHECKSUMS.txt` lists upstream's release, so checking an installed copy of the fork against it reports differences.

## Branches and tags

- `main` mirrors upstream. It takes no fork commits.
- `es` holds all fork work.
- A release is a tag on `es` named `v<upstream version>-es.N`. The current one is `v0.11.0-es.3`.
- The first one, `v0.11.0-es.1`, still has upstream's version, `0.11.0`, in its manifests. Later ones have their own.

## Rules for fork edits

These keep a merge from upstream small.

- New logic goes in new files.
- An edit to an upstream file is small and carries an `fp2` comment.
- The fork edits one version field: `version` in `.claude-plugin/plugin.json`, with `.codex-plugin/plugin.json` kept equal to it, as an upstream test requires. Hosts detect an update by comparing version strings, so each fork release needs its own. JSON has no comments, so these two edits carry no `fp2` marker.
- The fork never edits `README.md`, `CHANGELOG.md` or `CHECKSUMS.txt`. So don't run `node tools/checksums.mjs` without `--check` here: it rewrites `CHECKSUMS.txt`.
- The new model switches on only when `architecture.json` declares `lanes`. Without `lanes`, the map builds the upstream way.
- Tests use synthetic fixtures only. The fork is public, so nothing from a private project goes into it.

## How to merge upstream

Add the remote once:

```bash
git remote add upstream https://github.com/haydenschmitty/floorplan.git
```

Then, for each upstream release:

```bash
git fetch upstream
git checkout main
git merge --ff-only upstream/main
git push origin main
git checkout es
git merge main
```

The `version` line in `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json` conflicts on every upstream release. In both files, take upstream's new version and add the fork's suffix, restarting at `-es.1`: upstream's `0.12.0` becomes `0.12.0-es.1`. `tests/fork-release.test.mjs` fails if the suffix or upstream's bump is lost.

In any other conflicted file, the fork's side is at an `fp2` marker. List the markers, resolve each conflicted file, then finish the merge:

```bash
git grep -n fp2 -- skills/floorplan tests
git add <each resolved file>
git commit
```

Then run the tests. They must pass before anything is pushed:

```bash
node --test
git push origin es
```

To see how much of upstream's two busiest files the fork touches (the merge surface):

```bash
git diff upstream/main --stat -- skills/floorplan/assets/viewer.html skills/floorplan/scripts/build.mjs
```

Run it before and after a change. If the numbers grow, move logic out into a new file.

## How to tag a release

Set `version` in `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json` to the tag's name without the leading `v`, here `0.11.0-es.3`. Update the tag named in this file too. Commit, run the tests, then tag that commit:

```bash
git checkout es
git commit -am "Fork release v0.11.0-es.3"
node --test
git tag -a v0.11.0-es.3 -m "Floorplan 0.11.0, fork release 3"
git push origin es v0.11.0-es.3
```

Tag only a commit where `node --test` passes.
