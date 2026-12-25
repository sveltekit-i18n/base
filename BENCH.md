# Benchmark

What `npm run bench` measured on `@sveltekit-i18n/base` 3.7.1, written by the release that published it. A pull request compares its branch with its base in a comment; this file keeps the figures of each release beside its code.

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
| the first page in the browser without a hand-off, its first commit until settled (10,000 keys) | 1.45 ms | 1.4 ms to 1.6 ms |
| t, a hit (10,000 keys) | 0.692 µs | 0.672 µs to 0.702 µs |
| t, a missing key (10,000 keys) | 0.746 µs | 0.736 µs to 0.76 µs |
| t, from fallbackLocale (10,000 keys) | 0.706 µs | 0.694 µs to 0.71 µs |
| t, with params (10,000 keys) | 0.687 µs | 0.678 µs to 0.698 µs |
| l, a hit (10,000 keys) | 0.987 µs | 0.965 µs to 1.06 µs |
| t, from the second locale of a fallbackLocale map | 0.879 µs | 0.877 µs to 0.89 µs |
| l, a hit in a locale Intl rejects | 0.882 µs | 0.855 µs to 0.899 µs |
| Object.keys of a loaded table of 200 keys | 4.21 µs | 4.08 µs to 4.32 µs |
| new I18n, 2,000 loader descriptors of 5 locales each | 15 ms | 14.7 ms to 15.5 ms |
| addTranslations, preprocess 'full' (10,000 nested keys) | 2.3 ms | 2.28 ms to 2.35 ms |
| addTranslations, preprocess 'preserveArrays' (10,000 nested keys) | 2.33 ms | 2.28 ms to 2.37 ms |
| addTranslations, preprocess 'none' (10,000 nested keys) | 0.0145 ms | 0.0139 ms to 0.0154 ms |
| addTranslations, preprocess 'full' (100,000 nested keys) | 33.5 ms | 31.7 ms to 36 ms |
| addTranslations, preprocess 'preserveArrays' (100,000 nested keys) | 30.8 ms | 30.1 ms to 31.9 ms |
| addTranslations, preprocess 'none' (100,000 nested keys) | 0.0177 ms | 0.017 ms to 0.0182 ms |
| addTranslations, a seed over a flat namespace of 2,000 delivered keys | 5.5 ms | 5.02 ms to 6.02 ms |
| a namespace delivered again, filled by 1 loader (beside 10,000 keys) | 3.37 ms | 3.3 ms to 3.72 ms |
| a namespace delivered again, filled by 10 loaders (beside 10,000 keys) | 3.68 ms | 3.66 ms to 3.73 ms |
| a namespace delivered again, filled by 50 loaders (beside 10,000 keys) | 11.6 ms | 11.4 ms to 11.7 ms |
| setRoute, a sibling loader replacing 10,000 strings | 20.9 ms | 20.8 ms to 21.1 ms |
| setRoute, a sibling loader shortening 100 lists of 10 to 5 items (beside 10,000 keys) | 7.05 ms | 6.98 ms to 7.18 ms |
| setRoute, a sibling loader shortening a list of 10 to 5 items (beside 10,000 keys) | 4.8 ms | 4.76 ms to 4.83 ms |
| setRoute, a sibling loader replacing 1,000 lists of 10 items by as long ones | 11.8 ms | 11.7 ms to 11.8 ms |
| setRoute, a sibling loader emptying a list of 200 items 12 levels deep (beside 10,000 keys) | 8.52 ms | 8.43 ms to 8.58 ms |
| setRoute, a sibling loader emptying a list of 200 items 40 levels deep (beside 10,000 keys) | 7.13 ms | 7.05 ms to 7.17 ms |
| snapshot(), preprocess 'none' (10,000 nested keys) | 0.243 ms | 0.242 ms to 0.25 ms |
| addTranslations, a seed over the delivery, preprocess 'none' (10,000 nested keys) | 4.42 ms | 4.36 ms to 4.43 ms |
| snapshot(), preprocess 'preserveArrays' (10,000 keys in lists) | 0.322 ms | 0.318 ms to 0.33 ms |
| addTranslations, a seed over the delivery, preprocess 'preserveArrays' (10,000 keys in lists) | 3.65 ms | 3.58 ms to 3.69 ms |
| snapshot(), preprocess 'full' (a branch 1,000 levels deep) | 0.209 ms | 0.192 ms to 0.283 ms |
| addTranslations, a seed over the delivery, preprocess 'full' (a branch 1,000 levels deep) | 2.28 ms | 2.26 ms to 2.35 ms |
| loadTranslations, 100 namespaces | 0.873 ms | 0.86 ms to 0.885 ms |
| setRoute, to new params among 200 routes | 0.132 ms | 0.13 ms to 0.137 ms |
| a navigation to new params, a loader with cache: false beside a cached one | 0.147 ms | 0.144 ms to 0.15 ms |
| setRoute, to new params among 200 routes of 50 locales (10,000 loaders) | 0.122 ms | 0.119 ms to 0.128 ms |
| loadTranslations of a new instance, 100 namespaces of 100 locales (10,000 loaders) | 0.94 ms | 0.908 ms to 1 ms |
| loadTranslations again, 100 namespaces of 100 locales (10,000 loaders) | 0.505 ms | 0.496 ms to 0.514 ms |
| setLocale, between two loaded locales (10,000 keys) | 0.519 ms | 0.506 ms to 0.524 ms |
| loadTranslations after invalidate(), 500 namespaces delivered again | 2.08 ms | 2 ms to 2.11 ms |
| loadTranslations, 500 namespaces while 500 fetches of another route are in flight | 1.88 ms | 1.85 ms to 1.99 ms |
| an activating trigger after a plain hydrate() of 1,600 namespaces, cache: 0 | 0.179 ms | 0.165 ms to 0.204 ms |
| an activating trigger expiring 1,600 loaders of cache: 0 of their own | 0.581 ms | 0.571 ms to 0.658 ms |
| a plain hydrate() of 1,600 namespaces, each loader of cache: 5000 of its own | 1.88 ms | 1.82 ms to 1.91 ms |
| a plain hydrate() of 1,600 namespaces, cache: false | 1.82 ms | 1.78 ms to 1.94 ms |
| a plain hydrate() of 1,600 namespaces sharing a first segment | 1.74 ms | 1.66 ms to 1.81 ms |
| a plain hydrate() of 1,600 namespaces, a seeded one first | 1.46 ms | 1.41 ms to 1.49 ms |
| a plain hydrate() of 50 locales of 200 namespaces | 6.45 ms | 6.41 ms to 6.49 ms |
| a plain hydrate() of 50 locales of 200 namespaces, each loader of cache: 5000 of its own | 10.2 ms | 10 ms to 10.8 ms |
| snapshot({ records: true }) (10,000 keys) | 1.5 ms | 1.47 ms to 1.57 ms |
| snapshot({ records: true }), a locale and its fallback of 10 seeded namespaces of 5 keys | 37.1 µs | 36.9 µs to 37.3 µs |
| snapshot(), a level of 2,000 keys holding an own __proto__ key | 0.757 ms | 0.745 ms to 0.764 ms |
| hydrate() (10,000 keys) | 9.77 ms | 9.67 ms to 9.87 ms |
| the server load, a page render (10,000 keys) | 6.77 ms | 6.64 ms to 7.18 ms |
| the server load, a data request under a defaultLocale map of 20 keys, a browser's header | 13.5 µs | 13.4 µs to 13.8 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that refuses a locale | 16.8 µs | 16.7 µs to 17.1 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that names no locale served, which the defaults answer | 11.3 µs | 11.2 µs to 11.3 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that names no locale served and refuses the default | 13.2 µs | 13.1 µs to 13.2 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header of 100 ranges, of several subtags, that refuses every locale a key lists | 454 µs | 452 µs to 458 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a locale preferredLocale answers beside a header of 100 ranges | 6.2 µs | 6.18 µs to 6.24 µs |
| the universal load, a page render after its server load (10,000 keys) | 0.25 ms | 0.247 ms to 0.256 ms |
| reroute, a translated pathname (10 entries of 5 locales) | 1.94 µs | 1.89 µs to 2.32 µs |
| delocalize, a translated pathname (10 entries of 5 locales) | 1.19 µs | 1.19 µs to 1.22 µs |
| reroute, a pathname no entry translates (10 entries of 5 locales) | 0.707 µs | 0.694 µs to 0.742 µs |
| reroute, a pathname another pathname of its page serves (10 entries of 5 locales) | 6.35 µs | 6.23 µs to 6.38 µs |
| reroute, a pathname of a pattern the locales share (10 entries of 5 locales) | 1.59 µs | 1.57 µs to 1.63 µs |
| localizePath, a canonical path to a locale (10 entries of 5 locales) | 2.18 µs | 2.16 µs to 2.2 µs |
| localizePath of delocalize, a translated pathname to another locale (10 entries of 5 locales) | 3.37 µs | 3.35 µs to 3.41 µs |
| reroute, a translated pathname (1,000 entries of 5 locales) | 2.81 µs | 2.58 µs to 2.88 µs |
| delocalize, a translated pathname (1,000 entries of 5 locales) | 2.11 µs | 1.26 µs to 2.14 µs |
| reroute, a pathname no entry translates (1,000 entries of 5 locales) | 0.636 µs | 0.633 µs to 0.645 µs |
| reroute, a pathname another pathname of its page serves (1,000 entries of 5 locales) | 6.81 µs | 6.77 µs to 6.83 µs |
| reroute, a pathname of a pattern the locales share (1,000 entries of 5 locales) | 1.72 µs | 1.71 µs to 1.74 µs |
| localizePath, a canonical path to a locale (1,000 entries of 5 locales) | 2.37 µs | 2.35 µs to 2.39 µs |
| localizePath of delocalize, a translated pathname to another locale (1,000 entries of 5 locales) | 3.74 µs | 3.71 µs to 3.77 µs |
| reroute, its first call, which compiles the table (1,000 entries of 5 locales) | 20.4 ms | 19.2 ms to 23 ms |
| reroute, its first call, which compiles a table the locales share half of (1,000 entries of 5 locales) | 20.4 ms | 20.1 ms to 21.5 ms |
| reroute, a pathname of 1,000 segments | 52.4 µs | 52.2 µs to 52.5 µs |
| reroute, a pathname of 1,000 segments another pathname of its page serves | 218 µs | 217 µs to 219 µs |
| the server load, a page render on a domain (10,000 keys) | 7.22 ms | 7.09 ms to 7.62 ms |
| delocalize, a URL on a domain (5 domains) | 0.373 µs | 0.361 µs to 0.38 µs |
| localizeHref, a link to the domain of another locale (5 domains) | 0.251 µs | 0.155 µs to 0.271 µs |
| reroute, a translated pathname on a host of its locale (10 entries of 5 locales, 2 hosts) | 2.05 µs | 2.02 µs to 2.22 µs |
| reroute, a translated pathname on a host of other locales (10 entries of 5 locales, 2 hosts) | 6.74 µs | 6.7 µs to 6.81 µs |
| delocalize, a translated pathname on a host of its locale (10 entries of 5 locales, 2 hosts) | 2.21 µs | 2.18 µs to 2.22 µs |
| delocalize, a pathname of a pattern the 3 locales of its host share (10 entries of 5 locales, 2 hosts) | 2.23 µs | 2.2 µs to 2.26 µs |
| reroute, a translated pathname on a host of its locale (1,000 entries of 5 locales, 2 hosts) | 2.2 µs | 2.18 µs to 2.2 µs |
| reroute, a translated pathname on a host of other locales (1,000 entries of 5 locales, 2 hosts) | 7.27 µs | 7.19 µs to 7.29 µs |
| delocalize, a translated pathname on a host of its locale (1,000 entries of 5 locales, 2 hosts) | 2.42 µs | 2.38 µs to 2.42 µs |
| delocalize, a pathname of a pattern the 3 locales of its host share (1,000 entries of 5 locales, 2 hosts) | 2.34 µs | 2.33 µs to 2.36 µs |

## Heap

Bytes of heap retained, read in a process of their own without V8's compilers: they move by a few bytes from process to process, differ from one Node version to another, and a reading near zero, on either side of it, means nothing retained.

| Row | Median | Spread |
| --- | ---: | --- |
| heap retained by 10,000 navigations to new params | -240 B | -240 B to -240 B |
| heap retained per additional instance holding a table of the same 200 keys | 21,907 B | 21,907 B to 21,907 B |
| heap retained per additional instance holding a table of the same 1,000 keys | 72,258 B | 72,258 B to 72,258 B |
