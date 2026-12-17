
[![npm version](https://badge.fury.io/js/@sveltekit-i18n%2Fbase.svg)](https://badge.fury.io/js/@sveltekit-i18n%2Fbase) ![](https://github.com/sveltekit-i18n/base/workflows/Tests/badge.svg)

# @sveltekit-i18n/base

Core i18n functionality for SvelteKit with support for custom message parsers. This package provides the foundation for [sveltekit-i18n](https://github.com/sveltekit-i18n/lib) and can be used standalone when you need maximum flexibility with custom parsers.

## When to use @sveltekit-i18n/base

**Use this package if you:**
- Need a custom message parser (like ICU, Fluent, or your own format)
- Want full control over message interpolation
- Are building a custom i18n solution

**Use [sveltekit-i18n](https://github.com/sveltekit-i18n/lib) if you:**
- Want the quickest setup with sensible defaults
- Are happy with the default placeholder/modifier syntax
- Don't need custom parsers

## Key Features

✅ **Svelte 5 runes** – One reactive instance, no stores  
✅ **Framework ready** – Full SSR and CSR support  
✅ **Parser-agnostic** – Use any message syntax you need  
✅ **Custom data sources** – Load translations from anywhere (files, APIs, databases)  
✅ **Module-based** – Translations load only for visited pages  
✅ **Route-aware** – Automatic loading based on SvelteKit routes  
✅ **Translated pathnames** – `/cs/o-nas` for `/about`, from one route tree  
✅ **Locale domains** – `example.cz` in Czech, `example.com` in English, from one app  
✅ **Component-scoped** – Multiple translation instances with custom definitions  
✅ **Extensible** – Pipe the instance through [extensions](#extensions) to reshape or augment its surface  
✅ **TypeScript** – Locales inferred from your config, keys and payloads from a [`schema`](#schema)  
✅ **Zero dependencies** – Lightweight and fast

## Requirements

Svelte 5 or newer, and one of Node 22+, Bun 1.2+ or Deno 2+. The package is
ESM-only and imports no `node:` module, so every runtime that runs your
SvelteKit build runs it. The [`/kit`](#sveltekit) subpath needs SvelteKit 2
or 3; the SvelteKit behaviour the docs describe is checked against 2.70 and
3.5.

## Installation

```bash
npm install @sveltekit-i18n/base
# bun add @sveltekit-i18n/base
# deno add npm:@sveltekit-i18n/base
```

You'll also need a parser:

```bash
# Choose one:
npm install @sveltekit-i18n/parser-curly
npm install @sveltekit-i18n/parser-icu
npm install @sveltekit-i18n/parser-mf2
npm install @sveltekit-i18n/parser-i18next
npm install @sveltekit-i18n/parser-fluent
```

To help you choose, the [benchmark](https://github.com/sveltekit-i18n/parsers/blob/master/BENCH.md) of the parsers repository measures the official parsers beside each other, in one run on one machine: the size each adds to a browser bundle, the time of a parse and of an extraction per kind of message, and the heap a parser holds.

## Quick Start

### 1. Create translation files

```jsonc
// src/lib/translations/en/common.json
{
  "greeting": "Hello, {{name}}!",
  "farewell": "Goodbye!"
}
```

### 2. Setup with a parser

```javascript
// src/lib/i18n.js
import { defineI18n } from '@sveltekit-i18n/base/kit';
import parser from '@sveltekit-i18n/parser-curly';

export const config = {
  parser: parser({ onReport: console.warn, /* other parser options */ }),
  loaders: [
    {
      locale: ['en', 'cs'],
      namespace: 'common',
      loader: async ({ locale, namespace }) => (await import(`./translations/${locale}/${namespace}.json`)).default,
    },
  ],
};

export const { handle, load, use, get } = defineI18n(config);
```

### 3. Wire it into SvelteKit

`#lib` is the `imports` entry `sv create` scaffolds in a SvelteKit 3 app's
`package.json`. A SvelteKit 2 app adds the same entry,
`"imports": { "#lib/*": "./src/lib/*" }`, or imports from `$lib/i18n` — as
it must on Vite 5 when `i18n` is a `.ts` file imported from a `.js` module or
a plain `<script>`.

```javascript
// src/hooks.server.js
export { handle } from '#lib/i18n.js';
```

```javascript
// src/routes/+layout.server.js and src/routes/+layout.js — the same line in both
export { load } from '#lib/i18n.js';
```

```svelte
<!-- src/routes/+layout.svelte -->
<script>
  import { use } from '#lib/i18n.js';

  let { data, children } = $props();

  use(() => data);
</script>

{@render children()}
```

```html
<!-- src/app.html -->
<html lang="%lang%" dir="%dir%">
```

The server picks the visitor's locale from the `Accept-Language` header (or
from a cookie, with `preferredLocale`), loads it per request and hands it to
the browser, so nothing loads twice and no visitor sees another's locale. See
[SvelteKit](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#sveltekit) for the details and
[Server-Side Rendering](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#server-side-rendering) for wiring it
by hand.
[Translated pathnames](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#translated-pathnames)
serve each page at a pathname of its locale, through the `reroute` hook
`defineI18n()` returns, and
[domains](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#domains)
serve a locale at a domain of its own.

### 4. Use in components

```svelte
<script>
  import { get } from '#lib/i18n.js';

  const i18n = get();
</script>

<p>{i18n.t('common.greeting', { name: 'World' })}</p>
```

The call reads the reactive translation table and locale, so the text updates
automatically when either changes — no stores, no `$` prefix. Do NOT
destructure the instance's value properties: reading them off the instance is
what makes templates reactive. (`t`/`l` are functions and stay reactive even
when destructured, since the tracked reads happen at call time. In a component,
`const { loading } = $derived(i18n)` destructures value reads without losing
reactivity.)

## Using Different Parsers

### ICU Message Format

```javascript
import i18n from '@sveltekit-i18n/base';
import parser from '@sveltekit-i18n/parser-icu';

const config = {
  parser: parser({ onReport: console.warn }),
  loaders: [/* ... */],
};
```

```json
{
  "items": "You have {count, plural, =0 {no items} one {# item} other {# items}}."
}
```

### Custom Parser

```javascript
import i18n from '@sveltekit-i18n/base';

const customParser = () => ({
  parse: (value, params) => {
    // Your custom interpolation logic; `parse` must not throw on a non-string value
    return typeof value === 'string'
      ? value.replace(/\{(\w+)\}/g, (_, key) => params[0]?.[key] ?? key)
      : value;
  },
});

const config = {
  parser: customParser(),
  loaders: [/* ... */],
};
```

Learn more about [creating custom parsers](https://github.com/sveltekit-i18n/parsers#creating-custom-parsers).

## Configuration Options

### `parser` (required)

Message parser instance. See [Parsers](https://github.com/sveltekit-i18n/parsers).

### `loaders`

Array of loader configurations:

```javascript
loaders: [
  {
    locale: 'en',           // Required: locale identifier
    namespace: 'common',    // Required: translation namespace
    loader: async () => {}, // Required: async function returning translations
    routes: ['/about'],     // Optional: load only for specific routes
  },
]
```

`locale` and `namespace` each take a list as well. Such a descriptor stands for one loader per locale and namespace pair, and the loader receives the pair it is loading, so one computed loader can replace a descriptor per file:

```javascript
loaders: [
  {
    locale: ['en', 'cs'],
    namespace: ['common', 'nav'],
    loader: async ({ locale, namespace }) => (await import(`./${locale}/${namespace}.json`)).default,
  },
]
```

A named capture group in a `RegExp` route is a load parameter: its match reaches the loader as `params`, and the loader runs again when it changes, its new data replacing the old:

```javascript
{
  locale: 'en',
  namespace: 'article',
  routes: [/^\/article\/(?<articleId>[^/]+)/],
  loader: async ({ locale, params }) => (await fetch(`${API_ORIGIN}/api/articles/${params.articleId}/i18n/${locale}`)).json(),
}
```

`API_ORIGIN` stands for an origin such as `https://api.example.com`: a loader runs on the server too, where `fetch` takes only an absolute URL. See [route params](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#route-params) for the rules.

A loader whose source does the caching itself — a SvelteKit remote `query`, an SWR layer, an HTTP cache — sets `cache: false`. It then runs on every load trigger that selects it, sharing a fetch of it already in flight for the same params and route, and `config.cache` does not apply to it; only a hydrated snapshot holds it back, for the locale and route it was rendered for, until another locale or route is requested or a `preload()` runs, and a call handed a [`preload()`](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#preloadlocale-route) token shows what that preload fetched instead of running it again. A number in its place is the loader's own freshness window, instead of `config.cache`. See [the loader's `cache`](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#cache-optional).

A loader that throws is logged, and the rest of the load lands without its data; it runs again on the next load trigger. SvelteKit's `redirect()` and an `error()` below 500 (told by their shape: an own `status` with a `location` or a `body`, on a value that is not an `Error`) are logged too, but they also reject the load, so a SvelteKit `load` awaiting the call hands them to SvelteKit; the rejected call is undone — what it replaced goes back — unless a later call that has not failed came in the meantime. See [the loader](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#loader-required).

Both `loaders` and a loader's `routes` accept readonly arrays, so a whole-config `as const` is fine.

### `basePath`

The path the app is served under — SvelteKit's `paths.base`. Every route handed in loses it on the way in, on a segment boundary only (under `/repo`, `/repo/about` is `/about`), so loader `routes` name the app's own paths. Set both from one environment variable:

```javascript
// SvelteKit 3, vite.config.js: sveltekit({ paths: { base: process.env.VITE_BASE_PATH ?? '' } })
// SvelteKit 2, svelte.config.js: kit: { paths: { base: process.env.VITE_BASE_PATH ?? '' } }
basePath: import.meta.env.VITE_BASE_PATH
```

See [`basePath`](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#basepath).

### `translations`

Synchronous translations, available immediately. They seed the tables: the loaders of a namespace they name still run and merge into it. Hand a server's state over with [`hydrate()`](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#hydrateenvelope) instead:

```javascript
translations: {
  en: {
    'app.name': 'My App',
  },
}
```

### `defaultLocale`

The locale used when the requested one is served by nothing:

```javascript
defaultLocale: 'en'
```

It means the same with [`defineI18n()`](#sveltekit) and with `new I18n(config)`, and it loads nothing: a visitor gets it when nothing they prefer is served ([Which locale](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#which-locale)), and `loadTranslations('xx')` for a locale nothing serves activates it. A config that states it selects by it alone, so `fallbackLocale` then only supplies missing translations.

A map selects per requested locale, `'*'` standing for every locale it does not name:

```javascript
defaultLocale: { sk: 'cs', '*': 'en' }
```

With `defineI18n()`, a key takes its place in the visitor's own order of preference: one they prefer over a locale served selects before it, and so does one that spells a range which a locale served matches only by range (`pt` beside a served `pt-PT`). A key selects the first locale served it lists that the visitor did not refuse (`q=0`), and so does every default, `'*'` included, while the visitor did not refuse every locale the page negotiates against (on a host `domains` lists, its own).

### `initLocale`

**Deprecated** in favour of [`defaultLocale`](#defaultlocale), and a config that states it logs a deprecation at `warn`, once per config ([Upgrading from 3.5](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#upgrading-from-35)). The initial locale, used when nothing else decides:

```javascript
initLocale: 'en'
```

With [`defineI18n()`](#sveltekit), in a config without `defaultLocale`, it is the locale a visitor gets when nothing they prefer is served, and it loads only when negotiation picks it ([Which locale](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#which-locale)). With `new I18n(config)` the constructor loads it right away, so leave it out of a config whose instance you [`hydrate()`](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#hydrateenvelope) by hand — its load starts before the hand-off can be applied.

### `fallbackLocale`

Fallback when translation is missing:

```javascript
fallbackLocale: 'en'
```

A map names the fallbacks per locale, one locale or a list in the order a missing key is read in; `'*'` holds those of every locale no key matches, and a key matches the locales it is a range of too (`sk` matches `sk-SK`):

```javascript
fallbackLocale: { sk: ['cs', 'en'], '*': 'en' }
```

**Note:** This loads the translations of the current locale and of each of its fallbacks, which may impact performance. A server-rendered page [hands over](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#what-a-fallback-locale-hands-over) only the keys of a fallback the locales before it lack, unless `fallbacks: 'whole'` asks for it whole.

### `fallbackValue`

Default return value when translation key is not found:

```javascript
fallbackValue: '...' // Default: returns the key itself
```

### `sanitizeLocales`

How locale identifiers are normalized before they key anything: `true` (default) resolves them to their ISO form through `Intl` (`'en-us'` is `'en-US'`), `false` keeps them as authored, and a function normalizes them your way. See [`sanitizeLocales`](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#sanitizelocales).

### `preprocess`

Transform translations after loading:

```javascript
preprocess: 'full' // 'full' | 'preserveArrays' | 'none' | custom function
```

- `'full'` (default): Flattens all nested objects to dot notation
- `'preserveArrays'`: Flattens objects but preserves arrays
- `'none'`: No preprocessing
- Custom function: `(input) => transformedOutput`

### `schema`

A map of translation key to the payload its message expects (`never` for a message that takes none). It types `t`/`l` — keys autocomplete, an unknown key is a type error, and the payload argument is checked. Register it once for the app, in a global script, and every instance whose config states no `schema` is typed by it:

```typescript
// src/i18n-schema.d.ts — no top-level import or export
interface TranslationSchema {
  'common.greeting': { name: string };
  'common.farewell': never;
}

declare namespace SvelteKitI18n {
  interface Register {
    schema: TranslationSchema;
  }
}
```

Or state it per instance — only its type is read, so the value can stay empty at runtime, and a stated schema wins over the registry:

```typescript
const i18n = new I18n({ ...config, schema: {} as TranslationSchema });
```

Hand-write it for a small set of messages, or generate it — [@sveltekit-i18n/typegen](https://github.com/sveltekit-i18n/typegen), a separate package, generates one. A schema whose keys are not a closed set (`schema: {}`) types nothing and keeps the registry out, so keys stay plain strings. A library never registers. The registry needs base 3.1 or newer. See [`schema`](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#schema) for the full rules.

### `cache`

Time in milliseconds the loaded translations stay fresh for, or `false`. By default, loaded translations never expire — each loader (but one with a [`cache`](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#cache-optional) of its own) runs once per locale and [route params](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#route-params) (a loader's `routes` decide whether a load trigger considers it, and the params their named groups capture decide when it runs again).

Set a finite value when your loaders fetch from a source that can change at runtime (e.g. a CMS):

```javascript
cache: 3600000 // Translations older than 1 hour refetch on the next activating load
```

Expiry is evaluated by the next activating load trigger (`setLocale`, `setRoute`, `loadTranslations`) or `preload()`; a warm load — `loadTranslations(…, { activate: false })` or `loadNamespace()` — fills the tables without evaluating it, and a call handed a `preload()` token leaves it to that preload. Set to `0` to treat translations as always stale (refetch on every activating load trigger). A loader that states a `cache` of its own — a number, its [own window](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#a-window-per-loader), or `false` — is outside the window. Set the config's `cache` to `false` when every source caches for itself: each loader without a `cache` of its own then behaves as one with `cache: false`, which is [not `cache: 0`](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#no-caching-by-the-core). You can also drop the loaded state manually at any time with [`invalidate()`](#methods).

### `extensions`

Pipes the constructed instance through extension functions, left to right. Each extension receives the surface produced so far (the raw instance for the first one) and returns the surface handed on — `new I18n(config)` evaluates to the last extension's output:

```javascript
import stores from '@sveltekit-i18n/extension-stores';

const { t, locale, loading } = new I18n({
  ...config,
  extensions: [stores],
});
```

An extension may augment the instance in place, or replace the surface entirely (like the store adapter above). The official extensions live in the [extensions](https://github.com/sveltekit-i18n/extensions) repository:

- [@sveltekit-i18n/extension-stores](https://github.com/sveltekit-i18n/extensions/tree/master/extension-stores) – replaces the instance with the Svelte-store surface of v2 (`$t`, `$locale`, `$loading`, …), the instance it received at `instance`
- [@sveltekit-i18n/extension-html](https://github.com/sveltekit-i18n/extensions/tree/master/extension-html) – adds a `T` component that renders the markup a message carries as elements and Svelte components, from an allowlist, with no `{@html}`
- [@sveltekit-i18n/extension-markdown](https://github.com/sveltekit-i18n/extensions/tree/master/extension-markdown) – adds a `T` component that renders the Markdown a message carries (CommonMark's inline syntax) as elements and Svelte components, with no `{@html}`
- [@sveltekit-i18n/extension-slate](https://github.com/sveltekit-i18n/extensions/tree/master/extension-slate) – adds a `T` component that renders the [Slate](https://docs.slatejs.org) rich-text documents a catalogue holds, as a headless CMS such as Strapi delivers them, as elements and Svelte components, with no `{@html}`
- [@sveltekit-i18n/extension-portable-text](https://github.com/sveltekit-i18n/extensions/tree/master/extension-portable-text) – adds a `T` component that renders the [Portable Text](https://www.portabletext.org) documents a catalogue holds, as Sanity delivers them, as elements and Svelte components, with no `{@html}`
- [@sveltekit-i18n/extension-prosemirror](https://github.com/sveltekit-i18n/extensions/tree/master/extension-prosemirror) – adds a `T` component that renders the ProseMirror documents a catalogue holds, the JSON Tiptap returns and the rich text Storyblok delivers, as elements and Svelte components, with no `{@html}`
- [@sveltekit-i18n/extension-contentful](https://github.com/sveltekit-i18n/extensions/tree/master/extension-contentful) – adds a `T` component that renders the Contentful Rich Text documents a catalogue holds as elements and Svelte components, with no `{@html}`
- [@sveltekit-i18n/extension-typed-access](https://github.com/sveltekit-i18n/extensions/tree/master/extension-typed-access) – keys as members of `t`: `i18n.t.home.title()` beside `i18n.t('home.title')`, typed from the [`schema`](#schema)

Their order matters. `stores` returns no instance, so it goes after the others: `[typedAccess, stores]` hands out the tree as `$t.home.title()`, and with `[html(…), stores]` the component is at `instance.T`, as with `markdown` in `html`'s place. `html` or `markdown` after `typedAccess` adds `T` beside the tree, while before it `T` is typed at `instance.T` only. `html`, `markdown`, `slate` and the other rich-text formats each add a format to the one `T`, from `extension-html` and `extension-markdown` 3.1, and their `match` option says which messages a format takes. Before 3.1 an instance takes one of the two: the second in a pipe throws at construction, with `extension-html` 3.0.3 or later; an older `html` after `markdown` replaces its `T` without a word. Each package's README has the details, and [lib's examples](https://github.com/sveltekit-i18n/lib/tree/master/examples#extensions) run each one.

A custom extension is just a function:

```javascript
const withGreeting = (i18n) => Object.assign(i18n, {
  greet: (name) => i18n.t('common.greeting', { name }),
});

export const i18n = new I18n({ ...config, extensions: [withGreeting] });

i18n.greet('World');
```

**Notes:**
- Applied at construction time only — a later `loadConfig()` call ignores this property.
- When an extension returns a new object, the result is no longer `instanceof I18n`; the original instance stays reachable through whatever the extension exposes (the official extensions expose it as `instance`).

### `log`

Logging configuration:

```javascript
log: {
  level: 'warn',        // 'error' | 'warn' | 'debug'
  prefix: '[i18n]: ',   // Log prefix
  logger: console,      // Custom logger
}
```

## API Reference

### Reactive properties

- `t(key, ...params)` – translate for the active locale (reactive function)
- `l(locale, key, ...params)` – translate for an explicit locale
- `locale` – the ACTIVE locale; assignment is a fire-and-forget `setLocale()`
- `locales` – available locales
- `loading` – `true` while any activating load is in flight; a `{ activate: false }` load counts only once an activating trigger joins it
- `initialized` – locale and route set, translations present
- `translations` / `rawTranslations` – the tables after and before preprocessing
- `fallbackLocales(locale?)` – the locales a key missing from `locale` (the active one by default) is read in

### Methods

Load-triggering methods return the promise of the matching load — concurrent duplicate triggers from one route share one in-flight load (and its promise) instead of fetching twice.

- `loadTranslations(locale, route?, options?)` – load translations for locale and route; `route` defaults to the current one, `{ activate: false }` only fills the tables without switching to them, and `{ preloaded }` takes a `preload()` token
- `preload(locale, route?)` – the request of a navigation that may never commit (a router's `load`, a hover's included): it judges freshness and runs `cache: false` loaders as an activating call would, shows nothing, and resolves to a token the commit's `loadTranslations()` or `setRoute()` takes as `{ preloaded }` to show what it fetched instead of fetching it again
- `loadNamespace(namespace, locale?)` – load one namespace on demand, whatever its loaders' routes, without switching to it; it stays loaded across routes
- `setLocale(locale)` – request a locale; loads once a route is known
- `setRoute(route, options?)` – update the current route; `{ preloaded }` takes a `preload()` token
- `loadConfig(config)` – (re)configure the instance
- `addTranslations(translations)` – seed synchronous translations; the loaders of their namespaces still run and merge into them
- `snapshot(options?)` – serialize what the active locale (and its fallbacks) holds; `{ records: true }` returns the envelope `hydrate()` restores, with the loaders that delivered, the active locale and the route — of a fallback locale, only the keys the locales before it lack, unless `fallbacks: 'whole'` — and no argument returns the data alone, shaped like `config.translations`, for a plain `hydrate({ translations })`
- `hydrate(envelope?)` – restore a server's snapshot: its data, its load records (so those loaders do not run again — one with `cache: false` only for the locale and route it was rendered for, until a `preload()` runs or `invalidate()` covers it, and one of a fallback locale handed over in part only while the envelope's locale is the one requested), its locale and its route; an envelope without records keeps the loaders of the namespaces its data names from running
- `invalidate(locale?, namespace?)` – mark loaded translations stale (one locale or all, one namespace or all); loaders run again on the next load trigger, and a loader still in flight for what was invalidated settles with whatever it returns or throws discarded — an activating trigger fetches it again before it activates, unless another loader of its load threw SvelteKit's control flow
- `destroy()` – detach a per-request or per-component instance: in-flight loads settle discarded, further load and mutation calls are ignored, reads keep working

### Utilities

Helpers ship from a separate subpath, for the code around the instance that has to match the library's own behavior or decide which locale to ask for:

```javascript
import { loggerFactory, matchLoaders, matchLocale, resolveLoaders, sanitizeLocales, textDirection, toDotNotation } from '@sveltekit-i18n/base/utils';
```

- `toDotNotation(input, preserveArrays?)` – the flattening behind [`preprocess`](#preprocess), for a custom `preprocess` that still wants dot notation
- `resolveLoaders(loaders, sanitizeLocales?)` – normalizes `config.loaders` the way the instance does, into one loader per locale and namespace pair, for code that reads a config from outside the instance
- `matchLoaders(config, locale, route)` – the loaders a load of `locale` on `route` runs, each with the params its `routes` yield, for a prefetch or a build step that has to know before an instance loads
- `sanitizeLocales(...locales)` – normalizes a locale from a URL, cookie or `Accept-Language` header the way the instance does, so it can be compared against `locale`
- `matchLocale(requested, available)` – picks the configured locale a visitor asked for, from an `Accept-Language` header or `navigator.languages`, falling back from `en-GB` to `en` and answering `undefined` when nothing matches
- `textDirection(locale)` – `'ltr'` or `'rtl'` for a `dir` attribute, from the script the tag spells or the one `Intl.Locale#maximize()` adds, with no list of languages to keep
- `loggerFactory(options?)` – builds a logger from what [`log`](#log) takes, as the instance builds its own, so a parser's reports can go where the library's messages go: `onReport: (report) => logger.warn(report.message)`

### SvelteKit

```javascript
import { defineI18n } from '@sveltekit-i18n/base/kit';

export const { handle, load, use, get } = defineI18n(config, { preferredLocale });
```

- `handle` – the `hooks.server.js` hook; fills `%lang%` and `%dir%` in `app.html`'s `<html>` tag
- `load` – the root layout's `load`, exported from `+layout.server.js` and `+layout.js` alike: negotiates the locale, loads it on the server per request and hands it to the one instance a browser tab keeps
- `use(() => data)` – called once in the root `+layout.svelte`; provides the instance, follows every navigation and keeps `<html lang>` and `<html dir>` in sync
- `get()` – the instance, in any component below the root layout

Full API documentation: [docs/README.md](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md)

## Documentation

- 🌐 [sveltekit-i18n.github.io](https://sveltekit-i18n.github.io) – The documentation site, with a live playground
- 📖 [Full API Documentation](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md) – Complete reference
- 📚 [Main Library Docs](https://github.com/sveltekit-i18n/lib/tree/master/docs/INDEX.md) – Guides, tutorials, and best practices
- ⬆️ [Upgrading from v2](https://github.com/sveltekit-i18n/lib/blob/master/docs/TROUBLESHOOTING.md#upgrading-from-v2) – The first-day errors, and the [migration table](https://github.com/sveltekit-i18n/lib/blob/master/docs/README.md#migrating-from-v2) of each v2 member
- 🎨 [Parsers](https://github.com/sveltekit-i18n/parsers) – Available parsers and how to create your own
- 📊 [Parser benchmark](https://github.com/sveltekit-i18n/parsers/blob/master/BENCH.md) – The parsers' size, speed and heap, measured beside each other
- 💡 [Examples](https://github.com/sveltekit-i18n/lib/tree/master/examples) – Real-world usage examples

## TypeScript Support

```typescript
import { I18n, type Config } from '@sveltekit-i18n/base';
import parser, { type Parser } from '@sveltekit-i18n/parser-curly';

// The parser's params – the rest parameters of `t`/`l`. Annotate only when the
// config lives on its own; `new I18n({ ... })` infers them. Take the tuple from
// the parser rather than spelling it by hand.
type Params = Parser.Params;

const config: Config.T<Params> = {
  parser: parser({ onReport: console.warn }),
  loaders: [/* ... */],
};
```

Two more things are inferred from the config itself. [`schema`](#schema) types the keys and payloads of `t`/`l`, and every locale the config names — loader locales, `initLocale`, a `fallbackLocale` that is a locale and the keys of `translations` — completes the locale arguments and reads (`setLocale`, `loadTranslations`, `loadNamespace`, `preload`, `invalidate`, `l`, `fallbackLocales`, `locale`, `locales`):

```typescript
const i18n = new I18n({ parser: parser({ onReport: console.warn }), initLocale: 'en', fallbackLocale: 'de' });

i18n.setLocale('en'); // 'en' | 'de' autocomplete here
i18n.setLocale('sv'); // still accepted — the union is a hint, not a constraint
```

The locales survive only when the config reaches the constructor as a literal — inline, as above, or a separate object with `as const`. An annotated or separately widened config, and any config with one dynamic locale source (`loaders: locales.map(...)`), leaves them plain `string`. See [TypeScript](https://github.com/sveltekit-i18n/base/blob/master/docs/README.md#typescript) for both.

Keys as members of `t` — `i18n.t.home.title()` beside `i18n.t('home.title')` — come from [@sveltekit-i18n/extension-typed-access](https://github.com/sveltekit-i18n/extensions/tree/master/extension-typed-access), an official [extension](#extensions) typed from the same schema. It reads the keys nested by segment that [@sveltekit-i18n/typegen](https://github.com/sveltekit-i18n/typegen) registers beside the schema, as `tree`, and groups the keys itself without them; the core reads none of it.

## Related Packages

- [sveltekit-i18n](https://github.com/sveltekit-i18n/lib) – Complete solution, with the Curly Message Format parser included
- [@sveltekit-i18n/parser-curly](https://github.com/sveltekit-i18n/parsers/tree/master/parser-curly) – [Curly Message Format](https://curlymessage.dev) parser
- [@sveltekit-i18n/parser-icu](https://github.com/sveltekit-i18n/parsers/tree/master/parser-icu) – [ICU message format](https://unicode-org.github.io/icu/userguide/format_parse/messages/) parser
- [@sveltekit-i18n/parser-mf2](https://github.com/sveltekit-i18n/parsers/tree/master/parser-mf2) – [Unicode MessageFormat 2](https://unicode.org/reports/tr35/tr35-messageFormat.html) parser
- [@sveltekit-i18n/parser-i18next](https://github.com/sveltekit-i18n/parsers/tree/master/parser-i18next) – [i18next](https://www.i18next.com) interpolation and formatting syntax parser
- [@sveltekit-i18n/parser-fluent](https://github.com/sveltekit-i18n/parsers/tree/master/parser-fluent) – [Fluent](https://projectfluent.org) parser, Mozilla's localization system
- [@sveltekit-i18n/extension-stores](https://github.com/sveltekit-i18n/extensions/tree/master/extension-stores) – Svelte store consumption mode, for the `config.extensions` pipe
- [@sveltekit-i18n/extension-html](https://github.com/sveltekit-i18n/extensions/tree/master/extension-html) – Renders HTML in translated messages as Svelte components
- [@sveltekit-i18n/extension-markdown](https://github.com/sveltekit-i18n/extensions/tree/master/extension-markdown) – Renders Markdown in translated messages as Svelte components
- [@sveltekit-i18n/extension-slate](https://github.com/sveltekit-i18n/extensions/tree/master/extension-slate) – Renders Slate rich-text documents in translations as Svelte components
- [@sveltekit-i18n/extension-portable-text](https://github.com/sveltekit-i18n/extensions/tree/master/extension-portable-text) – Renders Portable Text documents (Sanity) in translations as Svelte components
- [@sveltekit-i18n/extension-prosemirror](https://github.com/sveltekit-i18n/extensions/tree/master/extension-prosemirror) – Renders ProseMirror and Tiptap JSON documents (Storyblok) in translations as Svelte components
- [@sveltekit-i18n/extension-contentful](https://github.com/sveltekit-i18n/extensions/tree/master/extension-contentful) – Renders Contentful rich-text documents in translations as Svelte components
- [@sveltekit-i18n/extension-typed-access](https://github.com/sveltekit-i18n/extensions/tree/master/extension-typed-access) – Typed member access (`t.ns.key()`) beside `t('ns.key')`
- [@sveltekit-i18n/typegen](https://github.com/sveltekit-i18n/typegen) – Generates the [`schema`](#schema) type from your translation files
- [@sveltekit-i18n/sv](https://github.com/sveltekit-i18n/sv) – The Svelte CLI add-on that sets sveltekit-i18n up in a SvelteKit project (`npx sv add "@sveltekit-i18n"`)

## Contributing

For general contribution guidelines, see the [Contributing Guide](https://github.com/sveltekit-i18n/lib/blob/master/CONTRIBUTING.md) in the main library repository.

For issues specific to base functionality, create a ticket [here](https://github.com/sveltekit-i18n/lib/issues).

## Changelog

See [Releases](https://github.com/sveltekit-i18n/base/releases) for version history.

## Sponsor

You can support the maintenance of this package through
[GitHub Sponsors](https://github.com/sponsors/sveltekit-i18n).

## License

MIT
