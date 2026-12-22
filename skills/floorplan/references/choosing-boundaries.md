# Choosing boundaries

The board is useful when each chip is something a person would name in a whiteboard conversation. It's useless when it just mirrors the folder tree. A map has three levels, and each one answers a different question:

| level | what it is | in the example |
|---|---|---|
| **System** | a deployable product, or a unit as big as a repo | Online shop |
| **Domain** | an area of the product, named in the product's words | Catalog, Orders, Sales reports |
| **Module** | a cohesive piece of code inside one lane | Checkout and order pages, Order handling |

Where code runs is not a level. It's a **lane** (storefront, server, shared code), and every module sits in one. What a part is for in the whole is its **role**.

The example throughout is Acme Shop: one repo with a storefront in `shop-web/`, a server in `shop-api/` and code both use in `shop-shared/`. Its whole `architecture.json` is the [full example in schema.md](schema.md#full-example).

Work in this order: lanes, systems, domains, modules, roles. Then build, and let the report correct you.

## Lanes: where the code runs

Declare `lanes` once, at the top level, ordered from callers to callees. The storefront calls the server, and both use the shared code, so Acme Shop has `web`, `api`, `shared`. Boards of modules draw one column per lane in that order, so links run mostly left to right.

- A lane is a place code runs: a browser or phone app, a server, a background worker, a command line. Code that more than one of them imports (types, prices, validation) gets a lane of its own, last.
- Most repos need 1–4 lanes. A library or a command-line tool that runs in one place declares one.
- Don't make a lane out of a layer. Routes, services and models all run on the server, so they share its lane.
- Two apps over the same server and the same domains (a website and a phone app) are two lanes, not two systems.
- A lane's `kind` is the default for its nodes, so modules rarely need a `kind`. Set one where a module differs, like `data` for the code that reads and saves records.

**A capability is a path, not a container.** "A customer gets a refund" runs from the order pages to order handling to Stripe. Don't make a box for it, or for any user story: the box would need files from every lane, and the next story would need the same files. Give each piece its module and write the story as a flow.

## Top level: systems and outside services

Ask: *what are the products here, and what do they talk to?*

- **One product** is one system, even when it has a storefront, a server and a worker. Those are lanes.
- **Several products** in a monorepo or side by side in one folder are a system each. A part with its own users and its own server is a product: Acme Shop's separate warehouse app would be a second system. So is a published library.
- **A small repo** whose system would hold only 3–6 domains can leave the system out and put the domains on top. Then set `"level": "domain"` on each of those top nodes (startup and tooling too, not the externals), or the build calls them systems.
- **Externals.** Add the database(s) and each third-party API the code meaningfully depends on. Use the scan's EXTERNAL PACKAGES and EXTERNAL HOSTS lists; `packages` and `hosts` on external nodes connect them automatically. Skip utility libraries (react, lodash, pytest). They're dependencies, not architecture.
- **Repo tooling.** Build scripts, seed scripts and release tools get one top-level node with the role `tooling`, not a place inside the product.

Keep the board to 9 chips or fewer. One system with its externals and a tooling node is a fine top level: the system's own board tells the story.

Give systems and domains a neutral `kind`: `service`, `feature` or `library`. Never `ui`, `data` or `test`: the Health check and Screens take a node's kind as true of everything inside it.

## Second level: domains, and the modules in them

Give a system 3–12 domains, and a domain 2–12 modules.

Two tests tell a domain from a module:

1. **The name test.** Would someone who uses the product recognise the name? A domain is named in the product's words: "Orders". A module is named for what its code does: "Order handling", "Checkout and order pages".
2. **The lane test.** How many lanes does the code run in? A domain may have parts in several lanes. A module lives in exactly one, so a box that needs two lanes is a domain, or has to be split.

Use them together:

| the name is | it runs in | make it |
|---|---|---|
| the product's word | several lanes | a domain, with a module or more in each lane |
| the product's word | one lane | a domain that owns its files (see "Thin domains"), or a module when it's plainly part of a bigger area: "Refunds" inside Orders |
| the code's word | one lane | a module, inside the domain it serves |
| the code's word | several lanes | neither. Split it by lane and put each piece in the domain it serves. If many domains use it, it's a domain with the role `shared` |

The name test is for product domains. Domains with the role `shared`, `root` or `tooling` hold things users never see, so name them plainly for what they hold: "Shared building blocks", "Startup".

**Choosing domains**
- Look for the same word in several places: `products/` in the pages, `catalog/` on the server, `product` in the address. That's one domain, Catalog, not three parts.
- Prefer **responsibility** over **file type**. "Orders" and "Catalog" beat "routes", "services" and "models", even when the folders are named that way. In layered code (`routes/orders.ts`, `services/orders.ts`), name the files of each domain in its modules' `paths`.
- If the layers really can't be pulled apart (one `services.ts` for everything), keep that file whole in the domain it serves most, and say so in the summary. Don't draw boundaries the code doesn't have.

**Choosing modules**
- A module is worth making when it has a clear one-sentence purpose and enough files (roughly 3+) or importance (the one place that charges cards) to matter.
- Start with one module per lane the domain runs in. Split a lane's module when it holds two jobs you'd describe separately.
- **Don't make one bucket for every component.** If `components/` holds `products/`, `orders/`, `account/` and `nav/`, a single "Screen parts" chip with 30 files tells the reader nothing. Each folder goes to the web module of its own domain. Keep only the shared kit together (buttons, tables, dialogs), in the shared domain. That chip will have many incoming links. That's correct and useful to see.
- A part with no children and more than ~24 files is too coarse. The build warns about one whose files fall into several folders of 3 or more ("Consider children by feature area"), and lists the folders. Split it along them, or along whatever the code really follows: a domain into modules, a module into modules in the same lane.
- Modules may sit inside a module, but once is enough. The viewer already gives you folder, file and symbol levels below your nodes.

### Thin domains

A domain too small to split owns its files directly: give it `paths` and a `lane`, and no children. Acme Shop's Sales reports is one folder on the server, so it's one node. Don't invent modules to fill a domain: a domain with a single module inside is a box to click through for nothing.

If a thin domain runs in two lanes, it can't be one node. Give it one module per lane, however small they are.

## Roles

`role` says what a part is for. The board of a system puts each role in its own column.

| role | for | in the example |
|---|---|---|
| `product` | the areas users come for. The default: leave it out | Catalog, Orders |
| `shared` | a domain the others build on. There may be more than one | Shared building blocks |
| `root` | the composition root (below) | Startup |
| `tooling` | build scripts and repo tooling. Needs no lane | Setup scripts |

- Nodes take the role of the node above them, so set it once, on the domain.
- The role `shared` and a shared lane are different things. The role says that other domains build on this one. The lane says that the code runs in more than one place. Acme Shop's Shared building blocks has a module in each of the three lanes.
- Something users know can be `shared` too, like Accounts, when most other domains need it.
- A tooling node has no lane to take a `kind` from, so give it one: `script`, or `infra` for deploy and CI code.

**The composition root** is the code that starts the app and wires the parts together: the server's entry file, the page frame, the file that registers every route. It imports nearly everything, so inside a product domain it would seem to tie that domain to all the others. Give it a domain of its own with the role `root`. It doesn't span lanes: each lane has its own entry point, so make one module per lane ("Storefront start", "Server start"). With only one lane, the domain owns the entry files itself.

Only the wiring goes there. An entry file that also holds the logic of an area is worth mentioning to the user.

## Tests

Tests are an attribute of the module they test, not parts of the map. Don't make a "Tests" node, and don't list test files in `exclude`.

- The build knows the usual names (`*.test.ts`, `tests/`, `test_*.py` and so on: the list is in [schema.md](schema.md#tests)). Add the project's own to `tests.patterns`: sample data, mocks, stories.
- Product code can sit in a folder with a test-like name: the pages of an exam app, a `LabTests/` folder. The `TESTS` lines name the folders whose name alone made files tests. Put the ones that hold product code in `tests.exclude`, or they leave the map.
- A module whose glob claims a test file keeps it. Any other test goes to the module that owns the file beside it that it's named after (`pay.ts` for `pay.test.ts`), or else to the module that owns most of the files it imports, or else to the module with the most code in the nearest folder.
- After building, read the `TESTS` lines. Each test placed by imports or by directory is a guess, and is listed with its module (the first 200; `build.mjs --check --json` has all of them). The ones marked `weak` come first and are the likeliest to be wrong. Tests placed by glob or by sibling are only counted. When one is wrong, name the file in the right module's `paths`.
- Shared test helpers land on whichever module they import most. That's fine: nobody reads the map for them.
- `node "…" holds only test files` in the warnings means a Tests node is left over. Take it out.

## Leave `level` out

The build works the level out from the parent: no parent is a system, a child of a system is a domain, and anything below is a module. Set `level` only when that is wrong, which is nearly always the small repo above, whose top nodes are domains.

## Covering the files

- Put globs on the nodes that own the files: modules, thin domains and tooling. Leave `paths` off systems and split domains. A broad glob there catches every file you forgot, so nothing shows up as unassigned, and the files sit loose beside the parts, under "No lane" or "No role".
- The deepest match wins, and between nodes at the same depth the more specific glob does. So a glob for one file beats a glob for its folder, and you rarely need `exclude`.
- After building, look at `unassigned, by directory`, and give each sizeable directory a home or an `ignore` entry. On a first map, go on until it's 0.
- `ignore` is for things that aren't the system: generated clients, vendored copies, one-off data dumps. It's not for tests, which find their module, or for scripts, which belong in the tooling node.

## Summaries

One sentence, about responsibility, in the codebase's own vocabulary. "Creates orders, takes payments and gives refunds" beats "Contains order-related services". Mention the framework only at the top level: in `project.summary`, or in system summaries when the map's audience is developers. For everyone, node summaries say what a part does, not what it's built with ("Plain language" in writing-descriptions.md). Say what it does today: if a part is mostly placeholders, the summary says so ("Say what it does today" in writing-descriptions.md).

A domain's summary is about the area ("Paying for a basket, following an order and getting a refund"). A module's is about its side of it ("Where customers pay and follow their orders").

## Flows

Pick the 1–3 things the system exists to do (take an order, run a nightly job). Trace them through the modules in 3–7 steps from the user or trigger to the final side effect. This is where capabilities go. Check that consecutive steps are actually connected by an import, HTTP or explicit edge; if not, add the missing edge. The flow should make the system's main path obvious to someone seeing it for the first time. Steps name modules or files, never a test file: tests have no card.

## How the boards read

- **The top level and a system's board** have a column per role: Root, Product, Shared, then External, then Tooling.
- **A domain's board** has a column per lane, in the order you declared them. A module with no lane goes under "No lane".
- A column shows only when something is in it, and a board whose cards all belong in one column has no headings.

## Sanity checks before you finish

- Does a system's board tell its story: where it starts, what it offers, what that is built on?
- Does each domain's board read left to right, from the caller's lane to the callee's? Links that run back (shared code importing a page) are worth a look.
- Could you say each product domain's name to a user of the product?
- Does any domain hold a single module? Fold it into the domain.
- Is any chip connected to almost everything? It's the composition root (`root`), a shared kit (`shared`), or a sign the boundary is wrong.
- Are there links you didn't expect, like the storefront importing server code, one domain reaching deep into another, or production code that imports a test file? Mention them to the user; they're often the most valuable finding.
