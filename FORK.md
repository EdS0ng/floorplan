# Fork notes

## What this fork is

This is a fork of [haydenschmitty/floorplan](https://github.com/haydenschmitty/floorplan), based on Floorplan 0.11.0.

Upstream's map follows the folders of a codebase. The fork is here to add a second way to cut the map: by system, then domain, then module.

## What differs

Nothing in the skill itself yet. The list below is the plan, not a status. Step 1.9 of the fork plan, the first tagged release, completes it and marks what shipped.

- Lanes: runtime columns such as client, service and shared, ordered from callers to callees.
- Roles on nodes: product, shared, root and tooling.
- Tests as an attribute of a module, not as nodes of their own.
- Authored map files tracked in git.
- Change deltas: what a code change does to the map.
- Change plans: a proposed change drawn over the map.
- Detection of the Pi agent.

In the tree today:

- `FORK.md`, this file.
- `tests/fork-elk.test.mjs`. It runs the vendored layout engine in Node, proves it can draw lane bands, and records the layout options that takes. The viewer work builds on that result.

## Branches and tags

- `main` mirrors upstream. It takes no fork commits.
- `es` holds all fork work.
- A release is a tag on `es` named `v<upstream version>-es.N`. The first one is `v0.11.0-es.1`.

## Rules for fork edits

These keep a merge from upstream small.

- New logic goes in new files.
- An edit to an upstream file is small and carries an `fp2` comment.
- The fork never edits upstream's version fields, `README.md`, `CHANGELOG.md` or `CHECKSUMS.txt`.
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

If the merge stops on a conflict, the fork's side of it is at an `fp2` marker. List the markers, resolve each conflicted file, then finish the merge:

```bash
git grep -n fp2 -- skills/floorplan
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

The upstream version is the `version` field in `.claude-plugin/plugin.json`, which the fork leaves alone.

```bash
git checkout es
node --test
git tag -a v0.11.0-es.1 -m "Floorplan 0.11.0, fork release 1"
git push origin es v0.11.0-es.1
```

Tag only a commit where `node --test` passes.
