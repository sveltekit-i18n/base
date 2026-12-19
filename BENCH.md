# Benchmark

What `npm run bench` measured on `@sveltekit-i18n/base` 3.6.0, written by the release that published it. A pull request compares its branch with its base in a comment; this file keeps the figures of each release beside its code.

Node v24.24.0, linux x64; times and heap readings are medians of 11 processes, a time each the median of its rounds; a spread leaves out the lowest and the highest quarter of them, rounded down.

## Counts

Calls, keys, effect runs, and checker instantiations and relations: the same on every machine. A pull request that grows one fails its benchmark job unless it carries the `bench-accepted` label.

| Row | Value |
| --- | ---: |
| instantiations, t with a payload (1,000 flat keys) | 101 instantiations |
| instantiations, t without a payload (1,000 flat keys) | 74 instantiations |
| instantiations, l with a payload (1,000 flat keys) | 101 instantiations |
| instantiations, t with a payload (10,000 flat keys) | 101 instantiations |
| instantiations, t without a payload (10,000 flat keys) | 74 instantiations |
| instantiations, l with a payload (10,000 flat keys) | 101 instantiations |
| instantiations, t with a payload (10,000 keys in namespaces) | 101 instantiations |
| instantiations, t without a payload (10,000 keys in namespaces) | 74 instantiations |
| instantiations, l with a payload (10,000 keys in namespaces) | 101 instantiations |
| instantiations, t with a key outside the schema (1,000 keys, a payload of its own each) | 46,027 instantiations |
| relations, t with a key outside the schema (1,000 keys, a payload of its own each) | 4,001 relations |
| keys preprocessed, a namespace filled by 1 loader delivered again (beside 10,000 keys) | 10,020 keys |
| keys preprocessed, a namespace filled by 10 loaders delivered again (beside 10,000 keys) | 10,200 keys |
| keys preprocessed, a namespace filled by 50 loaders delivered again (beside 10,000 keys) | 11,000 keys |
| loader calls, 10 concurrent loads of 100 namespaces | 100 calls |
| loader calls, loading 100 loaded namespaces again | 0 calls |
| weak collection entries, 1,000 navigations to new params | 0 entries |
| loader calls, 100 navigations to new params, a loader with cache: false | 100 calls |
| loader calls, 100 navigations to new params, a cached loader | 100 calls |
| effect runs, an effect of 500 t calls, on setLocale to a loaded locale | 1 runs |
| parser calls, an effect of 500 t calls, on setLocale to a loaded locale | 500 calls |
| effect runs, an effect of 500 t calls, on a namespace landing | 1 runs |
| parser calls, an effect of 500 t calls, on a namespace landing | 500 calls |
| effect runs, an effect of 500 t calls, on another locale landing | 1 runs |
| parser calls, an effect of 500 t calls, on another locale landing | 500 calls |
| loader runs of a cache: false loader, a first page in the browser without a hand-off | 1 runs |

## Sizes

Bytes: the same on every machine.

| Row | Value |
| --- | ---: |
| snapshot({ records: true }) as a page render embeds it (10,000 keys) | 154,613 B |
| snapshot({ records: true }) as a prerendered __data.json holds it (10,000 keys) | 234,549 B |
| browser bundle of the entry, minified | 42,415 B |
| browser bundle of the entry, minified and gzipped | 14,192 B |
| browser bundle of /utils, minified | 8,778 B |
| browser bundle of /utils, minified and gzipped | 3,854 B |
| browser bundle of /kit, minified | 61,886 B |
| browser bundle of /kit, minified and gzipped | 21,197 B |
| browser bundle of defineI18n alone, minified | 52,375 B |
| browser bundle of defineI18n alone, minified and gzipped | 18,026 B |

## Times

Milliseconds and microseconds, of one machine at one time: compare them only with figures measured beside them.

| Row | Median | Spread |
| --- | ---: | --- |
| the first page in the browser without a hand-off, its first commit until settled (10,000 keys) | 1.1 ms | 1.09 ms to 1.11 ms |
| t, a hit (10,000 keys) | 0.513 µs | 0.495 µs to 0.525 µs |
| t, a missing key (10,000 keys) | 0.583 µs | 0.548 µs to 0.601 µs |
| t, from fallbackLocale (10,000 keys) | 0.528 µs | 0.495 µs to 0.546 µs |
| t, with params (10,000 keys) | 0.474 µs | 0.468 µs to 0.485 µs |
| l, a hit (10,000 keys) | 0.73 µs | 0.714 µs to 0.752 µs |
| t, from the second locale of a fallbackLocale map | 0.664 µs | 0.654 µs to 0.669 µs |
| l, a hit in a locale Intl rejects | 0.642 µs | 0.636 µs to 0.661 µs |
| Object.keys of a loaded table of 200 keys | 2.75 µs | 2.73 µs to 2.78 µs |
| new I18n, 2,000 loader descriptors of 5 locales each | 9.61 ms | 9.39 ms to 10.3 ms |
| addTranslations, preprocess 'full' (10,000 nested keys) | 1.94 ms | 1.94 ms to 1.95 ms |
| addTranslations, preprocess 'preserveArrays' (10,000 nested keys) | 1.96 ms | 1.95 ms to 1.97 ms |
| addTranslations, preprocess 'none' (10,000 nested keys) | 0.00695 ms | 0.00688 ms to 0.00732 ms |
| addTranslations, preprocess 'full' (100,000 nested keys) | 27.3 ms | 26.9 ms to 30.6 ms |
| addTranslations, preprocess 'preserveArrays' (100,000 nested keys) | 27.3 ms | 27 ms to 28.1 ms |
| addTranslations, preprocess 'none' (100,000 nested keys) | 0.00946 ms | 0.00779 ms to 0.0111 ms |
| addTranslations, a seed over a flat namespace of 2,000 delivered keys | 4.1 ms | 4.05 ms to 4.15 ms |
| a namespace delivered again, filled by 1 loader (beside 10,000 keys) | 3.1 ms | 3.06 ms to 3.12 ms |
| a namespace delivered again, filled by 10 loaders (beside 10,000 keys) | 3.79 ms | 3.42 ms to 3.85 ms |
| a namespace delivered again, filled by 50 loaders (beside 10,000 keys) | 9.4 ms | 9.36 ms to 9.46 ms |
| setRoute, a sibling loader replacing 10,000 strings | 16.2 ms | 16.2 ms to 16.4 ms |
| setRoute, a sibling loader shortening 100 lists of 10 to 5 items (beside 10,000 keys) | 5.21 ms | 5.16 ms to 5.24 ms |
| setRoute, a sibling loader shortening a list of 10 to 5 items (beside 10,000 keys) | 3.49 ms | 3.48 ms to 3.53 ms |
| setRoute, a sibling loader replacing 1,000 lists of 10 items by as long ones | 8.67 ms | 8.61 ms to 8.69 ms |
| setRoute, a sibling loader emptying a list of 200 items 12 levels deep (beside 10,000 keys) | 6.04 ms | 6 ms to 6.1 ms |
| setRoute, a sibling loader emptying a list of 200 items 40 levels deep (beside 10,000 keys) | 5.42 ms | 5.38 ms to 5.42 ms |
| snapshot(), preprocess 'none' (10,000 nested keys) | 0.173 ms | 0.165 ms to 0.187 ms |
| addTranslations, a seed over the delivery, preprocess 'none' (10,000 nested keys) | 3.09 ms | 3.08 ms to 3.14 ms |
| snapshot(), preprocess 'preserveArrays' (10,000 keys in lists) | 0.217 ms | 0.214 ms to 0.222 ms |
| addTranslations, a seed over the delivery, preprocess 'preserveArrays' (10,000 keys in lists) | 2.37 ms | 2.35 ms to 2.38 ms |
| snapshot(), preprocess 'full' (a branch 1,000 levels deep) | 0.157 ms | 0.151 ms to 0.158 ms |
| addTranslations, a seed over the delivery, preprocess 'full' (a branch 1,000 levels deep) | 1.67 ms | 1.6 ms to 1.72 ms |
| loadTranslations, 100 namespaces | 0.704 ms | 0.696 ms to 0.719 ms |
| setRoute, to new params among 200 routes | 0.0542 ms | 0.0519 ms to 0.0551 ms |
| a navigation to new params, a loader with cache: false beside a cached one | 0.0571 ms | 0.055 ms to 0.0601 ms |
| setRoute, to new params among 200 routes of 50 locales (10,000 loaders) | 0.048 ms | 0.0469 ms to 0.0506 ms |
| loadTranslations of a new instance, 100 namespaces of 100 locales (10,000 loaders) | 0.699 ms | 0.691 ms to 0.713 ms |
| loadTranslations again, 100 namespaces of 100 locales (10,000 loaders) | 0.354 ms | 0.35 ms to 0.367 ms |
| setLocale, between two loaded locales (10,000 keys) | 0.386 ms | 0.38 ms to 0.404 ms |
| loadTranslations after invalidate(), 500 namespaces delivered again | 1.73 ms | 1.68 ms to 1.79 ms |
| loadTranslations, 500 namespaces while 500 fetches of another route are in flight | 1.67 ms | 1.64 ms to 1.67 ms |
| an activating trigger after a plain hydrate() of 1,600 namespaces, cache: 0 | 0.161 ms | 0.159 ms to 0.172 ms |
| an activating trigger expiring 1,600 loaders of cache: 0 of their own | 0.511 ms | 0.475 ms to 0.535 ms |
| a plain hydrate() of 1,600 namespaces, each loader of cache: 5000 of its own | 1.73 ms | 1.71 ms to 1.77 ms |
| a plain hydrate() of 1,600 namespaces, cache: false | 1.71 ms | 1.67 ms to 1.75 ms |
| a plain hydrate() of 1,600 namespaces sharing a first segment | 1.53 ms | 1.5 ms to 1.56 ms |
| a plain hydrate() of 1,600 namespaces, a seeded one first | 1.43 ms | 1.42 ms to 1.44 ms |
| a plain hydrate() of 50 locales of 200 namespaces | 4.65 ms | 4.53 ms to 4.82 ms |
| a plain hydrate() of 50 locales of 200 namespaces, each loader of cache: 5000 of its own | 6.69 ms | 6.62 ms to 6.73 ms |
| snapshot({ records: true }) (10,000 keys) | 1.17 ms | 1.12 ms to 1.21 ms |
| snapshot({ records: true }), a locale and its fallback of 10 seeded namespaces of 5 keys | 26.3 µs | 26.2 µs to 26.5 µs |
| snapshot(), a level of 2,000 keys holding an own __proto__ key | 0.694 ms | 0.681 ms to 0.7 ms |
| hydrate() (10,000 keys) | 7.53 ms | 7.35 ms to 7.61 ms |
| the server load, a page render (10,000 keys) | 5.11 ms | 5.04 ms to 5.43 ms |
| the server load, a data request under a defaultLocale map of 20 keys, a browser's header | 9.44 µs | 9.28 µs to 10.1 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that refuses a locale | 11.4 µs | 11.4 µs to 11.7 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that names no locale served, which the defaults answer | 7.88 µs | 7.82 µs to 7.96 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that names no locale served and refuses the default | 9.29 µs | 9.22 µs to 9.39 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header of 100 ranges, of several subtags, that refuses every locale a key lists | 302 µs | 300 µs to 310 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a locale preferredLocale answers beside a header of 100 ranges | 4.3 µs | 4.27 µs to 4.37 µs |
| the universal load, a page render after its server load (10,000 keys) | 0.194 ms | 0.189 ms to 0.2 ms |
| reroute, a translated pathname (10 entries of 5 locales) | 1.2 µs | 1.14 µs to 1.67 µs |
| delocalize, a translated pathname (10 entries of 5 locales) | 0.687 µs | 0.674 µs to 0.716 µs |
| reroute, a pathname no entry translates (10 entries of 5 locales) | 0.502 µs | 0.446 µs to 0.599 µs |
| reroute, a pathname another pathname of its page serves (10 entries of 5 locales) | 3.99 µs | 3.95 µs to 4.05 µs |
| reroute, a pathname of a pattern the locales share (10 entries of 5 locales) | 0.93 µs | 0.918 µs to 0.965 µs |
| localizePath, a canonical path to a locale (10 entries of 5 locales) | 1.28 µs | 1.25 µs to 1.29 µs |
| localizePath of delocalize, a translated pathname to another locale (10 entries of 5 locales) | 1.95 µs | 1.94 µs to 2 µs |
| reroute, a translated pathname (1,000 entries of 5 locales) | 1.64 µs | 1.44 µs to 2.07 µs |
| delocalize, a translated pathname (1,000 entries of 5 locales) | 1.21 µs | 0.717 µs to 1.25 µs |
| reroute, a pathname no entry translates (1,000 entries of 5 locales) | 0.398 µs | 0.392 µs to 0.402 µs |
| reroute, a pathname another pathname of its page serves (1,000 entries of 5 locales) | 4.27 µs | 4.26 µs to 4.32 µs |
| reroute, a pathname of a pattern the locales share (1,000 entries of 5 locales) | 1 µs | 0.978 µs to 1.03 µs |
| localizePath, a canonical path to a locale (1,000 entries of 5 locales) | 1.4 µs | 1.36 µs to 1.42 µs |
| localizePath of delocalize, a translated pathname to another locale (1,000 entries of 5 locales) | 2.19 µs | 2.15 µs to 2.21 µs |
| reroute, its first call, which compiles the table (1,000 entries of 5 locales) | 15.8 ms | 14.2 ms to 16.2 ms |
| reroute, its first call, which compiles a table the locales share half of (1,000 entries of 5 locales) | 15.2 ms | 14.5 ms to 16 ms |
| reroute, a pathname of 1,000 segments | 39.6 µs | 39.5 µs to 39.6 µs |
| reroute, a pathname of 1,000 segments another pathname of its page serves | 167 µs | 167 µs to 169 µs |
| the server load, a page render on a domain (10,000 keys) | 5.78 ms | 5.74 ms to 5.81 ms |
| delocalize, a URL on a domain (5 domains) | 0.204 µs | 0.194 µs to 0.216 µs |
| localizeHref, a link to the domain of another locale (5 domains) | 0.158 µs | 0.149 µs to 0.169 µs |
| reroute, a translated pathname on a host of its locale (10 entries of 5 locales, 2 hosts) | 1.25 µs | 1.21 µs to 1.31 µs |
| reroute, a translated pathname on a host of other locales (10 entries of 5 locales, 2 hosts) | 4.24 µs | 4.2 µs to 4.31 µs |
| delocalize, a translated pathname on a host of its locale (10 entries of 5 locales, 2 hosts) | 1.34 µs | 1.31 µs to 1.35 µs |
| delocalize, a pathname of a pattern the 3 locales of its host share (10 entries of 5 locales, 2 hosts) | 1.29 µs | 1.28 µs to 1.33 µs |
| reroute, a translated pathname on a host of its locale (1,000 entries of 5 locales, 2 hosts) | 1.27 µs | 1.25 µs to 1.34 µs |
| reroute, a translated pathname on a host of other locales (1,000 entries of 5 locales, 2 hosts) | 4.48 µs | 4.45 µs to 4.55 µs |
| delocalize, a translated pathname on a host of its locale (1,000 entries of 5 locales, 2 hosts) | 1.41 µs | 1.38 µs to 1.43 µs |
| delocalize, a pathname of a pattern the 3 locales of its host share (1,000 entries of 5 locales, 2 hosts) | 1.35 µs | 1.31 µs to 1.36 µs |

## Heap

Bytes of heap retained, read in a process of their own without V8's compilers: they move by a few bytes from process to process, differ from one Node version to another, and a reading near zero, on either side of it, means nothing retained.

| Row | Median | Spread |
| --- | ---: | --- |
| heap retained by 10,000 navigations to new params | -168 B | -168 B to -168 B |
| heap retained per additional instance holding a table of the same 200 keys | 21,834 B | 21,834 B to 21,834 B |
| heap retained per additional instance holding a table of the same 1,000 keys | 72,214 B | 72,214 B to 72,214 B |
