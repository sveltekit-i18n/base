# AGENTS.md

Behavioral guidelines for LLM coding assistants working on
**`@sveltekit-i18n/base`**. Applies to Claude Code, Cursor, Codex — anything
that drives commits, PRs, or file edits on this repo.

**Precedence:** These repo rules override individual LLM memory or personal
preference. If your own memory conflicts with this file, follow this file.

**Tradeoff:** These guidelines bias toward caution, correctness, and not
breaking a published library over speed. For trivial tasks, use judgment.

---

## The package

`@sveltekit-i18n/base` is the **core**, parser-agnostic engine of the
[sveltekit-i18n](https://github.com/sveltekit-i18n/lib) ecosystem. It owns
translation state, loading, caching, route matching, and preprocessing — but
**not** message interpolation, which a pluggable parser provides. Its
repositories:

- **`base`** (here) — core, parser-agnostic, zero runtime deps.
- **`lib`** (`sveltekit-i18n`) — `base` pre-wired with `parser-curly`.
- **`parsers`** — `parser-curly` (the [Curly Message
  Format](https://curlymessage.dev)), `parser-icu` (ICU), `parser-mf2`
  (Unicode MessageFormat 2), `parser-i18next` (i18next's syntax),
  `parser-fluent` ([Fluent](https://projectfluent.org)).
- **`extensions`** — official extensions for the `config.extensions` pipe
  (e.g. `extension-stores`).
- **`typegen`** — `@sveltekit-i18n/typegen`, the Vite plugin that generates
  the translation schema that `config.schema` and `SvelteKitI18n.Register`
  read.
- **`sv`** — `@sveltekit-i18n/sv`, the Svelte CLI add-on that sets
  sveltekit-i18n up in a SvelteKit project (`npx sv add @sveltekit-i18n`).

## Tech stack (ground truth — do not assume otherwise)

| Aspect | Reality |
|--------|---------|
| Language | TypeScript, ESM (`"type": "module"`), `strict: true` |
| Package manager | **npm** with `package-lock.json` (no pnpm/yarn) |
| Build | `svelte-package` → `dist/` (per-file ESM + `.d.ts`; rune modules ship UNCOMPILED) |
| Tests | Vitest + `vite-plugin-svelte` (compiles `.svelte.ts` and the test components), environment `node` (`happy-dom` for `kit.spec.ts`); every suite runs twice, the rune modules compiled for the server and for the client (which also resolves with the `browser` condition, so `svelte` runs effects and `#kit-*` picks the browser half), except `async.spec.ts`, which runs only in a third project, `async`: a client compile in `happy-dom` that compiles the `*.async.svelte` components with `experimental.async`; each project aliases the `#kit-*` imports to the source it runs, and `tsconfig.json` maps them with `paths` |
| Lint | ESLint 10 flat config (`eslint.config.js`): typescript-eslint 8 type-checked + `@stylistic` + `import-x/no-extraneous-dependencies` |
| Runtime peer | `svelte >=5` (runes; no `svelte/store`); Svelte's async mode (`experimental.async`, `fork()`) is supported from Svelte 5.58.1 |
| CI | `.github/workflows/matrix.yml` — the family's test matrix, which every repository's `tests.yml` calls (`uses: sveltekit-i18n/base/.github/workflows/matrix.yml@master`) with its own commands: the suite on Ubuntu on Node 22, 24 and 26, on Bun and on Deno; a smoke test on macOS (Intel, `macos-26-intel`, as GitHub often finds no Apple silicon runner) and on Windows (Node 24: the install, the build and, where the caller names one, its `smoke` command, which proves the package imports and runs one basic pass there), which a pull request leaves out, so it runs on a push to `master` and on a release, and whose macOS jobs queue one at a time per repository (`concurrency` with `queue: max`), as GitHub runs at most 5 in the organization and cancels what it cannot place; on a push a caller runs them apart, from a `platforms.yml` of its own that calls its `tests.yml` with `legs: platforms`, while `tests.yml` passes `legs: linux` on a push, so a job GitHub finds no runner for leaves the `Tests` badge, which the npm page shows, alone; a TypeScript 5.9 and a TypeScript 7 leg on Ubuntu, beside the lockfile's 6, after a build on the lockfile's (5.9 is the last 5.x, for the declarations sveltekit-i18n's docs promise from 5.4; 7, without a compiler API, runs only what calls the `tsc` binary); and ESLint without `--fix`. This repository calls it by path, so its own pull request runs a change to it; a change reaches every other repository the moment it merges, so it is also run from a pull request of a caller that points at the branch (`@<branch>`) before it merges; a pull request runs no macOS or Windows smoke test, so a change to those is run by dispatching `tests.yml` on the branch. `.github/workflows/tests.yml` — this package's commands, and `platforms.yml`, its smoke tests on a push (the suite and `test:dist`; the smoke test runs `dist.spec.ts`, the shipped artifact; 7 compiles the registry, the strict and the declarations programs); `bench.yml` — the benchmark of a pull request against its base, re-run by `bench-label.yml` when its `bench-accepted` label changes |

## Commands

| Command | Purpose |
|---------|---------|
| `npm install` / `npm ci` | install (respects `package-lock.json`) |
| `npm run dev` | `svelte-package` build in watch mode |
| `npm run build` | `svelte-package` build to `dist/` |
| `npm test` | vitest suite (runs `build` and `typecheck` first) |
| `npm run test:dist` | builds, then tests the SHIPPED artifact (`tests/specs/dist.spec.ts`) |
| `npm run typecheck` | `tsc --noEmit` over `src`, `tests` and the root `.ts` configs, then over `bench` (`bench/tsconfig.json`, which alone allows a `.ts` specifier) |
| `npm run lint` | `eslint --fix .` (also the pre-commit hook, via `simple-git-hooks`) |
| `npm run prepare` | installs the git hooks (`simple-git-hooks`); npm runs it automatically after `npm install` |
| `npm run bench` | the benchmark of this tree; `-- --compare <dir>` measures it against the package checked out at `<dir>` |

## Repository map

| Path | Role |
|------|------|
| `src/index.ts` | entry — re-exports the class and public types |
| `src/I18n.svelte.ts` | `class I18nCore` + the exported `I18n` facade — the runes-based core (state, loading, orchestration, extension pipe) |
| `src/utils.ts` | pure helpers (`translate`, `sanitizeLocales`, `matchLocale`, `textDirection`, `toDotNotation`, `serialize`, `fetchTranslation`, `testRoute`, `matchLoaders`) |
| `src/exports/utils.ts` | the published `/utils` subpath — a facade re-exporting the reusable helpers and the `DotNotation` type |
| `src/exports/kit.ts` | the published `/kit` subpath — `defineI18n`, `translatePathnames`, `localeDomains` and the `Kit` types |
| `src/kit/define.svelte.ts` | `defineI18n`: negotiation, the universal `load`, `use()` and `get()` |
| `src/kit/backend.ts` / `backend.browser.ts` | the server half (`handle`, the server `load`) and the stub `#kit-server` resolves to under `browser` |
| `src/kit/env.ts` / `env.browser.ts` | `BROWSER`, resolved through `#kit-env` |
| `src/kit/types.ts` | the `Kit` namespace — the event shapes it reads and the exports' types |
| `src/kit/internal.ts` | the unpublished types between the factory, the server half, the translated pathnames and the domains |
| `src/kit/pathnames.ts` | `translatePathnames`, the value `options.pathnames` takes: the matcher behind `reroute`, `delocalize`, `localizePath` and the canonical pathname the wiring loads |
| `src/kit/domains.ts` | `localeDomains`, the value `options.domains` takes: the locales of a host and the origin of a locale, behind the negotiation, `delocalize` and `localizeHref` |
| `src/logger.ts` | `loggerFactory` + module-level `logger` singleton + `setLogger` |
| `src/types.ts` | all public/internal types |
| `tests/specs/index.spec.ts` | the suite |
| `tests/specs/kit.spec.ts` | the `/kit` suite, in `happy-dom` |
| `tests/specs/async.spec.ts` | `t` under Svelte's async batching and `fork()` — the `async` project only |
| `tests/components/` | the Svelte components `kit.spec.ts` mounts, and the `*.async.svelte` ones `async.spec.ts` mounts |
| `tests/specs/dist.spec.ts` | shipped-artifact checks — runs only via `npm run test:dist` |
| `tests/specs/bench.spec.ts` | how the benchmark reads a row against the base (`bench/compare.ts`) |
| `tests/specs/registry.spec.ts` | compiles the `tests/types/registry/` fixtures with `tsc` |
| `tests/types/registry/` | type fixtures of the schema registry — programs of their own, outside `typecheck` |
| `tests/specs/strict.spec.ts` | compiles the `tests/types/strict/` program with `tsc` |
| `tests/types/strict/` | the shipped declarations under the options an app may add to `strict` (`exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`) — outside `typecheck` |
| `tests/specs/declarations.spec.ts` | emits the declarations of the `tests/types/declarations/` program with `tsc`, then compiles `exact.ts` against them under `exactOptionalPropertyTypes` |
| `tests/types/declarations/` | a library exporting an extension typed by an `Operator` and an instance piped through it, against the shipped declarations, and `exact.ts`, a program reading what it emits — outside `typecheck` |
| `tests/utils/tsc.ts` | `compile()`: runs `tsc` over a program under `tests/types/` |
| `tests/specs/cost.spec.ts` | the checker's cost of a `t`/`l` call, counted in the `tests/types/cost/` probe |
| `tests/types/cost/` | the probe program — outside `typecheck`, compiled in process by `tests/utils/cost.ts` |
| `tests/data/` | `CONFIG` + JSON fixtures + `getTranslations()` |
| `docs/README.md` | public API reference — keep in sync with code |
| `dist/` | generated build output — never hand-edit |
| `vitest.config.ts` / `vitest.dist.config.ts` | test runner configs — one project per compile, plus `async` (see the rolldown filter workaround note inside) |
| `bench/` | the benchmark: `run.ts` runs it, one process per project and sample, and `compare.ts` reads each row against the base; `counts.ts`, `sizes.ts`, `checker.ts` (with the `types/` probe), `times.ts`, `page.ts` (which mounts `Page.svelte`), `heap.ts` and `kit.ts` measure its rows |
| `vitest.bench.config.ts` | the benchmark's runner config — one project per run, aliased to the tree it measures |
| `BENCH.md` | the benchmark of the last release, written into its release commit by `publish.yml` |

## Architecture you must respect

- **Runes-based core.** All state lives as `$state`/`$derived` class fields in
  `src/I18n.svelte.ts` (the config as `$state.raw`, and both tables as one
  `$state.raw` per locale, `#locales`, which `#write` replaces for the locales
  a write changed alone: Svelte orders the writes two batches make to one
  signal and keeps the later one, so a single state for all locales would let
  a write to one locale replace what a `fork()` wrote to another. `#shown`, the
  one state every write to a table replaces, holds both public tables as that
  write left them; a read assembles them again only when a locale's state
  holds something else, in the order the locales' first tables landed, so a
  discarded `fork()` leaves each in place. A tracked read of a table whole
  follows the state of every locale held; any other one checks one state per
  group (`#groups`), and gives `#latest` where each shows what was last
  written: the first writes one call makes are one batch's, and no other batch
  wrote those locales, so a view shows them all or none, while a locale
  written again is a group of its own. `t` for an active locale is a `$derived` over
  the states of that locale and its fallbacks alone, of which a call reads a
  fallback's only for a key the locale lacks: a write to another locale
  leaves `t` alone, since a `t` it changed would hold back every later batch
  that awaits `t`. What a `$derived` gives for the tables and for `t`, a
  plain method gives too (`#assembled`, `#boundTo`), and only a read under
  `$effect.tracking()` takes the `$derived`: a server keeps the first value
  of one created while a component renders, and before Svelte 5.52 of any, so
  no write and no untracked read may go through it. `t` is kept beside the
  active locale's tables with the `version` of each table it reads, never
  the table, or two locales that fall back to each other would keep every
  replaced one alive. A locale's state is made plainly on its first write,
  never in an `$effect.root()`: Svelte keeps a reaction from following a state
  made while it runs, so one that makes an instance and writes it does not run
  again for its own writes. One that wrote a locale first in an instance made
  before it follows that locale through what the constructor made: every
  tracked read, a call of a held `t` or `l` included, takes a `$derived` of
  the instance or `#shown`. Async mode has a `$derived` follow the
  `$derived`s it makes, never the states, so an instance a reaction made
  (`#owned`) reads its tables without one. `l`, and `t` while no locale is
  active, are accessors over a memo kept with the assembled tables, since
  `$effect.tracking()` is true inside a `$derived` (before Svelte 5.19.8 not
  in one read outside an effect, which is why an untracked read of the tables
  reads `#shown` too): a tracked read
  follows every locale's state, as only those tell a `fork()` that commits
  after a later write, and any other read follows `#shown` alone, so it costs
  the same however many locales are held. All of it holds under Svelte's
  async mode (`experimental.async`, `fork()`) from Svelte 5.58.1, the first
  whose `fork().commit()` keeps, per signal, the later of two batches' writes:
  on an earlier Svelte nothing is promised under async mode, and nothing in
  the core exists for one. Deep
  state would hand proxies to loaders, `preprocess` and `snapshot()` in the
  browser) — a `.svelte.ts` module compiled by the CONSUMER's
  bundler, not at publish time. The public surface is one reactive instance:
  properties (`locale`, `locales`, `loading`, `initialized`, `translations`,
  `rawTranslations`), reactive functions (`t`, `l`), `fallbackLocales`, which
  is reactive when called, promise-returning
  methods (`loadTranslations`, `preload`, `loadNamespace`, `loadConfig`,
  `setLocale`, `setRoute`) and the synchronous `addTranslations`, `snapshot`, `hydrate`,
  `invalidate` and `destroy`.
  There are no stores and no `.get()` duals — reads are plain
  property/method access and are reactive wherever reads are tracked.
  On the server Svelte memoizes a `$derived` only when it is created during a
  render, which the core's instances are not, so what a derived walks over
  every loader is memoized by identity (`locales`), and a cache of per-config
  state is keyed by the config it read, never reset by the config's writer: a
  discarded `fork()` keeps plain fields but not the state write.
- **Loads are imperative, awaitable, and deduplicated.** `setLocale`/
  `setRoute`/`loadTranslations`/`loadNamespace` start loads directly and
  return the promise of the MATCHING load — the in-flight key is what a
  trigger SELECTED (locale, then each loader and params signature) and the
  route it came from, so concurrent duplicates join instead of fetching twice,
  a namespace load never joins an unrelated route load, and no load hands a
  trigger what a loader delivered or threw for another route — a loader
  receives the route. A trigger joins a
  load under its key only while that load delivers everything the trigger has
  to fetch — nothing severed, nothing left out. A trigger that joins no load
  still shares, per loader, the fetch in flight for the same params and route
  (`#fetches`, registered before any loader of the load runs; one that
  delivered stays until a load waiting on it applied or parked the delivery,
  while one that failed, and one of a `cache: false` loader, leaves with its
  outcome, so the next load runs that loader again): each load that waits on a fetch gets its outcome, `#sever`
  cuts it off for all of them, and its control flow is reported once
  (`#reported`); `loading` is
  derived from the set of in-flight ACTIVATING loads. A warm load
  (`loadTranslations(…, { activate: false })`, and every `loadNamespace`,
  which selects by namespace and ignores `routes`) only fills the tables: it
  writes neither the requested locale nor the route, never activates on its
  own, counts towards `loading` only once an activating trigger joins it, and
  never evaluates `cache` expiry: it fills the tables and leaves their
  freshness to the activating triggers, which the `cache` docs promise.
  `preload()` is the request of a navigation that may never commit: it shows
  nothing — its own load (`uncommitted`, until a trigger joins it) fills only
  a loader that delivered nothing yet, into a namespace nothing shown names,
  nor a namespace above it — no seed, plain hand-off or other loader's
  delivery, in the active locale and its fallbacks for any of them (`#unshown`,
  by `namespacesIn` over `rawTranslations`), and parks what would replace what is
  shown, dropping a `cache: false` loader's, which its token still carries — but it judges freshness
  as a request — it evaluates expiry, ends a hand-off's pass (`#handedOff`)
  and runs a `cache: false` loader — and starts or joins exactly what a warm
  load would, except a load holding a `cache: false` fetch that already left
  `#fetches` (it delivered before the request). It resolves to a token: a
  frozen empty null-prototype object, whose state (`Preload`: config,
  `#epoch`, locale, route, the `answers` — what each request delivered and
  what its loader showed then — and the `earlier` loads of another route
  holding a fetch of an answered `cache: false` loader) lives in
  `#preloads`, a `WeakMap` keyed by the token. `#load` deletes the entry as it
  reads it, used or ignored, so a pass that keeps a read token retains
  nothing; a token serves the next
  activating call of the same locale, route, config and `#epoch` (bumped by
  `invalidate()` and a reconfiguration, never by expiry: the preload judged
  the window at its own request), which then evaluates no expiry. An
  answer serves while its loader still shows what it showed then or the
  answer itself, and, for `cache: false`, while no `earlier` load still in
  flight holds an unsevered fetch of it. An answer the loader shows whose
  record an expiry since dropped is recorded again (`#rerecord`), and its
  window stamped — its locale's, or the loader's own — without applying it
  again. The call claims an answer not yet
  shown as a `handed` `Unparked`; with nothing else to fetch it applies at
  once, and otherwise lands with the rest. At the settle a handed claim whose
  loader shows neither what it showed then nor a delivery of the same
  signature is severed, so the call fetches it again (`#resume`), and a
  seed's masked copy (`#addSanitized`) re-points `shown`, so a seed is no
  replacement. A `cache: false` answer from a fetch the preload shared or
  joined predates the request: the call shows it, then runs a warm
  `#refresh` of it, after the call's load settles, while the instance and
  its config stand, the loader still shows that answer (`#shows`: a seed's
  masked copy of it counts, through `#maskedFrom`) and its params are still
  wanted.
  There is no loader-trigger store,
  no promise purge, no `toPromise()`. A loader that throws fails soft: it is
  logged and the rest of the load lands. The one exception is SvelteKit's
  control flow — `redirect()` and `error()` below 500, told by shape
  (`isControlFlow`: an integer `status` from 300 to 308 with a string
  `location`, or from 400 to 499 with an object `body`, each an own property
  of a value that is neither an `Error` of this realm nor tagged `'Error'`), so
  nothing is imported from `@sveltejs/kit`; an
  `HttpError` of 500 or more (what a remote `query` throws on the client
  whenever the server failed with an `Error`) fails soft. A loader that states
  `required: true` (kept by `resolveLoaders` only when it is `true`, and no
  part of the loader's `id`) fails soft on nothing: `fetchTranslation` hands
  whatever else it throws to the load as control flow whose value is a
  `Loader.RequiredError` — a plain `Error` named `'RequiredLoaderError'`, told
  by that name and never by a class, with the loader's `locale` and
  `namespace` and the thrown value as its `cause` — so everything below that
  holds for control flow holds for it, in a warm load, a `preload()` and the
  load of a locale it is a fallback of alike, and nothing downstream tells
  the two apart. Once every loader of the load has
  settled, control flow rejects the load with the thrown value — the requested
  locale's before its fallbacks', each in `loaders` order. The locale
  does not advance, and the ACTIVATING calls that share the load fail — as do
  those of a load whose control flow a later call replaced. Every activating
  call records what it replaced (the requested locale, the route and their
  `#wanted` params) and joins `#calls`, the calls since the last one whose load
  resolved without failing; a failed call is undone, and dropped, while it is
  the last, so a later call that has not failed keeps what it asked for, and
  once that one fails too, both are undone. The undo is per field: a locale or
  a route nothing was asked for before stands, and `hydrate()` empties
  `#calls`, so a hand-off stands. `#rewant()` then wants the params the
  restored route asks for and drops the records of other params. The other
  loaders' deliveries are then applied and recorded as a warm load's are,
  filtered by `#wanted` after the undo, and `#settleUndo()` activates the
  restored request when nothing is left to fetch (a `cache: false` loader
  whose record holds the params counts as fetched) and no activating load of it
  is in flight that activates it or fails (a severed one, or one of a replaced
  config, activates nothing when it settles), and otherwise starts an
  activating load of it that nobody awaits — it joins a load of it still in
  flight, counts towards `loading` and reports its own control flow. It loads
  nothing when the undo put back the request that failed, nor when a loader
  it needs threw control flow for those params in the failed load or in a
  call the undo dropped (control flow an invalidation severed does not
  count): a failure never runs again by itself, and the next trigger loads it. Control flow is
  discarded — like a delivery, and logged at `debug` — when an invalidation
  severed that loader, and, for an activating load, when a later request
  superseded its locale or wants other params from that loader (a route that
  does not select it wants none); a resumed refetch that throws rejects the call after the rest has landed. A
  load whose data cannot be applied (a custom `preprocess` that throws) fails
  its activating calls as control flow does (`#failApply`), except that the
  route stands — the caller is on it already — for them and for every call
  before them, whichever undo reaches those later (`routeStands`), so
  `#settleUndo()` loads the restored locale there, and only when the undo
  changed the request: an undo back to the request (`Call.asked`: the locale,
  however it is spelled, and the route) of any call it undid whose route stands wants the params of that route again, keeps the records of
  what is shown and loads nothing, as that request is what failed. What failed
  to apply leaves `#parked`, and severs it from every load in flight that
  claimed it, so the next trigger fetches it again. Such a call never throws synchronously, even
  with nothing to fetch, and what `#settleUndo()` applies itself only logs a
  failure, never replacing what the failed load rejects with. A failed
  load rejects every caller that shares it and is reported through the logger
  once, by the load itself; a load nobody awaits never becomes an unhandled
  rejection.
- **`locale` advances after its load — last request wins.** Reading `locale`
  gives the ACTIVE locale; assigning it is a fire-and-forget `setLocale()`.
  Never surface a locale whose translations have not resolved, and never let a
  superseded load overwrite the most recently requested locale when loads
  resolve out of order — nor let a failed call's undo overwrite what a later
  call that has not failed asked for. A request for a locale nothing serves is
  no request: once a locale is known, it writes neither the requested locale
  nor the route (`#unserved`).
- **Loaders are lazy and run once per freshness window and route params.** A
  loader fires only when its `locale` matches and its `routes` match the
  current route (or it has no `routes`). A route arrives without
  `config.basePath`: `setRoute` and `loadTranslations` strip it once, on the way
  in (`withoutBasePath`, on a segment boundary), and nothing downstream strips
  again — not `hydrate`, the undo, `#resume`, `loadNamespace` or `loadConfig` —
  since stripping twice is not a no-op (`/repo/repo/x`). A load record names the loader that
  DELIVERED, never the namespace its data landed in: `#loaderRecords` maps the
  resolved descriptor to the signature of the params its routes captured, and
  a loader that threw records nothing. A plain hand-off (`hydrate()` without
  records) records the namespaces its data names instead (`#namespaceRecords`,
  null-prototype, keyed by user-supplied locales), which suppresses those
  namespaces' loaders without params. A seed (`config.translations`,
  `addTranslations()`) records nothing and starts no `cache` window: it lands
  in `#externalTranslations`, and its namespace's loaders still run and merge
  into it. A loader that delivers again — for new params, or for the same ones
  after expiry, `invalidate()` or as a `cache: false` loader — REPLACES what it
  delivered before: the namespace is rebuilt from `#externalTranslations` and
  each loader's last delivery (`#deliveries`), so no key its source dropped
  survives and a sibling keeps its part. A seed masks what a loader delivered
  before it in that loader's `#deliveries` entry — what its merge overwrites
  (`maskTranslations`) and, wherever `#preprocess` dot-notates, what shares a
  dot-notated key with it however either is spelled (`maskOutputKeys`, which
  takes the shadowed leaf from `rawTranslations` too) — so a
  rebuild, which lays the seeds under every delivery, keeps it on top until
  that loader delivers again. Last request wins for params too: every ACTIVATING
  trigger records the params it wants per matching loader (`#wanted`), and
  none (`null`) of every other loader,
  even one that joins a load or fetches nothing, and a delivery for other
  params is parked (`#parked`, the latest per loader, as a router keeps one
  preload) instead of applied — a warm load wants nothing, so neither it nor a
  load of a loader the route does not select replaces what is shown, nor what
  that loader delivered for other params (only a delivery for no params,
  `loadNamespace()` off the loader's routes, replaces that). Parking stamps the
  window the loader is under — its locale's, or its own — so parked data lives
  within the `cache` window. The activating trigger that wants parked params CLAIMS them
  for its load (`unparked`), as does a warm trigger of those params while the
  loader has no delivery — it fills from the park as from a fetch of its own,
  and never refreshes what a loader shows — and leaves them parked: no later park replaces a
  claimed delivery, and every other trigger still finds it there, so nothing
  fetches those params again. The load applies what is still parked through
  `#applyWanted` after any undo — a failed call leaves it parked. With nothing
  left to fetch the trigger applies it at once, so a preload's data shows at
  commit without a second fetch. `#record` drops a parked delivery its params
  were recorded for since (a newer load or a hand-off), and the claiming load
  then applies nothing of it; invalidation drops what is parked with the
  records and severs what a load claimed as it severs a loader the load runs,
  so an activating load fetches it again (`#resume`) and `destroy()` applies
  none of it; nothing of a `cache: false` loader is parked. Within the same
  params the last request asked wins, whichever load lands last: an activating
  trigger counts itself (`#asking`, `#reask`) on what the loads in flight from
  its route fetch of those params — read off `#inflight`, since a
  `cache: false` fetch leaves `#fetches` as it delivers, before its load
  settles — and on what each loader it fetches nothing of
  shows for them while a load of another route fetching them is in flight; a
  fetch started since carries the count, and a claim or a token's answer
  takes it as the call is made
  (`Delivery.asked`); `#applyWanted` drops a delivery of the params a loader
  shows for a later count. A warm load asked after a request ties with it and
  replaces what it shows. An undo counts the request it puts back on the
  loads in flight from its route alone, so what that request fetches
  outranks what the undone calls fetched of the same params, and the rest of
  an undone call's load lands as a warm load's does. Per-locale expiry (`config.cache`, default
  `Infinity` — never expires) and `invalidate(locale?, namespace?)` drop that
  bookkeeping so the NEXT load trigger refetches; a namespace invalidation
  leaves `#loadedAt` alone, so no table outlives the window. A loader whose
  `cache` is a number has a window of its own (`#loaderLoadedAt`, stamped with
  its first data as `#loadedAt` is, a hand-off's included): the locale's stamp
  and expiry leave it alone, and the plain hand-off's record of a namespace
  only such loaders load, while its own expiry (`#expire`, evaluated by the
  same triggers for the requested locale and its fallbacks) drops that
  loader's bookkeeping alone — but for the plain hand-off's record of its
  namespace, which also held back the other loaders of that namespace, so
  those run early, never late — and any invalidation that covers the loader
  ends its window. `cache: 0` is such a window, not `false`: the loader is
  recorded, parked and handed off as any caching loader is, and is stale at
  every activating trigger. Invalidation also
  severs the matching loaders of in-flight loads, per loader — a load that
  lost a loader discards that loader's data when it settles, while the rest of
  it lands, so pre-invalidation data cannot resurrect the dropped bookkeeping.
  A load stays in `#inflight` until it settles, so a later invalidation,
  reconfiguration or `destroy()` still reaches the rest of it. An ACTIVATING
  load then fetches its severed part again (`#resume`) and activates once it
  arrives, so a trigger's promise keeps meaning "loaded" when it resolves (a
  refetch that throws control flow rejects it, and control flow another of its
  loaders threw rejects it without the refetch); each call resumes once — a
  refetch severed again is left to the next trigger, unless a call that joined
  it has not resumed yet — and stands down when
  the instance was destroyed or the config was replaced. Once a later call
  asked for another locale or route, it waits for the calls since its own
  (`Call.settled`): it stands down when their request stands and resumes
  when their undo puts its request back. A load of which a later request wants
  other params from a loader it ran or claimed (or none, of one it asked
  params of), or whose control flow a later request superseded, resolves
  without activating at once, and `#settleUndo()` loads its request should an undo put it back. A warm load never resumes. A loader must not await a load of its own instance for the route
  it was called with: that load can be the one awaiting the loader. A load of
  another route (the navigation a remote `query`'s `redirect()` awaits) is
  its own. The loading calls — `setLocale`, `setRoute`,
  `loadTranslations`, `loadNamespace` and `loadConfig` — and `addTranslations`
  and `hydrate` read the state they write untracked, so an `$effect` may call
  them. Neither expiry nor `invalidate` ever removes displayed translations
  or starts a load by itself. Don't break load-once semantics. The one opt-out
  is a loader with `cache: false`, whose source caches: it runs on every
  trigger that selects it, writes no `#loadedAt` stamp and is outside expiry.
  Its record only names what it delivered — for the snapshot, and for
  `loadNamespace` off its routes — and keeps no trigger that selects it from
  running it. Only a hand-off suppresses it, through `#handedOff`, for the
  pass the envelope arrived with — until an activating trigger asks for
  another locale or route, a `preload()` runs, or `invalidate()` covers it —
  and only a `preload()` token keeps the call it is handed to from running it
  again. `config.cache: false` makes every loader that states no `cache` of
  its own such a loader, once, as the config is read (`cachedBy`, which the
  core and `/kit` both call), so nothing else reads the config's `false`; a
  loader that states a number keeps its window under it.
- **The SSR hand-off is a pair.** `snapshot({ records: true })` serializes the
  data, the records of the loaders that delivered it (their `id` and params
  signature — never a reference), the active locale and the route;
  `hydrate()` resolves each id to a loader of its own config and stores the
  record under that reference, so the records keep one kind of key; the
  record of a `cache: false` loader also hands it off. A hydrated loader's
  namespace becomes its delivery, so its next fetch replaces it, while `seeds`
  carries what was seeded into the namespace of any recorded loader or any
  loader that captures params, which the client displays and keeps as a seed,
  so it outlives the delivery and survives the namespace being left out; data no record names is
  displayed but records no namespace, so whatever the envelope does not cover
  loads again instead of going missing. An envelope without `records` is a
  plain hand-off, the only writer of `#namespaceRecords`: it
  records every namespace its data names and hands off the `cache: false`
  loaders of those namespaces. The plain `snapshot()` therefore leaves out a
  namespace none of whose loaders delivered and no hand-off named — its
  seeded data would otherwise suppress the client's loaders.
- **A loader receives plain data.** `Loader.Props` holds strings and plain
  objects of strings: the locale, the route, and whatever else a loader is
  handed later. Never an `event`, a `fetch`, or any `@sveltejs/kit` type. That
  keeps a loader an ordinary async function the consumer can back with anything,
  a SvelteKit remote `query` included, with no code here. It also keeps
  SvelteKit's rule that a query may not read `event.url`, `params` or `route`
  away from this package. Anything that crosses the SSR boundary (the snapshot
  payload) is plain data for the same reason: SvelteKit serializes it with
  `devalue`, which rejects functions, class instances and an own `__proto__`
  key.
- **Parser is injected, never imported.** `translate()` calls
  `config.parser.parse(value, params, locale, key)`. `Parser.ExtractParams` is
  the build-time half of that contract and deliberately not a member of
  `Parser.T` — a message scanner on the runtime parser object could never be
  shaken out of a browser bundle — so a parser ships it as a separate export
  (which ESM and `sideEffects: false` let a bundle drop) and the core never
  calls it; so is the optional `Parser.ExtractSelectors`, the selectors over
  a parameter a message states, for a catalogue checker.
  `Extension.Documents` is the same half of an extension that renders
  structured values: a separate export the core never calls, and of
  `SvelteKitI18n.Register` the core reads `schema` alone, never `documents`.
- **`config.extensions` is a construction-time pipe.** The constructor returns
  the instance folded through the extensions left to right, so
  `new I18n(config)` evaluates to the last extension's output; `loadConfig()`
  strips the property and never re-pipes. Because a class cannot annotate its
  constructor's return type, the exported `I18n` is a typed facade over the
  local `I18nCore` class (a construct signature folds the type through the
  tuple); the same exported name is also the instance TYPE. The raw class is
  deliberately not exported. Extensions run after the synchronous prefix of
  the config load — they receive a configured instance. An extension typed by a
  fixed return type ERASES the instance's type parameters: that surface is typed
  by the extension, so neither `config.schema` nor the locale union survives it.
  An extension whose output depends on its input declares that with an
  `Extension.Operator` — an interface expressing `output` through
  `this['input']`, applied by `Extension.Apply` and carried as a type-only brand
  by `Extension.Generic`. A generic FUNCTION signature cannot carry that
  dependency: reading one instantiates its type parameters at their constraints,
  so the pipe would fold `unknown` and erase the surface outright. The brand's
  key, `'~operator'`, is a contract: an extension's emitted declaration spells
  it out, and a declaration whose key `Piped` no longer reads types its
  instance as `any`, so it never changes within a major.
- **`config.schema` types `t`/`l`, at construction time and type-only.** It
  narrows keys and payloads from the config that reaches the constructor; only
  its TYPE is read, so the slot may hold an empty value
  (`{} as TranslationSchema`), and a schema whose keys are not a closed set
  degrades to plain `string` keys rather than rejecting every call. The app
  may instead register its schema once in the global
  `SvelteKitI18n.Register` interface (`declare global` in `types.ts`, empty in
  every copy of the core; `Schema.Registered` reads it). `Schema.FromConfig`
  decides the precedence: a stated closed schema wins, a stated schema without
  a closed key set (`schema: {}`) opts out to plain keys, and only an absent or
  `any` slot (a plain `Config.T` annotation) reads the registry; it
  distributes over a union of configs, and with nothing registered every
  config types exactly as it did without the registry. The registry is read
  there only — the `I18n` type parameters keep `never` as their default, so a
  library's declarations built without a registration carry none — and a
  library never registers. This package ships the slot and the registry, not
  the generator that fills them — never document a CLI or a plugin as if it
  shipped here.
- **Locales ride a fourth class type parameter**
  (`I18n<ParserParams, ParserOutput, TranslationSchema, LocaleUnion>`), not an
  intersection. The loader locales, `initLocale`, a `fallbackLocale` that is
  a locale (a map feeds nothing) and
  `translations` keys a config spells (`defaultLocale` feeds nothing) narrow
  the inputs (`setLocale`,
  `loadTranslations`, `loadNamespace`, `preload`, `invalidate`, `l`,
  `fallbackLocales`, assigning `locale`) and the reads (`locale`,
  `locales`, the locales `fallbackLocales` returns) alike; the translation
  tables stay `string`-keyed. The union stays OPEN (`L | (string & {})`) — a completion
  hint, never a constraint, since a locale can arrive from a URL, a cookie or
  an `Accept-Language` header — and that openness is what keeps a narrowed
  instance assignable to and from a plain `I18n`. One dynamic source degrades
  the whole union to `string`: a half-known set would complete some locales
  while silently hiding the rest.
- **`/kit` is wiring over the public surface.** `defineI18n(config, options)`
  returns `handle`, `load`, `use` and `get`, and reaches the core only through
  the instance's public members, but for `pagePreload`, which `I18n.svelte.ts`
  exports and no entry re-exports. One `load` serves both layout files, split by
  `'cookies' in event`; the server branch reads `url` before any return (a
  load re-runs on a navigation only for what it read) and sends the tables on
  a page render only, the locale and the route on a data request, and marks a
  page render whose locale the translated pathname (on a host `domains`
  lists, only the locale its pattern pins) or `preferredLocale` gave
  (`preferred: true`), never a data request; when a server `load` exists, `preferredLocale` runs in the
  browser only on a root error page SvelteKit renders without its data (the
  universal event says nothing of whether one exists). The server
  builds an instance per page render, and the universal branch of that render
  takes it over: `take` finds it by the payload object the server branch
  returned, which SvelteKit hands to the universal load of the same request,
  and hands it out once. That branch still loads, so a loader that failed soft
  is retried, and hydrates nothing. A config with a `cache: false` loader
  (its own `cache: false` makes one of each loader without a `cache`),
  whose hold-back only a hand-off gives, and a pass without that object (no
  server load, a copied payload) build their own instance, from the snapshot
  when there is one. The browser keeps one per tab, and only the
  pass that builds it activates — every later pass is a `preload()` of one
  target, since it may be a hover, and keeps the token on the pass; the
  commit hands it on, to the switch (`loadTranslations`) and to the stay
  (`setRoute`). A pass whose payload carries tables is a navigation to a
  prerendered page, whose data file is its page render's data: its preload is
  `pagePreload`'s, which starts and joins what `preload()` would, but whose
  fetches take from the payload (`#carriedBy`) what a loader delivered to the
  build instead of running it — a loader whose window is `Infinity`, recorded
  for the same params, alone in its namespace and locale, and with no seed
  there. It is bound to the `#epoch` the instance has once the extensions ran,
  so an `invalidate()` or a reconfiguration ends it for the tab, and gives way
  to a `preload()` an extension put in place of the instance's own. It never
  hydrates: a hand-off activates, and the pass may be a hover. A pass that builds it and hydrates nothing, for a config
  with a `cache: false` loader, keeps the tables its activation left
  (`tab.activated`, never in `data`, which the app may hold in deep state),
  and the first commit takes that activation as its own — calls nothing —
  while the instance still stands where it left it (`stands`): nothing
  `loading`, the answer active, `rawTranslations` the very object it left,
  and the route and the records of `snapshot({ records: true })` exactly
  those the activation leaves once every loader it selects delivered, one of
  them with `cache: false` and none without an id (a namespace or a record
  the snapshot leaves out moves them). A loader that failed soft, an
  activating load under way, anything that landed in between — a client
  `setLocale()`, `setRoute()`, `loadConfig()`, a warm load, `addTranslations()`
  or `hydrate()` — and an `invalidate()` of what the page loads move it, and
  the commit then loads as it would otherwise; a `cache` window that elapsed
  since the pass is left to the next trigger. The commit drops
  `tab.activated` as it reads it, so the tables it held do not outlive their
  replacement. `use()`
  activates at commit, comparing the
  server's answer with the last commit's (the per-result `tab` memory), so a
  client `setLocale()` stands until the answer changes; an answer given before
  the active locale changed changes nothing, and neither does one read from a
  prerendered file (a later pass carrying the tables) unless the build's
  pathname or `preferredLocale` gave its locale (`payload.preferred`). The locale a commit is still
  switching to (`tab.switching`) counts as the active one while the active
  locale is still the one it switched from — for the comparison and for the
  warm target — so the wiring's own switch is no client change, while a client
  `setLocale()` that lands meanwhile is. The last commit (`tab.commits`) owns
  the answer: once what it waits on settled (`tab.lapse`) — its switch, or,
  for a stay committed right after the commit that started that switch or a
  stay that carried it on, while that switch and its stays are still under
  way and the locale is where the switch started, that switch and every such
  stay (`switching.stays`) — a failure that left the tab short of
  the locale switched to gives the previous answer back (`answered()`, read
  as the tab stands whenever it is read), and the next commit with the same
  answer switches again. Short means the tab has not shown that locale since
  the switch started (`switching.reached`, which stays set), whoever's call
  landed it, an undo's included; a switch to the locale it started from fell
  short unless a call landed. A prerendered pass
  whose locale the build's `preferredLocale` did not give takes the tab's
  answer at its commit. A pass preloaded while a switch was under way (`pass.via`) that
  failed by its commit is current at the locale it saw and at either locale
  that switch's undo can put back: the one active as it started, or the one
  the tab was heading for then. The context key and the
  key of the pass in `data` are one `Symbol.for`. `initLocale` and
  `extensions` are stripped from the instances it builds: `initLocale` is a
  negotiation candidate instead, in a config without `defaultLocale`.
  `defaultLocale` stays on the instances and is the one default where the
  config states it (`fallbackLocale` is then no candidate). The wiring drives the core while
  `data.i18n`, `use()` and `get()` hand out what the extensions make of it. The server
  half and `BROWSER` resolve through the `imports` map (`#kit-server`,
  `#kit-env`) by the `browser` condition, so the exports are annotated from
  `kit/types.ts`, never inferred through a `#kit-*` module. No shipped path
  reads as a server-only or a remote module to SvelteKit, which judges a
  module by its path once the package's real path lies outside the app root's
  `node_modules` — within the app root for a server-only module (a vendored
  copy, a workspace whose root is the app), anywhere for a remote one;
  `dist.spec.ts` holds every shipped path to its patterns.
- **Translated pathnames are a pure map of the URL.** `options.pathnames`
  takes what `translatePathnames(table)` returns: a frozen object holding,
  under a registry-wide, versioned symbol, the binding the wiring calls with
  its config, so `define.svelte.ts` never imports `pathnames.ts` and an app
  that never imports `translatePathnames` ships none of the matcher; any
  other value but `undefined` and `null` is logged once and translates
  nothing. The symbol's version is a contract between copies of the package:
  it changes whenever the binding's `Setup` or `Translation` does. The table compiles, on
  first use and once per `defineI18n()`, into a trie per direction, matched as SvelteKit
  ranks its routes (static, then param, then rest, leftmost first) by walks
  that visit each node once, never by a regex. `reroute` reads the pathname alone and stays
  a pure function of the URL, as the browser caches it per URL. It serves a
  page only at a pathname `localizePath` gives it (`served`), trying the
  locales of the patterns that match the pathname, then what a locale without
  a pathname of its own gets — on a host `domains` lists, the locales of that
  host instead (`wantedOf`, as `localizePath` reads a locale) — so any
  other pathname a pattern takes (`/cs/about` beside `/cs/o-nas`) reaches
  `handle` as it is, and no prerendered file answers it in another locale;
  `delocalize` and the negotiation read every pathname a pattern takes. The
  wiring hands the core the pathname `reroute` serves (`canonical`, the base
  path kept, through
  `serverHalf` too), with or without a table, in the one spelling of the
  route SvelteKit renders (`routedPathname`: decoded as SvelteKit's
  `decode_pathname` decodes, which keeps `%25` and the reserved escapes in
  their case, then escaped again with the WHATWG path percent-encode set, so
  a pathname as the URL standard spells it is left as it is, and a malformed
  escape too), while `reroute` returns what `served` gives, so loader `routes` and the base-path warning read the
  canonical route, and a pathname that belongs to one locale is the first
  negotiation candidate, marked `preferred`. Segments compare decoded and come
  out percent-encoded, an empty segment matches nothing, and none of the
  functions throws: a pathname is visitor input.
- **Domains scope the negotiation by host.** `options.domains` takes what
  `localeDomains(map)` returns, bound as `translatePathnames()` is (a frozen
  object under a registry-wide, versioned symbol, read once per
  `defineI18n()` at first use, logged and ignored when anything else but
  `undefined` and `null`), so an app that never imports `localeDomains` ships
  none of it. The map's keys are origins, read by `URL`; its values a locale
  or a list of them, the host's own first, and a locale belongs to one
  origin. A host the map lists negotiates the same candidates among its own
  locales alone, and falls back to its first in place of `defaultLocale`, `initLocale`,
  `fallbackLocale` and the first locale served; each of those defaults passes
  over a locale the request refused (`q=0`, in the header or in what
  `preferredLocale` answers) while the request did not refuse every locale
  the pass negotiates against. That fallback is no
  visitor's choice, so it never sets `preferred`, or a prerendered page would
  carry the build's host into a navigation. A host it does not list (a dev
  server, a preview, the prerendering origin) negotiates as without
  `domains`. A host it lists reads a translated pathname among its own
  locales too (`Translation`'s `locales`, the host's own array, so the last
  reading is cached with the host it was read on): `reroute` serves a page there only at a
  pathname `localizePath` gives it in one of them, and a pathname it serves
  in one of them alone belongs to that locale for `delocalize` and the
  negotiation — never `preferred` unless its pattern pins it, as the host
  gave it — while one it serves in none keeps the locale its pattern pins,
  for a redirect to send to its host. A host is matched by its hostname (lowercased, one trailing dot
  dropped), never by scheme or port, in a `Map`, since a hostname is visitor
  input, and an origin the wiring writes (`localizeHref`) is the one the map
  spells, never the request's.
- **Preprocessing.** `addTranslations` applies `preprocess` (`'full'` default |
  `'preserveArrays'` | `'none'` | custom fn) via `toDotNotation`.
  `rawTranslations` is pre-preprocess; `translations` is post-preprocess. Keep
  both consistent. A merge preprocesses the incoming data alone and merges it
  into the table, so `#merged` collects, from each value the raw merge
  replaced (`mergeReplacing` tells, under its dot-notated key, each place
  where either value is an object, and never a leaf over a leaf), the keys
  the dot notation gave it and does not give what replaced it
  (`addReplacedKeys`, a walk of the two values side by side, which goes on
  only into a pair of children the dot notation walks one of: what a list
  lost with its length, an object inside one with a key, either with its
  shape) — none where the new value holds a leaf at every place the old one
  held one. `mergeWithout` then takes those keys out of the merge's own
  copy of the table, but for one the incoming data sets or the raw table
  still spells another way (`spelled`, which follows the key down the raw
  table and leaves a key that two of its keys could spell, or one of more
  than 16 segments, to the whole dot notation of the locale's raw table,
  built once per merge), so the work follows the replaced values, and reads the whole
  table only for such a key. The 16 is where the two cost the same, measured
  for 200 lost keys beside a table of 10,000, not a limit of §11: a key of more segments still loses what it should. A
  custom `preprocess` is handed the locale's merged raw table instead, and
  its output replaces the locale's table, exactly when a key was collected,
  lists read as `'full'` walks them; otherwise it is handed the incoming data
  alone, as before. Nothing is collected under `'none'`, whose table merges
  as the raw one does, nor for a locale the caller derives whole.

## Invariants — do NOT break these without explicit user sign-off

1. **Zero runtime dependencies.** `dependencies` stays empty; `svelte` is a
   peer dep. Adding a runtime dep is a blocking change — stop and ask.
2. **No breaking changes** to the public instance surface or `types.ts`
   exports. Consumers read `i18n.translations['en']['key']`, call
   `i18n.t('key')` in templates, and await the load methods.
3. **Parser-agnostic.** No imports from `@sveltekit-i18n/parser-*`.
4. **ESM-only (single ESM artifact, no CJS), npm for development.** The
   package targets Node 22+, Bun 1.2+ and Deno 2+: the source imports no
   `node:` module and touches no platform API beyond `Intl` and `URL` (the
   network is the consumer's loader), and the CI runtime legs exist to keep
   that true. `/kit` imports nothing from `$app/*` or `@sveltejs/kit` either: it reads
   SvelteKit's events by shape, and the consumer's toolchain resolves its
   `imports` conditions. Its only other platform APIs are the browser's:
   `navigator.languages` behind `BROWSER`, and `document` inside `use()`'s
   `$effect`, which never runs on a server.
   Reaching for a runtime-specific API is a blocking change — stop and ask.
5. **`dist/` is generated** — never hand-edit; never commit unrelated `dist`
   churn.

---

## The cycle at a glance

The sections below are the rules; this is the order they apply in.

1. **Understand.** Fetch the current state of the code, the PRs, the issues
   and CI rather than recalling it; ask about whatever is ambiguous. (§1)
2. **Plan.** Propose a non-trivial change in chat and put it through the
   design check. (§1, §4 step 1)
3. **Branch** from an up-to-date `master`, or stack on the branch in flight.
   (§7)
4. **Develop locally:** the minimum, surgical change, a failing test first
   for a bug, the docs it invalidates, then the build and the full suite.
   (§2, §3, §9, §13, §4)
5. **Show and ask.** Show the diff and the real test output; commit on
   approval, one concern per commit. (§5, §6)
6. **Push and open the PR**, with the real test results in its body. (§8)
7. **Review**, performance included; each finding is blocking or a note.
   (§4 step 3)
8. **Fix** blocking findings red → green as fixups and review each round's
   delta once its CI is green; fix notes in one batch; move findings outside
   the PR to a stacked PR or an issue; take a place that keeps drawing
   findings up the ladder. (§4 steps 5–6, §6, §3)
9. **Run it in a real host** when the change meets what its tests only
   simulate. (§4 step 7)
10. **Wait for green**, and check that the PR's title and body still match
    the diff. (§8)
11. **Offer for merge** with each step's outcome; the user decides, and the
    merge is pinned to the reviewed head. (§4)
12. **Release** only when asked, from a plan the user approved. (§4
    *Releases*)

## 1. Think before coding

**Don't guess. Don't hide confusion. Surface tradeoffs.**

- State assumptions explicitly; if unsure, ask. Clarifying questions belong in
  chat **before** mistakes show up in the diff.
- If multiple interpretations exist, present them — don't pick silently.
- For non-trivial changes, propose the plan in chat **before** touching files.
- **Refetch before reasoning, don't recall.** In long sessions, fetch current
  state (PR/issue meta, branch state, file content, CI status) instead of
  trusting memory. The user may have merged a PR, a hook may have touched files.
  In-session recall is a cache; the system is the source of truth.

## 2. Simplicity first

Minimum code that solves the problem. No speculative features or abstractions.
Validate only at boundaries (consumer config, loader output) — internal
contracts are contracts. That said, this library deliberately **fails soft** at
its public edges (see §11): missing config/parser, a throwing loader
(SvelteKit's control flow and a `required` loader aside), or a prototype-named key must degrade
gracefully, not crash.

## 3. Surgical changes

**Touch only what you must. Match existing style even if you'd write it
differently.**

- Don't "improve" adjacent code/formatting unrelated to the task.
- Don't refactor what isn't broken.
- Remove only the imports/vars/types **your** change orphaned.
- **A finding in the PR's own change belongs to that PR.** A defect the PR
  introduces, or one its code is the first to reach, is fixed in that PR,
  never moved to an issue or a follow-up. It leaves the PR only when it lies
  in another package or repository, when its fix changes a published surface
  or an invariant (which the user decides), or when `master` already has it
  and its fix is larger than the PR; it then goes on as the next point says.
- Notice unrelated dead code, a bug or a stale doc? Don't fix it in the same
  PR, and don't leave it in chat or in the PR's notes alone, where it ends
  with the PR. Once reproduced, a small fix that decides nothing gets a PR
  of its own, through the whole cycle, stacked on the current one (§7) — or
  off `master` when it lies in another repository or no branch is in
  flight; anything larger, or anything the user decides, gets an issue in
  the `lib` tracker with its scenario. Both are opened without asking. The
  PR that found it links either under `## Notes`. An impression not
  reproduced is neither.
  An issue takes the milestone of the release the current work lands in
  when that release would ship the defect, and the open line's (`3.x`)
  otherwise; the release plan (§4) lists what its milestone holds. It is
  opened with its labels as well, from those the tracker has: its kind
  (`bug`, `enhancement`, `documentation`) and every package or area it lies
  in (`base`, `lib`, `parsers`, `extensions`, `sv`, `examples`,
  `typescript`). Only a
  finding worth landing in a stable release counts: a defect a consumer of
  a published package, its docs, the examples or the site can meet — in
  behaviour, types or cost — or a gap in the repository's own checks. A
  nit, a matter of taste, or friction of the agent's own tooling or
  environment is neither; mention it in chat at most. Nor is a defect in a
  package outside the `sveltekit-i18n` organization (SvelteKit, Vite,
  `@sveltejs/sv-utils`, a parser's dependency): it gets no issue in the
  tracker, and is named in chat and, when the work opens a PR, under its
  `## Notes`.

## 4. Verify and review

**Every commit's tip is green.**

- Before each code commit: `npm run build` **and** `npm test` pass. Report real
  output — never claim done without running them.
- Type/lint/build errors never reach a commit, not even WIP.
- Doc-only changes skip the build and the review cycle below, but each
  statement is checked against the code it describes, and links resolve and
  markdown renders.

**Nothing merges unreviewed.** The goal is fewest bugs in the product; a
green suite only proves what it tests. Every change goes through this cycle:

1. **Design check before code.** For a non-trivial change, a small panel
   argues against the plan before any implementation, above all where it leans
   on behaviour it does not own (SvelteKit, Vite, a JS engine, `Intl`). A
   flawed design costs more than any code bug a later round catches.
2. **Develop**, verified as above.
3. **Review**, its scope picked by the change's risk and by the planned issues
   it touches or will meet. Each finding needs a concrete scenario (input →
   wrong output) and must survive independent skeptics trying to refute it.
   A finding that survives is **blocking** — a wrong result, a throw or state
   that outlives a call, an unbounded cost (§11), a type that breaks a
   consumer, a false statement in a document — or a **note**: anything else,
   such as a missing test or a wording. Every round also reviews
   performance, at runtime and in the type checker, against the base
   branch: what the change adds to a hot path (a `t`/`l` call, a parse, a load, a rebuild of the tables, an effect re-run), what it
   retains and whether that stays bounded, what it adds to the bundle a
   consumer ships, and what its types cost the checker. A performance finding
   needs the same concrete scenario as a bug, measured by count (calls,
   rebuilds, re-runs, instantiations, bytes) and by time: a benchmark of the
   base branch against the change at a stated input size (seconds per 10,000
   keys), run on one machine in one session, alternating between the two
   over repeated samples and reported with its spread. A test pins the
   count; a time threshold in the suite only catches a blow-up by orders of
   magnitude, since the CI matrix does not reproduce a timing. The `Bench`
   job runs `bench/` that way on every pull request that touches what it
   measures (the `paths` of `bench.yml`) and posts the table as its comment.
   A project of the branch that fails fails the job; so does the comparison —
   a count that grew, a time slower by more than 10% with its whole 99.9%
   interval above zero, a row gone missing, a project of the base that failed —
   unless the pull request carries the `bench-accepted` label (`bench-label.yml`
   re-runs the job when the label changes; where GitHub refuses the re-run, a
   push or a reopen of the pull request runs it anew). A time and a
   heap reading show the 99% confidence interval of their change, which a
   process that shared the machine with a busy neighbour hardly moves: one that
   holds zero reads `within noise`, whichever way the median went, and only one
   wholly on one side of zero reads as a change. A time reads `slower` or
   `faster` only when its median also moved by 3% or more, and `within noise`
   below that. A size that grew, any other
   time slower by 5% or more and a heap reading that grew, both beyond noise,
   are flagged for this review. `bench/compare.ts`, which reads a row so, is
   the same file, byte for byte, in every repository of the family: a change
   to it is made here, with its tests, and copied to the others.
   A hot path the rows do not cover gets a row
   in the same pull request. Performance work goes where consumers spend the
   most time: the most used scenarios and flows (a `t`/`l` call, a page
   render, a navigation, a load) are optimized as far as they go, first. A
   change that speeds up a rare or extreme shape is taken only when it costs
   those flows nothing measurable. When a measurement shows that a planned
   item does not pay off, the item is reported with that measurement before
   it is implemented, never done anyway.
4. **Ground every claim.** A reviewer proves an assumption from the source
   (the host's code, the engine's behaviour on every runtime the package
   supports) or by reproducing it — never from memory.
5. **Fix red → green** (§13), as fixups into the commit that introduced the
   defect (§6).
6. **Review the fix.** A fix is new code: each round of fixups for blocking
   findings gets a review of at least its own delta, and the rounds go on
   until one confirms nothing blocking. A round is reviewed only once every
   CI run on its head has finished and passed. Notes are fixed in the same
   PR, in one batch, and start no new round. From the third round that still
   confirms something blocking, the findings are first read together:
   findings that keep coming back in one place or of one kind mean the design
   is wrong there, and that place goes up the ladder (*Where a finding is
   settled*, below). A round of fixups that touches only
   prose (comments, JSDoc, docs, commit messages, the PR body) gets a
   self-check instead of another review round: the author checks each
   changed statement against the code, or reproduces it, on every version it
   claims to hold for, and the cycle ends once that check finds nothing.
7. **Run it in a real host** when a change touches how the package meets
   something its tests only simulate (SvelteKit's hooks and loads, Vite, a
   bundler): build and render one of `lib`'s examples against the local build
   before merge.
8. **Review the release.** Before every release, patches included, review
   its whole diff across the repositories, for the bugs that live between
   features no single PR contains. A release reviewed once and changed since
   gets a review of what changed, before its first publish.

The user decides when a PR merges; the cycle decides when it is ready to ask.
A PR is offered for merge only once the whole cycle has run on its final
head: every step that applies is done, the last review round (or the
self-check after a prose-only round) covered the last fix and confirmed
nothing blocking, and CI is green. The offer lists each step with its
outcome — the design check, each review round and self-check and what it
found, the real-host run (or why it does not apply), CI — so the user never
has to ask whether a review ran, along with any note left as it is, with the
reason, and every issue the PR opened, with why it was not fixed in the PR.
A step not run is named as not run, and the PR is not called ready until it
has. A merge, once the user asks for it, is pinned to the head SHA the cycle
last covered, so a later push cannot slip in.

### Where a finding is settled

- **Pin it first.** A blocking finding gets a test that reproduces it before
  its fix (§13).
- **No bends.** A fix does not emulate another host's quirk, model a
  library's internals, need a paragraph to justify (§12), or guard more than
  the code it guards. Such a fix goes up the ladder instead.
- **The ladder.**
  1. Fix it in place where the fix is clean — twice in one place at most.
  2. Redesign the place on its third blocking finding, or when a fix would be
     a bend: read all of its findings together and put two or three designs
     through the design check (step 1), then continue the cycle from its
     outcome, without waiting on the user.
  3. Change the contract — the documented behaviour — when no design is
     clean; the failed designs are the justification.

  The user is asked only when a step would change what this file leaves to
  them: the public surface, the PR's scope or an invariant.

### Releases

**Releases are planned across the family, never one package at a time.** A
publish cannot be undone, and `sveltekit-i18n` pins `base` and `parser-curly`
exactly, so a dependency released after it forces another release of it.

- **Plan before any publish, patches included.** For every package of the
  family (`base`, the parsers, the extensions, `typegen`, `sveltekit-i18n`,
  `sv`),
  list what `master` holds since its last tag and every fix planned or in
  flight that touches it (the issues of the release's milestone
  included), and decide for each: release now, or defer. Show that table
  in chat; nothing is published until the user approves it.
- **The plan is a table of every step.** Beside that table, the plan shows
  every step the release takes, each with who takes it and the steps it waits
  on: the issues to resolve, the pull requests to open and merge, each bump
  of a family range (below) as a step the publish it precedes waits on, the
  checks below, each publish, and the update of every published document —
  the npm pages, `docs/`, the site and the examples. It is ordered so that no package
  is published twice: a package goes out only once no later step can change
  it, and no step after its publish needs it changed.
- **The order is the dependency graph.** Package A is published before
  package B whenever B's own `package.json` names A — under `dependencies`
  (`sveltekit-i18n`'s exact pins), `peerDependencies` or `devDependencies`.
  An alias kept on an old version on purpose (`base-3.2`,
  `sveltekit-i18n-3.0`) is no edge, and neither are the examples and the
  site, which no tarball carries and which move after the packages they run
  (*Close the loop*). Read today, that is `base`; the parsers;
  `extension-html`, `extension-markdown` and `extension-stores`, whose tests
  install the parsers; `extension-typed-access`, whose tests install
  `extension-html` and `extension-stores`; `sveltekit-i18n`; `typegen`, whose
  tests install `sveltekit-i18n`; and `sv` last, which installs the rest of
  the family at the ranges of its own `devDependencies`, so a release of any
  of them is a release of `sv`. The graph is read afresh from the manifests
  for every plan, never from this list, and the plan's order is checked
  against it again before each offer to merge a pull request of the release
  and before each publish. A cycle between the manifests is no order: stop
  and ask. A package is not published while a package it depends on holds an
  unreleased change or a planned fix it needs, unless the user deferred that
  fix by name.
- **Bump the family first, always.** Once a package of the family is
  published, every package of the plan that names it moves to it before its
  own publish, in a pull request merged first: a `devDependencies` range
  takes the new version as its floor (`^3.5.1`), an exact pin takes it
  exactly, and the lockfile resolves it — a range that already admits the
  version (`^3.5.0` admits 3.5.1) is still behind while the lockfile holds an
  older one. This holds whether or not the package needs anything the new
  version brings: a package is published tested against the family as
  released, never against a version the family has moved past, so the bump
  is a step of the plan the publish waits on, never skipped because the
  package's own change is unrelated. The same check covers every other range
  the package holds on the family — the site's and the examples' ranges on
  packages released before it included — and any line of its docs or
  CHANGELOG naming the version it is tested against. A peer range is widened
  when the new version falls outside it, never narrowed, and never raised for
  the bump alone.
- **What npm shows is the version it shows.** Before each publish, go through
  what the tarball carries (`npm pack --dry-run`) — the README, which is the
  npm page, and every other document in it — and the docs those send readers
  to. Each statement describes the version being published, and each link
  resolves: no dead page or anchor, and no page describing another version.
  A mismatch is fixed before the publish, never in the next release.
- **What npm shows is complete.** A statement that is true can still leave
  something out, so the same documents are also checked for what they miss.
  Hold them against everything the release brings: the issues of its
  milestone, what `master` holds since the package's last tag, and what the
  rest of the family released since then that a reader of them needs, such as
  a new package, extension, parser, option, subpath or example. Each of those
  is named where a reader looks for it: in the list of the family's packages,
  in the section on its topic and in the upgrade notes. A gap is fixed before
  the publish, just as a mismatch is.
- **Every document is checked, every release.** Before each publish,
  patches included, every document that describes the version — `README.md`,
  `docs/`, the upgrade notes, the CHANGELOG, the site, the examples' READMEs,
  the AGENTS.md files — is checked against the code being published, as the
  two points above check the tarball. A statement that names the version of
  something outside the family it was checked against or supports (SvelteKit,
  Svelte, Node, Bun, Deno, a parser's dependency) is checked against that
  project's current release: verified there and moved to it, or the gap is
  named in the release plan for the user to decide.
- **Every package is shown in use.** The plan lists, for every package of
  the family, a `lib` example or the site's playground that runs it, and
  for each release, the one that runs what the release adds; `sv` sets an
  app up rather than running in one, so its own suite, which builds and
  serves the apps it sets up, shows it in use. A package or a
  surface none of them runs gets one in the same plan, before its publish
  — a new extension or parser before its first release. A new example is
  named wherever the examples are listed (`lib`'s `README.md`,
  `examples/README.md`, the site's examples page, `docs/`), and
  `examples.yml` builds it. No document states how many examples there are.
- **Every package is benchmarked.** A package is published only once it has
  a benchmark of its own: `npm run bench`, which `bench.yml` runs on its pull
  requests, and a `BENCH.md` its `publish.yml` writes into the release
  commit, so each published version records its results. The plan names each
  package's benchmark, and a package without one gets one in the same plan,
  before its publish — a new package before its first release.
- **Close the loop.** After a publish, confirm the version on npm
  (`npm view`), and update what follows it — `sveltekit-i18n`'s pins, `sv`'s
  `devDependencies`, the examples and the site, the lockfiles of the other
  repositories — as part of the same plan.

## 5. Commit on approval

**Local changes are the default. Committing is the user's call.**

- Respond to requests by editing **locally**; show the diff; ask "ok?".
- Commit only after explicit approval ("ok", "commit it", "create the commit",
  or a fixup request).
- A modified working tree between turns is the **expected state**, not mess to
  clean up unprompted.
- **Approval is scoped to the named changes.** Approving X doesn't authorize
  bundling unrelated untracked files into the commit.

## 6. Incremental commits & fixup hygiene

- **One concern per commit.** Each commit is self-contained and lands code in
  its **final form**.
- **Never** add code in one commit and refactor it away in a later commit on
  the same branch. Refinement of something this branch already introduced →
  `git commit --fixup=<sha>` + `git rebase -i --autosquash`, not an "address
  review" commit. Standalone commits are reserved for genuinely new concerns.
- "Fix this"/"amend"/refinement language within an active branch means the
  **fixup workflow**, not a new commit.
- After an approved fixup, the local autosquash rebase **and** the
  `git push --force-with-lease` are part of the same approved step — no separate
  approval, but only for the presented changes.
- Commit messages: imperative mood, `type(scope): summary`
  (`fix(logger): …`, `chore(deps): …`, `docs: …`).

## 7. Branch & push discipline

- **Default branch is `master`** (verify via `git remote show origin` if
  unsure). Never commit straight to it; never force-push a shared branch.
- **`master` carries only finished product.** Nothing merges that is not
  complete and shippable as-is — no temporary bootstraps or workarounds for
  unpublished dependencies, no half-built surfaces. Branch-only scaffolding
  (e.g. a `file:` dev dependency standing in for an unpublished package) is
  removed before merge; until its precondition is met, the PR waits as a
  draft.
- **Branch from `master`, not from whatever HEAD happens to be:**
  `git fetch origin && git switch master && git pull --ff-only`, then create the
  branch. Use a descriptive prefix: `fix/<slug>`, `feat/<slug>`,
  `chore/<slug>`, `docs/<slug>`.
- **A finding's branch (§3) is the one exception: it stacks**, and so does
  work the user asks to stack. It starts from the tip of the branch in
  flight, and its PR targets that branch, so the PR shows its own commits
  only and merges after the one beneath. It is never merged into that
  branch. Once its PR is open, it joins a native GitHub stack: the stack of
  the PR beneath (`POST /repos/{owner}/{repo}/stacks/{number}/add`), or a
  new one of both, bottom first (`POST /repos/{owner}/{repo}/stacks`). A
  stack lives in one repository and never spans forks. Merging a PR of a
  stack merges every open PR beneath it too, so a stack merges from the
  bottom, one PR at a time. When the branch beneath takes a fixup, the stack
  follows it (`git rebase --onto <new tip> <old tip>`). Once the PR beneath
  merges, GitHub retargets the next one to `master` and rebases it: fetch
  and reset the local branch to what it pushed before working on it again.
  Should a stacked PR still target the branch of a PR beneath that merged or
  closed unmerged, retarget it to `master` first, then rebase it onto
  `master` the same way (a rebase merge rewrote the commits beneath) and
  `git push --force-with-lease` — in that order, so the push runs CI against
  `master`. It is offered for merge only once it targets `master` and CI is
  green there.
- Rebase on `master` before pushing a feature branch; on conflicts, **stop and
  ask** — resolution is judgment, not automation. Never merge `master` into a
  feature branch.

## 8. PRs

- **Every branch headed for `master` gets a PR.** Open it once the branch is
  pushed and green — that is the default, not something to ask about. Skip it
  only when the user says so, or when the branch is not ready to be reviewed.
  Keep it narrowly scoped; link the stacked PRs and issues of its findings
  (§3) under `## Notes` rather than expanding silently. A stacked PR's body
  opens with the PR it stacks on (`Stacked on #N`).
- **A PR of a single commit is the exception.** A single commit joins the
  nearest open PR of the same repository on a related topic, as a commit of
  its own, rather than getting a PR of its own — unless it is a finding's
  fix (§3), which stacks. With no such PR open, it gets its own.
- Title ≤ 70 chars, describes the overarching scope. Body: a short summary +
  what was tested (real results: build/test/audit), and the linked issue via
  closing keywords (`Closes #N` / `Fixes #N`) when one exists. An issue in
  another repository's tracker — the `lib` tracker, from any other
  repository — is closed by the qualified form,
  `Closes sveltekit-i18n/lib#N`; any other wording only mentions it.
- **Keep PR meta in lockstep with the branch.** After every push, re-check that
  the title, summary, test results, and "in/out of scope" still match the diff.
  Drift is a defect, not a follow-up.
- **CI hygiene.** Never skip, disable or quarantine a test to get green.
  Never push an empty commit or close and reopen a PR to restart CI; the one
  exception is `bench-label.yml`'s fallback (§4 step 3). Re-run a failed job
  once at most, and only once its root cause is known or it reproduced on
  the base.

## 9. Docs track code

Update docs in the same PR that invalidates them. Scope: this file,
`README.md`, `docs/README.md`, JSDoc in `types.ts`. A code change that
contradicts a doc updates the doc (ideally the same commit/fixup). Remove a
feature → remove its docs. Discover stale docs unrelated to your task → handle
them as §3 says.

## 10. Coding conventions

- Formatting contract (the `@stylistic` block in `eslint.config.js`): 2-space
  indent, single quotes, semicolons, trailing commas, no trailing whitespace,
  no multiple blank lines. Let `npm run lint` handle it.
- **A character no review can see is written as an escape**, in a string, a
  template or a regex: whitespace other than the space and a template's line
  break, a line or paragraph separator, a zero-width or bidirectional control, a combining mark. So is
  every character outside ASCII in a regex. A visible character in text
  (`µs`, `—`, `Čeština`) stays as it is.
- Prefer the **functional, immutable** style for shared state (computed-key
  spread `{ ...acc, [k]: v }`, `reduce`). That spread form has `DefineProperty`
  semantics — it can't pollute `Object.prototype`. A level built from a list of
  entries (`filter`, `map`, `flatMap`) is finished with `Object.fromEntries`,
  which defines each key the same way in one pass, where a spread per key
  copies every key so far and is quadratic in the level's width (see
  `maskTranslations`, `omitProtoKeys`). On a **measured hot path** a
  function-local accumulator may be built by mutation instead, but only into a
  null-prototype object (`Object.create(null)`), which stays the form for a
  level written in place, where a key's value depends on what is already there
  (`mergeTranslations`). Once its last key is written, and before it escapes
  to consumers, it is given `Object.prototype` (`Object.setPrototypeOf`,
  O(1), though V8 then keeps it in dictionary mode: on a level of a few
  hundred keys, listing its keys with `Object.keys` or `for...in` takes many
  times as long as on a copy, and serializing it about twice as long), or
  finished with a single spread, which copies every key and so is left to
  code where that copy is measured not to matter. Either restores a
  normal prototype while a literal `'__proto__'` key stays an own data
  property (see `toDotNotation`, `mergeTranslations`). Long-lived internal
  state may be written in place only when it is null-prototype and never
  exposed (see `#namespaceRecords` in §11) — never a plain object indexed by
  consumer input. The locale-indexed folds in `serialize` and
  `#rebuilt` keep the spread form deliberately, even though it is
  quadratic in the number of locales: the counts are small, and only a
  measurement showing otherwise justifies moving them to the accumulator form.
- Keep `I18n.svelte.ts` for orchestration; put pure, testable logic in
  `utils.ts`.
- Log through the module `logger` (`logger.error/warn/debug`), never raw
  `console`. Respect the configured level; a custom logger may omit a level —
  don't assume every method exists.
- **Reuse before reimplementing** — `sanitizeLocales`, `toDotNotation`,
  `resolveLoaders`, `mergeTranslations`, `hasOwn`, etc. already exist. Grep before adding a helper; bend
  an existing one rather than forking.
- **Abstraction beats duplication.** When code repeats the same (or
  near-same) logical structure, that repetition is a candidate for
  abstraction — factor the shared shape into one named unit (helper, type,
  constant). This is distinct from §2's ban on *speculative* abstraction: §2
  forbids inventing indirection for a hypothetical future; this rule
  consolidates duplication that **already exists**. When a fix would add a
  second copy of an existing structure, prefer extracting the shared core over
  pasting the copy. If the consolidation is large or reshapes call sites,
  surface the trade-off (§1) and recommend rather than refactor silently (§3).

## 11. Security & robustness posture

This is a library with no eval/DOM/filesystem/network of its own (network is the
consumer's loader). Realistic risks are **DoS / robustness / prototype-chain**,
not RCE/XSS.

- **Prototype keys are missing translations.** Reads of a translation table by a
  user-controlled key must use an own-property check (`Object.prototype.
  hasOwnProperty.call`, or the `hasOwn` helper) so `toString`/`__proto__`/
  `constructor` are treated as missing, not inherited members.
- **Never bracket-assign a user-supplied locale or key onto a plain object.**
  `table[locale] = value` routes `'__proto__'` through the prototype setter, so
  no own key is recorded and the object's prototype is replaced. Write with a
  computed-key spread (`{ ...table, [locale]: value }`, which is
  `DefineProperty`) or target an `Object.create(null)` object — that is why
  `#namespaceRecords` has a null prototype. The locale-indexed accumulators in
  `serialize` and `#rebuilt` are plain objects and stay correct only
  while they follow this rule.
- **Bounded work.** What a call costs grows with its input, never with a value
  outside it. A limit that keeps it so (the 64 segments past which
  `routePrefix` leaves a pathname alone, below) is load-bearing: changing one
  is a blocking change — stop and ask.
- **Fail soft at the edges.** A single throwing loader must not wipe a whole
  batch — SvelteKit's control flow, and a `required` loader that threw, reject
  the load but keep what the other loaders delivered (see "Loads are imperative" above); a missing
  config/parser must not throw on `t()`/`l()`.
- **`route` reaches `RegExp.test()` and is visitor-controlled** (`url.pathname`)
  — dev-supplied route regexes are a ReDoS surface. Don't add regex handling
  that worsens it; flag it if touched.
  `routePrefix`, behind the `/kit` prefix warning, runs no regex on the
  pathname, decides each segment and pattern pair once and leaves a pathname
  of more than 64 segments alone.
  The translated pathnames run no regex on it in `delocalize`, which walks
  the localized trie and visits each of its nodes once; `localizePath` walks
  the canonical trie twice at most and the localized one once more per
  pathname it tries, and runs only regexes of one character class, which are
  linear; `reroute` walks the localized trie and the canonical one once each,
  and only where another entry that matches the canonical pathname
  translates to the locales of the pattern that read it, the localized trie
  once more, then the walks of `localizePath`, without its regexes, in each
  locale of the patterns that match the pathname, and once more for a locale
  without a pathname of its own — on a host `domains` lists, in each locale
  of the host instead. There, `delocalize` and the negotiation walk the
  canonical trie once more at most for a pathname a pattern reads and, unless the
  host serves it in the locale the pattern pins, the walks of `localizePath`
  in each locale of the host.

## 12. Comments & language

- Default to **no** comment; code says *what*, comments say *why* (a hidden
  constraint, an invariant, a non-obvious workaround). Never reference the
  current task, a fixed bug, or a PR number — that rots.
- A name that needs a comment to explain it is the wrong name — fix the name.
- If you need a paragraph-long comment to justify why the workaround is OK,
  the code is wrong — fix the code.
- **All committed/published artifacts in English** — code comments, commit
  messages, PR titles/bodies, doc files. Chat may stay in the user's preferred
  language; the moment it crosses into something on GitHub, switch to English.

## 13. Tests

- Tests live in `tests/specs/index.spec.ts`; fixtures in `tests/data/`. The
  exceptions are `tests/specs/kit.spec.ts`, which needs a DOM for `use()` and
  `get()`, `tests/specs/async.spec.ts`, `tests/specs/bench.spec.ts`, which pins
  how the benchmark reads a row, and `tests/specs/dist.spec.ts`, which
  exercises the SHIPPED artifact and runs separately via `npm run test:dist`
  (which builds first).
- A case that needs Svelte's async mode (an `await` in a template, `fork()`)
  goes to `tests/specs/async.spec.ts`, which runs only in the `async` project,
  and mounts a component named `*.async.svelte`: that project compiles those
  with `experimental.async`, and importing one switches async mode on for the
  spec's module graph, so the other specs keep running without it. Such a case
  asserts the settled state — the text inside an `await` and outside it, or
  what an effect last saw — once the gate it held is released, waiting on it
  with `vi.waitFor`, never on a timer. It passes on the lockfile's Svelte and
  on 5.58.1, the first Svelte async mode is supported on, which the suite
  does not install: run the `async` project there too, in a copy of the tree
  (`npm i --no-save svelte@5.58.1`), never by changing the lockfile.
- A type test that needs a registration in `SvelteKitI18n.Register` goes to
  `tests/types/registry/`, never into the main program: a registration types
  every schema-less instance in the program it is part of, the suite's
  included. Each directory there is one program with two tsconfigs — against
  the source (`tsconfig.json`) and the shipped declarations
  (`tsconfig.dist.json`) — which `tests/utils/registry.ts` compiles with `tsc`
  at `skipLibCheck: false`, from `registry.spec.ts` and `dist.spec.ts`. The
  main `tsconfig.json` excludes `tests/types`, and ESLint ignores it. A
  fixture asserts with `@ts-expect-error` and a type-level `Equal`, so it
  fails by compiling.
- **What a type costs the checker is tested by count, never by time.**
  `tests/utils/cost.ts` compiles the `tests/types/cost/` probe with the
  compiler API, from `cost.spec.ts` and `dist.spec.ts`, and compares
  `getInstantiationCount()` across a call on schemas of two sizes. The probe's
  schema is a mapped type with an `as` clause, whose `keyof` instantiates once
  per key each time it is read; each measured call uses a key no earlier call
  used, since the checker caches a conditional type by its arguments; and a
  control that reads `keyof S` on every call proves the count still sees such
  a read. A call that types the payload over every key (a key outside the
  schema) grows with the schema however it is typed, so it is compared across
  schemas of 100 and 1,000 keys whose payloads each name a property of their
  own, by the assignability relations it records (`getRelationCacheSizes()`):
  relating the intersection of such payloads to each of them records
  relations quadratic in the keys, while the instantiations stay linear.
  Payloads of one shape all match the intersection's first member, so there
  only the time shows it.
- Drive behavior through the **public API** (`new i18n(CONFIG)`, reactive
  properties, awaited method returns). Pure helpers may be imported directly
  from `src/` when that yields a more deterministic test (e.g. unit-testing
  `loggerFactory`).
- Wait on awaitable promises or observable state, never on wall-clock sleeps —
  the CI matrix has many legs and timing-based tests flake on the slow ones.
- **Bug fixes are test-driven (red → green).** Write a test that reproduces the
  bug, confirm it **fails** against the unfixed code, then fix, then watch it
  pass. State that you verified both directions. Commit the regression test
  **alongside** the fix — never a fix without it. Escape hatch (SSR hydration,
  infra, purely visual): say so explicitly in the PR with manual repro steps.
- Don't assert on the shared module-level `logger` singleton — it leaks across
  async tests; construct a logger/instance locally instead.
- `t`/`l` resolve via the shared no-op test `parser` (`parse: (...) => key`) —
  design assertions accordingly; a spec that asserts on translated output uses
  the shared `valueParser`, which returns the loaded value.

## 14. Output style

- Terse. Lead with results. No "I'll do X" preamble, no trailing recap of the
  diff.
- **One file = one visible operation** — create/modify files as discrete edits,
  not a shell loop that emits many at once, so each appears as its own diff.
- **No emojis** in code, commit messages, or PR descriptions unless requested.

---

**These guidelines are working if:** PRs review easily, commits read as a single
coherent story, the published API never breaks by accident, and clarifying
questions show up in chat before mistakes show up in the diff.
