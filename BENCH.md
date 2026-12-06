# Benchmark

What `npm run bench` measured on `@sveltekit-i18n/base` 3.4.0, written by the release that published it. A pull request compares its branch with its base in a comment; this file keeps the figures of each release beside its code.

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
| browser bundle of the entry, minified | 30,236 B |
| browser bundle of the entry, minified and gzipped | 9,994 B |
| browser bundle of /utils, minified | 4,815 B |
| browser bundle of /utils, minified and gzipped | 2,294 B |
| browser bundle of /kit, minified | 48,125 B |
| browser bundle of /kit, minified and gzipped | 16,464 B |
| browser bundle of defineI18n alone, minified | 38,617 B |
| browser bundle of defineI18n alone, minified and gzipped | 13,315 B |

## Times

Milliseconds and microseconds, of one machine at one time: compare them only with figures measured beside them.

| Row | Median | Spread |
| --- | ---: | --- |
| the first page in the browser without a hand-off, its first commit until settled (10,000 keys) | 1.14 ms | 1.12 ms to 1.17 ms |
| t, a hit (10,000 keys) | 0.504 µs | 0.488 µs to 0.51 µs |
| t, a missing key (10,000 keys) | 0.567 µs | 0.547 µs to 0.594 µs |
| t, from fallbackLocale (10,000 keys) | 0.521 µs | 0.511 µs to 0.535 µs |
| t, with params (10,000 keys) | 0.48 µs | 0.476 µs to 0.487 µs |
| l, a hit (10,000 keys) | 0.736 µs | 0.716 µs to 0.743 µs |
| l, a hit in a locale Intl rejects | 0.683 µs | 0.68 µs to 0.697 µs |
| Object.keys of a loaded table of 200 keys | 2.76 µs | 2.69 µs to 2.9 µs |
| new I18n, 2,000 loader descriptors of 5 locales each | 10.6 ms | 9.66 ms to 11.2 ms |
| addTranslations, preprocess 'full' (10,000 nested keys) | 1.99 ms | 1.98 ms to 2 ms |
| addTranslations, preprocess 'preserveArrays' (10,000 nested keys) | 1.98 ms | 1.98 ms to 2 ms |
| addTranslations, preprocess 'none' (10,000 nested keys) | 0.00993 ms | 0.00728 ms to 0.0105 ms |
| addTranslations, preprocess 'full' (100,000 nested keys) | 28.1 ms | 27.9 ms to 29.1 ms |
| addTranslations, preprocess 'preserveArrays' (100,000 nested keys) | 28.6 ms | 28 ms to 30.4 ms |
| addTranslations, preprocess 'none' (100,000 nested keys) | 0.00777 ms | 0.00761 ms to 0.00865 ms |
| addTranslations, a seed over a flat namespace of 2,000 delivered keys | 4.29 ms | 4.27 ms to 4.37 ms |
| a namespace delivered again, filled by 1 loader (beside 10,000 keys) | 3.06 ms | 3.04 ms to 3.1 ms |
| a namespace delivered again, filled by 10 loaders (beside 10,000 keys) | 3.4 ms | 3.38 ms to 3.43 ms |
| a namespace delivered again, filled by 50 loaders (beside 10,000 keys) | 9.48 ms | 9.46 ms to 9.56 ms |
| loadTranslations, 100 namespaces | 0.803 ms | 0.799 ms to 0.81 ms |
| setRoute, to new params among 200 routes | 0.058 ms | 0.0564 ms to 0.0619 ms |
| a navigation to new params, a loader with cache: false beside a cached one | 0.0599 ms | 0.0531 ms to 0.062 ms |
| setRoute, to new params among 200 routes of 50 locales (10,000 loaders) | 0.0654 ms | 0.0523 ms to 0.0678 ms |
| loadTranslations of a new instance, 100 namespaces of 100 locales (10,000 loaders) | 0.849 ms | 0.839 ms to 0.857 ms |
| loadTranslations again, 100 namespaces of 100 locales (10,000 loaders) | 1.19 ms | 1.18 ms to 1.19 ms |
| setLocale, between two loaded locales (10,000 keys) | 0.402 ms | 0.395 ms to 0.408 ms |
| snapshot({ records: true }) (10,000 keys) | 1.34 ms | 1.32 ms to 1.37 ms |
| snapshot({ records: true }), a locale and its fallback of 10 seeded namespaces of 5 keys | 50.4 µs | 50 µs to 50.8 µs |
| snapshot(), a level of 2,000 keys holding an own __proto__ key | 0.647 ms | 0.632 ms to 0.66 ms |
| hydrate() (10,000 keys) | 7.45 ms | 7.23 ms to 7.49 ms |
| the server load, a page render (10,000 keys) | 13.6 ms | 13.4 ms to 14 ms |
| the universal load, a page render after its server load (10,000 keys) | 0.219 ms | 0.216 ms to 0.221 ms |
| reroute, a translated pathname (10 entries of 5 locales) | 1.86 µs | 1.82 µs to 1.91 µs |
| delocalize, a translated pathname (10 entries of 5 locales) | 0.84 µs | 0.678 µs to 0.992 µs |
| reroute, a pathname no entry translates (10 entries of 5 locales) | 0.574 µs | 0.425 µs to 0.588 µs |
| reroute, a pathname another pathname of its page serves (10 entries of 5 locales) | 3.97 µs | 3.9 µs to 4.02 µs |
| reroute, a pathname of a pattern the locales share (10 entries of 5 locales) | 0.941 µs | 0.928 µs to 0.946 µs |
| localizePath, a canonical path to a locale (10 entries of 5 locales) | 1.29 µs | 1.27 µs to 1.31 µs |
| localizePath of delocalize, a translated pathname to another locale (10 entries of 5 locales) | 1.97 µs | 1.96 µs to 2.02 µs |
| reroute, a translated pathname (1,000 entries of 5 locales) | 1.09 µs | 1.08 µs to 1.1 µs |
| delocalize, a translated pathname (1,000 entries of 5 locales) | 0.708 µs | 0.7 µs to 0.726 µs |
| reroute, a pathname no entry translates (1,000 entries of 5 locales) | 0.411 µs | 0.404 µs to 0.472 µs |
| reroute, a pathname another pathname of its page serves (1,000 entries of 5 locales) | 4.21 µs | 4.17 µs to 4.27 µs |
| reroute, a pathname of a pattern the locales share (1,000 entries of 5 locales) | 1.01 µs | 0.987 µs to 1.02 µs |
| localizePath, a canonical path to a locale (1,000 entries of 5 locales) | 1.39 µs | 1.36 µs to 1.4 µs |
| localizePath of delocalize, a translated pathname to another locale (1,000 entries of 5 locales) | 2.17 µs | 2.14 µs to 2.18 µs |
| reroute, its first call, which compiles the table (1,000 entries of 5 locales) | 12.7 ms | 12.5 ms to 13.1 ms |
| reroute, its first call, which compiles a table the locales share half of (1,000 entries of 5 locales) | 14.5 ms | 14.2 ms to 15.3 ms |
| reroute, a pathname of 1,000 segments | 40 µs | 39.7 µs to 40.1 µs |
| reroute, a pathname of 1,000 segments another pathname of its page serves | 169 µs | 169 µs to 170 µs |
| the server load, a page render on a domain (10,000 keys) | 15.6 ms | 15.4 ms to 15.8 ms |
| delocalize, a URL on a domain (5 domains) | 0.206 µs | 0.202 µs to 0.215 µs |
| localizeHref, a link to the domain of another locale (5 domains) | 0.163 µs | 0.15 µs to 0.17 µs |
| reroute, a translated pathname on a host of its locale (10 entries of 5 locales, 2 hosts) | 1.3 µs | 1.23 µs to 1.3 µs |
| reroute, a translated pathname on a host of other locales (10 entries of 5 locales, 2 hosts) | 4.13 µs | 4.1 µs to 4.16 µs |
| delocalize, a translated pathname on a host of its locale (10 entries of 5 locales, 2 hosts) | 1.32 µs | 1.29 µs to 1.36 µs |
| delocalize, a pathname of a pattern the 3 locales of its host share (10 entries of 5 locales, 2 hosts) | 1.3 µs | 1.25 µs to 1.3 µs |
| reroute, a translated pathname on a host of its locale (1,000 entries of 5 locales, 2 hosts) | 1.27 µs | 1.26 µs to 1.3 µs |
| reroute, a translated pathname on a host of other locales (1,000 entries of 5 locales, 2 hosts) | 4.37 µs | 4.32 µs to 4.4 µs |
| delocalize, a translated pathname on a host of its locale (1,000 entries of 5 locales, 2 hosts) | 1.39 µs | 1.38 µs to 1.4 µs |
| delocalize, a pathname of a pattern the 3 locales of its host share (1,000 entries of 5 locales, 2 hosts) | 1.33 µs | 1.32 µs to 1.35 µs |

## Heap

Bytes of heap retained, read in a process of their own without V8's compilers: they move by a few bytes from process to process, differ from one Node version to another, and a reading near zero, on either side of it, means nothing retained.

| Row | Median | Spread |
| --- | ---: | --- |
| heap retained by 10,000 navigations to new params | -184 B | -184 B to -184 B |
| heap retained per additional instance holding a table of the same 200 keys | 21,340 B | 21,340 B to 21,340 B |
| heap retained per additional instance holding a table of the same 1,000 keys | 71,454 B | 71,454 B to 71,454 B |
