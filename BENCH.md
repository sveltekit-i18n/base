# Benchmark

What `npm run bench` measured on `@sveltekit-i18n/base` 3.4.1, written by the release that published it. A pull request compares its branch with its base in a comment; this file keeps the figures of each release beside its code.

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
| browser bundle of /kit, minified | 48,300 B |
| browser bundle of /kit, minified and gzipped | 16,563 B |
| browser bundle of defineI18n alone, minified | 38,793 B |
| browser bundle of defineI18n alone, minified and gzipped | 13,413 B |

## Times

Milliseconds and microseconds, of one machine at one time: compare them only with figures measured beside them.

| Row | Median | Spread |
| --- | ---: | --- |
| the first page in the browser without a hand-off, its first commit until settled (10,000 keys) | 1.41 ms | 1.39 ms to 1.42 ms |
| t, a hit (10,000 keys) | 0.721 µs | 0.712 µs to 0.729 µs |
| t, a missing key (10,000 keys) | 0.807 µs | 0.795 µs to 0.835 µs |
| t, from fallbackLocale (10,000 keys) | 0.769 µs | 0.768 µs to 0.782 µs |
| t, with params (10,000 keys) | 0.713 µs | 0.694 µs to 0.717 µs |
| l, a hit (10,000 keys) | 1.08 µs | 1.06 µs to 1.1 µs |
| l, a hit in a locale Intl rejects | 1.03 µs | 1.01 µs to 1.04 µs |
| Object.keys of a loaded table of 200 keys | 4.12 µs | 4.08 µs to 4.24 µs |
| new I18n, 2,000 loader descriptors of 5 locales each | 15 ms | 14.9 ms to 15.4 ms |
| addTranslations, preprocess 'full' (10,000 nested keys) | 2.29 ms | 2.28 ms to 2.31 ms |
| addTranslations, preprocess 'preserveArrays' (10,000 nested keys) | 2.3 ms | 2.27 ms to 2.32 ms |
| addTranslations, preprocess 'none' (10,000 nested keys) | 0.0147 ms | 0.0139 ms to 0.0243 ms |
| addTranslations, preprocess 'full' (100,000 nested keys) | 29.9 ms | 29.3 ms to 30.9 ms |
| addTranslations, preprocess 'preserveArrays' (100,000 nested keys) | 30.6 ms | 29.6 ms to 31.6 ms |
| addTranslations, preprocess 'none' (100,000 nested keys) | 0.0169 ms | 0.0161 ms to 0.0184 ms |
| addTranslations, a seed over a flat namespace of 2,000 delivered keys | 5.4 ms | 5.35 ms to 5.58 ms |
| a namespace delivered again, filled by 1 loader (beside 10,000 keys) | 3.26 ms | 3.24 ms to 3.29 ms |
| a namespace delivered again, filled by 10 loaders (beside 10,000 keys) | 3.67 ms | 3.65 ms to 3.7 ms |
| a namespace delivered again, filled by 50 loaders (beside 10,000 keys) | 11.8 ms | 11.7 ms to 11.9 ms |
| loadTranslations, 100 namespaces | 1 ms | 0.992 ms to 1.01 ms |
| setRoute, to new params among 200 routes | 0.134 ms | 0.13 ms to 0.138 ms |
| a navigation to new params, a loader with cache: false beside a cached one | 0.151 ms | 0.136 ms to 0.153 ms |
| setRoute, to new params among 200 routes of 50 locales (10,000 loaders) | 0.121 ms | 0.12 ms to 0.127 ms |
| loadTranslations of a new instance, 100 namespaces of 100 locales (10,000 loaders) | 1.13 ms | 1.11 ms to 1.15 ms |
| loadTranslations again, 100 namespaces of 100 locales (10,000 loaders) | 1.67 ms | 1.66 ms to 1.68 ms |
| setLocale, between two loaded locales (10,000 keys) | 0.552 ms | 0.545 ms to 0.561 ms |
| snapshot({ records: true }) (10,000 keys) | 1.73 ms | 1.69 ms to 1.78 ms |
| snapshot({ records: true }), a locale and its fallback of 10 seeded namespaces of 5 keys | 69.7 µs | 69.4 µs to 70.9 µs |
| snapshot(), a level of 2,000 keys holding an own __proto__ key | 0.653 ms | 0.641 ms to 1.08 ms |
| hydrate() (10,000 keys) | 8.73 ms | 8.66 ms to 9.59 ms |
| the server load, a page render (10,000 keys) | 20.3 ms | 20.1 ms to 20.5 ms |
| the universal load, a page render after its server load (10,000 keys) | 0.276 ms | 0.27 ms to 0.278 ms |
| reroute, a translated pathname (10 entries of 5 locales) | 3.15 µs | 2.92 µs to 3.25 µs |
| delocalize, a translated pathname (10 entries of 5 locales) | 2 µs | 1.18 µs to 2.02 µs |
| reroute, a pathname no entry translates (10 entries of 5 locales) | 0.706 µs | 0.683 µs to 0.727 µs |
| reroute, a pathname another pathname of its page serves (10 entries of 5 locales) | 6.3 µs | 6.22 µs to 6.34 µs |
| reroute, a pathname of a pattern the locales share (10 entries of 5 locales) | 1.56 µs | 1.54 µs to 1.57 µs |
| localizePath, a canonical path to a locale (10 entries of 5 locales) | 2.13 µs | 2.1 µs to 2.16 µs |
| localizePath of delocalize, a translated pathname to another locale (10 entries of 5 locales) | 3.31 µs | 3.28 µs to 3.33 µs |
| reroute, a translated pathname (1,000 entries of 5 locales) | 1.85 µs | 1.84 µs to 1.89 µs |
| delocalize, a translated pathname (1,000 entries of 5 locales) | 1.23 µs | 1.21 µs to 1.25 µs |
| reroute, a pathname no entry translates (1,000 entries of 5 locales) | 0.654 µs | 0.648 µs to 0.662 µs |
| reroute, a pathname another pathname of its page serves (1,000 entries of 5 locales) | 6.8 µs | 6.74 µs to 6.84 µs |
| reroute, a pathname of a pattern the locales share (1,000 entries of 5 locales) | 1.68 µs | 1.67 µs to 1.69 µs |
| localizePath, a canonical path to a locale (1,000 entries of 5 locales) | 2.36 µs | 2.33 µs to 2.38 µs |
| localizePath of delocalize, a translated pathname to another locale (1,000 entries of 5 locales) | 3.7 µs | 3.67 µs to 3.76 µs |
| reroute, its first call, which compiles the table (1,000 entries of 5 locales) | 17.7 ms | 17.5 ms to 17.9 ms |
| reroute, its first call, which compiles a table the locales share half of (1,000 entries of 5 locales) | 19.6 ms | 19.1 ms to 20.5 ms |
| reroute, a pathname of 1,000 segments | 53 µs | 52.9 µs to 53.1 µs |
| reroute, a pathname of 1,000 segments another pathname of its page serves | 221 µs | 220 µs to 222 µs |
| the server load, a page render on a domain (10,000 keys) | 20.8 ms | 20.6 ms to 21 ms |
| delocalize, a URL on a domain (5 domains) | 0.368 µs | 0.361 µs to 0.378 µs |
| localizeHref, a link to the domain of another locale (5 domains) | 0.282 µs | 0.241 µs to 0.287 µs |
| reroute, a translated pathname on a host of its locale (10 entries of 5 locales, 2 hosts) | 1.98 µs | 1.97 µs to 2.05 µs |
| reroute, a translated pathname on a host of other locales (10 entries of 5 locales, 2 hosts) | 6.63 µs | 6.59 µs to 6.71 µs |
| delocalize, a translated pathname on a host of its locale (10 entries of 5 locales, 2 hosts) | 2.15 µs | 2.12 µs to 2.16 µs |
| delocalize, a pathname of a pattern the 3 locales of its host share (10 entries of 5 locales, 2 hosts) | 2.19 µs | 2.17 µs to 2.21 µs |
| reroute, a translated pathname on a host of its locale (1,000 entries of 5 locales, 2 hosts) | 2.17 µs | 2.15 µs to 2.18 µs |
| reroute, a translated pathname on a host of other locales (1,000 entries of 5 locales, 2 hosts) | 7.15 µs | 7.04 µs to 7.19 µs |
| delocalize, a translated pathname on a host of its locale (1,000 entries of 5 locales, 2 hosts) | 2.34 µs | 2.33 µs to 2.35 µs |
| delocalize, a pathname of a pattern the 3 locales of its host share (1,000 entries of 5 locales, 2 hosts) | 2.31 µs | 2.27 µs to 2.35 µs |

## Heap

Bytes of heap retained, read in a process of their own without V8's compilers: they move by a few bytes from process to process, differ from one Node version to another, and a reading near zero, on either side of it, means nothing retained.

| Row | Median | Spread |
| --- | ---: | --- |
| heap retained by 10,000 navigations to new params | -184 B | -184 B to -184 B |
| heap retained per additional instance holding a table of the same 200 keys | 21,340 B | 21,340 B to 21,340 B |
| heap retained per additional instance holding a table of the same 1,000 keys | 71,426 B | 71,426 B to 71,426 B |
