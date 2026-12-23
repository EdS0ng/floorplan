# Fork notes

## What this fork is

This is a fork of [haydenschmitty/floorplan](https://github.com/haydenschmitty/floorplan), based on Floorplan 0.11.0.

Upstream's map follows the folders of a codebase. The fork adds a second way to cut the map: by system, then domain, then module. It also shows what a plan or a code change does to that map, and can keep the map in git.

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

### Without a switch

- On/off flags such as `--no-claude-md` or `--check` never take the argument after them as a value, so a folder can follow one (`scripts/lib/common.mjs`, `tests/fork-args.test.mjs`).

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
    "ref": "v0.11.0-es.2",
    "sha": "<the tag's commit>"
  }
}
```

`git rev-parse 'v0.11.0-es.2^{commit}'` prints the `sha`. Claude Code checks out the `sha` when both are set, so change the two together. Leave `version` out of the entry: the one in the plugin's own manifest wins.

This repo's `.claude-plugin/marketplace.json` also works as a marketplace. Name the tag when you add it, because `main` holds upstream's plugin:

```bash
claude plugin marketplace add <owner>/floorplan@v0.11.0-es.2
claude plugin install floorplan@floorplan
```

### Pi

```bash
pi install git:github.com/<owner>/floorplan@v0.11.0-es.2
```

`package.json` needs no `pi` manifest: without one, Pi finds the skill in the `skills/` folder at the root of the repo.

## Upstream files the fork edits

From `git diff main --stat`. Files that only the fork has are not listed.

| File | Why |
|---|---|
| `skills/floorplan/assets/viewer.html` | Bands, test counts, level, lane and role in words, and the hooks a change plan is drawn through. 66 changed lines |
| `skills/floorplan/scripts/build.mjs` | Calls the fork's modules and puts what they return into `graph.json`, the report and the `--json` result. 71 changed lines |
| `skills/floorplan/scripts/refresh.mjs` | Builds a fresh clone first; does not flag a description git shows was rewritten with or after the code; asks for a missing `git` key; passes the new report lines on |
| `skills/floorplan/scripts/status.mjs` | Reports a fresh clone as a map; leaves the map folder out of the project's changes |
| `skills/floorplan/scripts/recent.mjs` | Leaves the map folder out of the project's changes |
| `skills/floorplan/scripts/lib/common.mjs` | The `.gitignore` for tracked mode, the on/off flags, and a helper that starts a script |
| `skills/floorplan/scripts/lib/agent.mjs` | The Pi entry |
| `skills/floorplan/assets/graph-query.js` | Level, lane, role, tests, delta and plans in the lookups |
| `skills/floorplan/assets/page-safety.mjs` | `withoutPlans`, shared by the two kinds of copy |
| `skills/floorplan/assets/serve.mjs` | Leaves plans out of an exported copy, and the delta unless recent work is included |
| `skills/floorplan/workflow.json` | The new fields in the schemas, the instructions for the architecture jobs, and the `restore_git_key` procedure |
| `skills/floorplan/SKILL.md` | The steps for the model, tracked files, deltas and change plans |
| `skills/floorplan/references/choosing-boundaries.md` | How to cut a map into systems, domains and modules |
| `skills/floorplan/references/schema.md` | The new fields |
| `skills/floorplan/references/blueprint.md` | One line: a blueprint leaves `git` out, and declares `lanes` early |
| `docs/is-it-safe.md` | `delta.mjs` and `git worktree`, and the vendored parser. A test pins this list |
| `.gitattributes` | Marks `.wasm` files as binary |
| `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json` | The fork's version, one line in each |
| `tests/release.test.mjs` | Compares upstream's part of the version with upstream's files |
| `tests/agents.test.mjs` | Pi cases |
| `tests/supply-chain.test.mjs`, `tests/unattended.test.mjs` | Lists they pin: the scripts, the node fields, and the vendored files |

`viewer.html` and `build.mjs` are the two to watch. Upstream changes them most, so they are where a merge is most likely to conflict. Together the fork's diff in them is 110 lines added and 27 removed.

## Known limits

- Nothing in the viewer has been checked in a browser by the fork's tests. They run its scripts in Node, without a real page. Look at the bands and the Changes board yourself after a change to them.
- A delta needs a map with `lanes`, in a single git repo whose top folder is the root of the map.
- A delta against a base commit that has no committed map is approximate. It cuts the old code with today's `architecture.json`.
- A blueprint is not tracked in `authored` mode: git ignores its `plan.json`, so a clone can't draw it.
- `refresh.mjs` leaves a changed file's description unflagged only when its text is new to this copy and the commit that brought the text in is, or comes after, the last commit that touched the file. Both files must have no uncommitted change. What that misses:
  - A text written before the code changed, when both landed in one commit, as after a squash merge. It is not flagged, though it may be stale.
  - A teammate who decided the old text still fits, or who committed the new text before a last small edit to the file. Other clones flag that entry once more.
- Under Pi, the map's prompts still name Claude, because the Claude Code CLI answers them.
- Upstream's `README.md` and `docs/` describe upstream's behaviour, and the fork does not update them, apart from the list in `docs/is-it-safe.md`. They differ from the fork on:
  - Git tracking. They say that nothing in `floorplan/` is ever committed, and that a tracked file there is a leftover to untrack.
  - Status states. A fresh clone of a tracked map is `map` with `built: false`.
  - The build result. It can also hold `tests`, `plans` and `notes.gitMode`.
  - The agent list. It also has `pi`.
  - The NEXT codes of `refresh.mjs`. There is also `restore_git_key`: the map is kept in git, and its `git` key is missing.
- `CHECKSUMS.txt` lists upstream's release, so checking an installed copy of the fork against it reports differences.

## Branches and tags

- `main` mirrors upstream. It takes no fork commits.
- `es` holds all fork work.
- A release is a tag on `es` named `v<upstream version>-es.N`. The current one is `v0.11.0-es.2`.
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

Set `version` in `.claude-plugin/plugin.json` and `.codex-plugin/plugin.json` to the tag's name without the leading `v`, here `0.11.0-es.2`. Update the tag named in this file too. Commit, run the tests, then tag that commit:

```bash
git checkout es
git commit -am "Fork release v0.11.0-es.2"
node --test
git tag -a v0.11.0-es.2 -m "Floorplan 0.11.0, fork release 2"
git push origin es v0.11.0-es.2
```

Tag only a commit where `node --test` passes.
