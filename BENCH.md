# Benchmark

What `npm run bench` measured on `@sveltekit-i18n/base` 3.5.0, written by the release that published it. A pull request compares its branch with its base in a comment; this file keeps the figures of each release beside its code.

Node v24.22.3, linux x64; times and heap readings are medians of 11 processes, a time each the median of its rounds; a spread leaves out the lowest and the highest quarter of them, rounded down.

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
| browser bundle of the entry, minified | 32,713 B |
| browser bundle of the entry, minified and gzipped | 10,820 B |
| browser bundle of /utils, minified | 7,359 B |
| browser bundle of /utils, minified and gzipped | 3,289 B |
| browser bundle of /kit, minified | 52,140 B |
| browser bundle of /kit, minified and gzipped | 17,807 B |
| browser bundle of defineI18n alone, minified | 42,631 B |
| browser bundle of defineI18n alone, minified and gzipped | 14,662 B |

## Times

Milliseconds and microseconds, of one machine at one time: compare them only with figures measured beside them.

| Row | Median | Spread |
| --- | ---: | --- |
| the first page in the browser without a hand-off, its first commit until settled (10,000 keys) | 1.2 ms | 1.17 ms to 1.36 ms |
| t, a hit (10,000 keys) | 0.519 µs | 0.497 µs to 0.588 µs |
| t, a missing key (10,000 keys) | 0.557 µs | 0.538 µs to 0.59 µs |
| t, from fallbackLocale (10,000 keys) | 0.508 µs | 0.505 µs to 0.521 µs |
| t, with params (10,000 keys) | 0.478 µs | 0.469 µs to 0.491 µs |
| l, a hit (10,000 keys) | 0.744 µs | 0.737 µs to 0.749 µs |
| t, from the second locale of a fallbackLocale map | 0.667 µs | 0.66 µs to 0.671 µs |
| l, a hit in a locale Intl rejects | 0.675 µs | 0.669 µs to 0.683 µs |
| Object.keys of a loaded table of 200 keys | 2.8 µs | 2.76 µs to 2.88 µs |
| new I18n, 2,000 loader descriptors of 5 locales each | 10.3 ms | 10.2 ms to 10.3 ms |
| addTranslations, preprocess 'full' (10,000 nested keys) | 1.99 ms | 1.98 ms to 2.02 ms |
| addTranslations, preprocess 'preserveArrays' (10,000 nested keys) | 1.98 ms | 1.96 ms to 1.99 ms |
| addTranslations, preprocess 'none' (10,000 nested keys) | 0.0103 ms | 0.00762 ms to 0.0106 ms |
| addTranslations, preprocess 'full' (100,000 nested keys) | 34 ms | 33.2 ms to 37 ms |
| addTranslations, preprocess 'preserveArrays' (100,000 nested keys) | 33.7 ms | 31.5 ms to 37.2 ms |
| addTranslations, preprocess 'none' (100,000 nested keys) | 0.00872 ms | 0.00747 ms to 0.00971 ms |
| addTranslations, a seed over a flat namespace of 2,000 delivered keys | 4.37 ms | 4.33 ms to 4.39 ms |
| a namespace delivered again, filled by 1 loader (beside 10,000 keys) | 3.06 ms | 3.04 ms to 3.08 ms |
| a namespace delivered again, filled by 10 loaders (beside 10,000 keys) | 3.39 ms | 3.37 ms to 3.4 ms |
| a namespace delivered again, filled by 50 loaders (beside 10,000 keys) | 9.91 ms | 9.69 ms to 10.2 ms |
| loadTranslations, 100 namespaces | 0.804 ms | 0.798 ms to 0.814 ms |
| setRoute, to new params among 200 routes | 0.0642 ms | 0.0623 ms to 0.0656 ms |
| a navigation to new params, a loader with cache: false beside a cached one | 0.0566 ms | 0.0545 ms to 0.0668 ms |
| setRoute, to new params among 200 routes of 50 locales (10,000 loaders) | 0.0541 ms | 0.0507 ms to 0.0566 ms |
| loadTranslations of a new instance, 100 namespaces of 100 locales (10,000 loaders) | 0.861 ms | 0.858 ms to 0.895 ms |
| loadTranslations again, 100 namespaces of 100 locales (10,000 loaders) | 1.19 ms | 1.16 ms to 1.21 ms |
| setLocale, between two loaded locales (10,000 keys) | 0.382 ms | 0.374 ms to 0.389 ms |
| snapshot({ records: true }) (10,000 keys) | 1.35 ms | 1.33 ms to 1.4 ms |
| snapshot({ records: true }), a locale and its fallback of 10 seeded namespaces of 5 keys | 50.4 µs | 49.6 µs to 51.5 µs |
| snapshot(), a level of 2,000 keys holding an own __proto__ key | 0.648 ms | 0.644 ms to 0.8 ms |
| hydrate() (10,000 keys) | 7.45 ms | 7.24 ms to 7.49 ms |
| the server load, a page render (10,000 keys) | 14.8 ms | 14.6 ms to 15.6 ms |
| the server load, a data request under a defaultLocale map of 20 keys, a browser's header | 10.6 µs | 10.5 µs to 10.9 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that refuses a locale | 14.3 µs | 13.8 µs to 14.5 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that names no locale served, which the defaults answer | 9.12 µs | 8.94 µs to 9.32 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that names no locale served and refuses the default | 10.6 µs | 10.3 µs to 10.8 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header of 100 ranges, of several subtags, that refuses every locale a key lists | 306 µs | 303 µs to 309 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a locale preferredLocale answers beside a header of 100 ranges | 5.79 µs | 5.57 µs to 5.81 µs |
| the universal load, a page render after its server load (10,000 keys) | 0.231 ms | 0.227 ms to 0.249 ms |
| reroute, a translated pathname (10 entries of 5 locales) | 1.42 µs | 1.35 µs to 1.61 µs |
| delocalize, a translated pathname (10 entries of 5 locales) | 0.721 µs | 0.705 µs to 0.766 µs |
| reroute, a pathname no entry translates (10 entries of 5 locales) | 0.569 µs | 0.487 µs to 0.598 µs |
| reroute, a pathname another pathname of its page serves (10 entries of 5 locales) | 4.07 µs | 3.97 µs to 4.11 µs |
| reroute, a pathname of a pattern the locales share (10 entries of 5 locales) | 0.971 µs | 0.948 µs to 0.985 µs |
| localizePath, a canonical path to a locale (10 entries of 5 locales) | 1.29 µs | 1.28 µs to 1.3 µs |
| localizePath of delocalize, a translated pathname to another locale (10 entries of 5 locales) | 1.98 µs | 1.96 µs to 2.01 µs |
| reroute, a translated pathname (1,000 entries of 5 locales) | 1.11 µs | 1.1 µs to 1.12 µs |
| delocalize, a translated pathname (1,000 entries of 5 locales) | 0.711 µs | 0.705 µs to 0.72 µs |
| reroute, a pathname no entry translates (1,000 entries of 5 locales) | 0.402 µs | 0.396 µs to 0.427 µs |
| reroute, a pathname another pathname of its page serves (1,000 entries of 5 locales) | 4.28 µs | 4.16 µs to 4.32 µs |
| reroute, a pathname of a pattern the locales share (1,000 entries of 5 locales) | 1.01 µs | 1 µs to 1.03 µs |
| localizePath, a canonical path to a locale (1,000 entries of 5 locales) | 1.39 µs | 1.37 µs to 1.41 µs |
| localizePath of delocalize, a translated pathname to another locale (1,000 entries of 5 locales) | 2.17 µs | 2.15 µs to 2.22 µs |
| reroute, its first call, which compiles the table (1,000 entries of 5 locales) | 13.8 ms | 13.5 ms to 15.6 ms |
| reroute, its first call, which compiles a table the locales share half of (1,000 entries of 5 locales) | 16.2 ms | 15.1 ms to 17.3 ms |
| reroute, a pathname of 1,000 segments | 40.2 µs | 40.2 µs to 40.3 µs |
| reroute, a pathname of 1,000 segments another pathname of its page serves | 171 µs | 170 µs to 171 µs |
| the server load, a page render on a domain (10,000 keys) | 16.8 ms | 16.1 ms to 17.1 ms |
| delocalize, a URL on a domain (5 domains) | 0.205 µs | 0.201 µs to 0.209 µs |
| localizeHref, a link to the domain of another locale (5 domains) | 0.163 µs | 0.129 µs to 0.17 µs |
| reroute, a translated pathname on a host of its locale (10 entries of 5 locales, 2 hosts) | 1.24 µs | 1.23 µs to 1.33 µs |
| reroute, a translated pathname on a host of other locales (10 entries of 5 locales, 2 hosts) | 4.19 µs | 4.13 µs to 4.29 µs |
| delocalize, a translated pathname on a host of its locale (10 entries of 5 locales, 2 hosts) | 1.32 µs | 1.3 µs to 1.43 µs |
| delocalize, a pathname of a pattern the 3 locales of its host share (10 entries of 5 locales, 2 hosts) | 1.31 µs | 1.3 µs to 1.32 µs |
| reroute, a translated pathname on a host of its locale (1,000 entries of 5 locales, 2 hosts) | 1.28 µs | 1.27 µs to 1.29 µs |
| reroute, a translated pathname on a host of other locales (1,000 entries of 5 locales, 2 hosts) | 4.46 µs | 4.36 µs to 4.47 µs |
| delocalize, a translated pathname on a host of its locale (1,000 entries of 5 locales, 2 hosts) | 1.41 µs | 1.39 µs to 1.42 µs |
| delocalize, a pathname of a pattern the 3 locales of its host share (1,000 entries of 5 locales, 2 hosts) | 1.35 µs | 1.35 µs to 1.37 µs |

## Heap

Bytes of heap retained, read in a process of their own without V8's compilers: they move by a few bytes from process to process, differ from one Node version to another, and a reading near zero, on either side of it, means nothing retained.

| Row | Median | Spread |
| --- | ---: | --- |
| heap retained by 10,000 navigations to new params | -200 B | -200 B to -200 B |
| heap retained per additional instance holding a table of the same 200 keys | 21,504 B | 21,504 B to 21,504 B |
| heap retained per additional instance holding a table of the same 1,000 keys | 71,614 B | 71,614 B to 71,614 B |
