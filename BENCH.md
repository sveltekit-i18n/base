# Benchmark

What `npm run bench` measured on `@sveltekit-i18n/base` 3.7.0, written by the release that published it. A pull request compares its branch with its base in a comment; this file keeps the figures of each release beside its code.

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
| loader runs of a navigation to a prerendered page in another locale (50 loaders) | 0 runs |

## Sizes

Bytes: the same on every machine.

| Row | Value |
| --- | ---: |
| snapshot({ records: true }) as a page render embeds it (10,000 keys) | 154,613 B |
| snapshot({ records: true }) as a prerendered __data.json holds it (10,000 keys) | 234,549 B |
| browser bundle of the entry, minified | 42,993 B |
| browser bundle of the entry, minified and gzipped | 14,313 B |
| browser bundle of /utils, minified | 8,941 B |
| browser bundle of /utils, minified and gzipped | 3,894 B |
| browser bundle of /kit, minified | 63,069 B |
| browser bundle of /kit, minified and gzipped | 21,511 B |
| browser bundle of defineI18n alone, minified | 53,580 B |
| browser bundle of defineI18n alone, minified and gzipped | 18,374 B |

## Times

Milliseconds and microseconds, of one machine at one time: compare them only with figures measured beside them.

| Row | Median | Spread |
| --- | ---: | --- |
| the first page in the browser without a hand-off, its first commit until settled (10,000 keys) | 1.66 ms | 1.56 ms to 1.77 ms |
| t, a hit (10,000 keys) | 0.688 µs | 0.674 µs to 0.722 µs |
| t, a missing key (10,000 keys) | 0.726 µs | 0.707 µs to 0.75 µs |
| t, from fallbackLocale (10,000 keys) | 0.7 µs | 0.682 µs to 0.702 µs |
| t, with params (10,000 keys) | 0.687 µs | 0.674 µs to 0.699 µs |
| l, a hit (10,000 keys) | 0.98 µs | 0.944 µs to 1.14 µs |
| t, from the second locale of a fallbackLocale map | 0.846 µs | 0.833 µs to 0.861 µs |
| l, a hit in a locale Intl rejects | 0.838 µs | 0.82 µs to 0.862 µs |
| Object.keys of a loaded table of 200 keys | 4.66 µs | 4.57 µs to 4.75 µs |
| new I18n, 2,000 loader descriptors of 5 locales each | 15.3 ms | 15 ms to 15.7 ms |
| addTranslations, preprocess 'full' (10,000 nested keys) | 2.38 ms | 2.37 ms to 2.42 ms |
| addTranslations, preprocess 'preserveArrays' (10,000 nested keys) | 2.39 ms | 2.36 ms to 2.42 ms |
| addTranslations, preprocess 'none' (10,000 nested keys) | 0.0106 ms | 0.0105 ms to 0.0108 ms |
| addTranslations, preprocess 'full' (100,000 nested keys) | 43.6 ms | 39.6 ms to 45.6 ms |
| addTranslations, preprocess 'preserveArrays' (100,000 nested keys) | 41 ms | 39.3 ms to 44 ms |
| addTranslations, preprocess 'none' (100,000 nested keys) | 0.014 ms | 0.0133 ms to 0.0144 ms |
| addTranslations, a seed over a flat namespace of 2,000 delivered keys | 5.27 ms | 5.21 ms to 5.4 ms |
| a namespace delivered again, filled by 1 loader (beside 10,000 keys) | 3.76 ms | 3.59 ms to 4.03 ms |
| a namespace delivered again, filled by 10 loaders (beside 10,000 keys) | 4.03 ms | 3.99 ms to 4.17 ms |
| a namespace delivered again, filled by 50 loaders (beside 10,000 keys) | 13.4 ms | 13 ms to 14.2 ms |
| setRoute, a sibling loader replacing 10,000 strings | 23.5 ms | 23 ms to 24 ms |
| setRoute, a sibling loader shortening 100 lists of 10 to 5 items (beside 10,000 keys) | 7.62 ms | 7.53 ms to 7.67 ms |
| setRoute, a sibling loader shortening a list of 10 to 5 items (beside 10,000 keys) | 5.2 ms | 5.14 ms to 5.24 ms |
| setRoute, a sibling loader replacing 1,000 lists of 10 items by as long ones | 12.5 ms | 12.4 ms to 12.7 ms |
| setRoute, a sibling loader emptying a list of 200 items 12 levels deep (beside 10,000 keys) | 8.92 ms | 8.88 ms to 9 ms |
| setRoute, a sibling loader emptying a list of 200 items 40 levels deep (beside 10,000 keys) | 7.96 ms | 7.77 ms to 8.12 ms |
| snapshot(), preprocess 'none' (10,000 nested keys) | 0.226 ms | 0.224 ms to 0.234 ms |
| addTranslations, a seed over the delivery, preprocess 'none' (10,000 nested keys) | 4.35 ms | 4.25 ms to 4.38 ms |
| snapshot(), preprocess 'preserveArrays' (10,000 keys in lists) | 0.315 ms | 0.314 ms to 0.32 ms |
| addTranslations, a seed over the delivery, preprocess 'preserveArrays' (10,000 keys in lists) | 3.35 ms | 3.33 ms to 3.41 ms |
| snapshot(), preprocess 'full' (a branch 1,000 levels deep) | 0.203 ms | 0.197 ms to 0.216 ms |
| addTranslations, a seed over the delivery, preprocess 'full' (a branch 1,000 levels deep) | 2.29 ms | 2.17 ms to 2.32 ms |
| loadTranslations, 100 namespaces | 0.855 ms | 0.844 ms to 0.882 ms |
| setRoute, to new params among 200 routes | 0.105 ms | 0.102 ms to 0.111 ms |
| a navigation to new params, a loader with cache: false beside a cached one | 0.113 ms | 0.104 ms to 0.117 ms |
| setRoute, to new params among 200 routes of 50 locales (10,000 loaders) | 0.101 ms | 0.0991 ms to 0.103 ms |
| loadTranslations of a new instance, 100 namespaces of 100 locales (10,000 loaders) | 0.978 ms | 0.953 ms to 1.01 ms |
| loadTranslations again, 100 namespaces of 100 locales (10,000 loaders) | 0.489 ms | 0.486 ms to 0.512 ms |
| setLocale, between two loaded locales (10,000 keys) | 0.558 ms | 0.537 ms to 0.586 ms |
| loadTranslations after invalidate(), 500 namespaces delivered again | 2.21 ms | 2.19 ms to 2.33 ms |
| loadTranslations, 500 namespaces while 500 fetches of another route are in flight | 2.11 ms | 2.05 ms to 2.14 ms |
| an activating trigger after a plain hydrate() of 1,600 namespaces, cache: 0 | 0.192 ms | 0.187 ms to 0.204 ms |
| an activating trigger expiring 1,600 loaders of cache: 0 of their own | 0.658 ms | 0.619 ms to 0.696 ms |
| a plain hydrate() of 1,600 namespaces, each loader of cache: 5000 of its own | 1.89 ms | 1.84 ms to 1.92 ms |
| a plain hydrate() of 1,600 namespaces, cache: false | 1.94 ms | 1.82 ms to 2.07 ms |
| a plain hydrate() of 1,600 namespaces sharing a first segment | 1.8 ms | 1.66 ms to 1.94 ms |
| a plain hydrate() of 1,600 namespaces, a seeded one first | 1.43 ms | 1.38 ms to 2.81 ms |
| a plain hydrate() of 50 locales of 200 namespaces | 6.44 ms | 6.17 ms to 6.59 ms |
| a plain hydrate() of 50 locales of 200 namespaces, each loader of cache: 5000 of its own | 9.96 ms | 9.43 ms to 10.8 ms |
| snapshot({ records: true }) (10,000 keys) | 1.58 ms | 1.53 ms to 1.66 ms |
| snapshot({ records: true }), a locale and its fallback of 10 seeded namespaces of 5 keys | 35.7 µs | 35.5 µs to 35.9 µs |
| snapshot(), a level of 2,000 keys holding an own __proto__ key | 0.729 ms | 0.706 ms to 0.736 ms |
| hydrate() (10,000 keys) | 10.6 ms | 10.4 ms to 11.1 ms |
| the server load, a page render (10,000 keys) | 7.36 ms | 7.1 ms to 7.71 ms |
| the server load, a data request under a defaultLocale map of 20 keys, a browser's header | 13.3 µs | 13.1 µs to 13.4 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that refuses a locale | 16.6 µs | 16.2 µs to 16.8 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that names no locale served, which the defaults answer | 11.2 µs | 11.1 µs to 11.4 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that names no locale served and refuses the default | 13.1 µs | 12.8 µs to 13.3 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header of 100 ranges, of several subtags, that refuses every locale a key lists | 435 µs | 433 µs to 440 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a locale preferredLocale answers beside a header of 100 ranges | 6.68 µs | 6.54 µs to 6.71 µs |
| the universal load, a page render after its server load (10,000 keys) | 0.276 ms | 0.267 ms to 0.281 ms |
| reroute, a translated pathname (10 entries of 5 locales) | 1.9 µs | 1.86 µs to 2.14 µs |
| delocalize, a translated pathname (10 entries of 5 locales) | 1.26 µs | 1.2 µs to 1.28 µs |
| reroute, a pathname no entry translates (10 entries of 5 locales) | 0.675 µs | 0.647 µs to 0.727 µs |
| reroute, a pathname another pathname of its page serves (10 entries of 5 locales) | 5.86 µs | 5.82 µs to 5.9 µs |
| reroute, a pathname of a pattern the locales share (10 entries of 5 locales) | 1.53 µs | 1.5 µs to 1.56 µs |
| localizePath, a canonical path to a locale (10 entries of 5 locales) | 2.11 µs | 2.1 µs to 2.12 µs |
| localizePath of delocalize, a translated pathname to another locale (10 entries of 5 locales) | 3.28 µs | 3.25 µs to 3.28 µs |
| reroute, a translated pathname (1,000 entries of 5 locales) | 2.52 µs | 1.76 µs to 2.86 µs |
| delocalize, a translated pathname (1,000 entries of 5 locales) | 2.26 µs | 1.2 µs to 2.28 µs |
| reroute, a pathname no entry translates (1,000 entries of 5 locales) | 0.579 µs | 0.563 µs to 0.588 µs |
| reroute, a pathname another pathname of its page serves (1,000 entries of 5 locales) | 6.33 µs | 6.28 µs to 6.35 µs |
| reroute, a pathname of a pattern the locales share (1,000 entries of 5 locales) | 1.62 µs | 1.6 µs to 1.63 µs |
| localizePath, a canonical path to a locale (1,000 entries of 5 locales) | 2.27 µs | 2.27 µs to 2.29 µs |
| localizePath of delocalize, a translated pathname to another locale (1,000 entries of 5 locales) | 3.57 µs | 3.55 µs to 3.58 µs |
| reroute, its first call, which compiles the table (1,000 entries of 5 locales) | 21.3 ms | 19.9 ms to 22 ms |
| reroute, its first call, which compiles a table the locales share half of (1,000 entries of 5 locales) | 21 ms | 20 ms to 21.5 ms |
| reroute, a pathname of 1,000 segments | 52.4 µs | 52 µs to 52.9 µs |
| reroute, a pathname of 1,000 segments another pathname of its page serves | 228 µs | 225 µs to 232 µs |
| the server load, a page render on a domain (10,000 keys) | 7.46 ms | 7.41 ms to 7.86 ms |
| delocalize, a URL on a domain (5 domains) | 0.326 µs | 0.309 µs to 0.336 µs |
| localizeHref, a link to the domain of another locale (5 domains) | 0.232 µs | 0.226 µs to 0.233 µs |
| reroute, a translated pathname on a host of its locale (10 entries of 5 locales, 2 hosts) | 2.22 µs | 2.08 µs to 2.28 µs |
| reroute, a translated pathname on a host of other locales (10 entries of 5 locales, 2 hosts) | 6.38 µs | 6.34 µs to 6.47 µs |
| delocalize, a translated pathname on a host of its locale (10 entries of 5 locales, 2 hosts) | 2.22 µs | 2.21 µs to 2.24 µs |
| delocalize, a pathname of a pattern the 3 locales of its host share (10 entries of 5 locales, 2 hosts) | 2.26 µs | 2.24 µs to 2.29 µs |
| reroute, a translated pathname on a host of its locale (1,000 entries of 5 locales, 2 hosts) | 2.11 µs | 2.09 µs to 2.11 µs |
| reroute, a translated pathname on a host of other locales (1,000 entries of 5 locales, 2 hosts) | 6.9 µs | 6.85 µs to 6.96 µs |
| delocalize, a translated pathname on a host of its locale (1,000 entries of 5 locales, 2 hosts) | 2.34 µs | 2.31 µs to 2.37 µs |
| delocalize, a pathname of a pattern the 3 locales of its host share (1,000 entries of 5 locales, 2 hosts) | 2.33 µs | 2.29 µs to 2.35 µs |

## Heap

Bytes of heap retained, read in a process of their own without V8's compilers: they move by a few bytes from process to process, differ from one Node version to another, and a reading near zero, on either side of it, means nothing retained.

| Row | Median | Spread |
| --- | ---: | --- |
| heap retained by 10,000 navigations to new params | -240 B | -240 B to -240 B |
| heap retained per additional instance holding a table of the same 200 keys | 21,907 B | 21,907 B to 21,907 B |
| heap retained per additional instance holding a table of the same 1,000 keys | 72,258 B | 72,258 B to 72,258 B |
