# Benchmark

What `npm run bench` measured on `@sveltekit-i18n/base` 3.5.1, written by the release that published it. A pull request compares its branch with its base in a comment; this file keeps the figures of each release beside its code.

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
| the first page in the browser without a hand-off, its first commit until settled (10,000 keys) | 1.46 ms | 1.44 ms to 1.5 ms |
| t, a hit (10,000 keys) | 0.669 µs | 0.654 µs to 0.758 µs |
| t, a missing key (10,000 keys) | 0.728 µs | 0.715 µs to 0.746 µs |
| t, from fallbackLocale (10,000 keys) | 0.66 µs | 0.657 µs to 0.684 µs |
| t, with params (10,000 keys) | 0.61 µs | 0.602 µs to 0.625 µs |
| l, a hit (10,000 keys) | 0.966 µs | 0.955 µs to 0.983 µs |
| t, from the second locale of a fallbackLocale map | 0.886 µs | 0.867 µs to 0.896 µs |
| l, a hit in a locale Intl rejects | 0.892 µs | 0.877 µs to 0.899 µs |
| Object.keys of a loaded table of 200 keys | 3.75 µs | 3.69 µs to 3.79 µs |
| new I18n, 2,000 loader descriptors of 5 locales each | 13.3 ms | 13.2 ms to 13.4 ms |
| addTranslations, preprocess 'full' (10,000 nested keys) | 2.54 ms | 2.53 ms to 2.56 ms |
| addTranslations, preprocess 'preserveArrays' (10,000 nested keys) | 2.53 ms | 2.49 ms to 2.54 ms |
| addTranslations, preprocess 'none' (10,000 nested keys) | 0.00987 ms | 0.00958 ms to 0.0152 ms |
| addTranslations, preprocess 'full' (100,000 nested keys) | 35.3 ms | 35 ms to 36.7 ms |
| addTranslations, preprocess 'preserveArrays' (100,000 nested keys) | 35.5 ms | 34.6 ms to 36.3 ms |
| addTranslations, preprocess 'none' (100,000 nested keys) | 0.012 ms | 0.0114 ms to 0.0134 ms |
| addTranslations, a seed over a flat namespace of 2,000 delivered keys | 5.63 ms | 5.61 ms to 5.72 ms |
| a namespace delivered again, filled by 1 loader (beside 10,000 keys) | 3.86 ms | 3.83 ms to 3.89 ms |
| a namespace delivered again, filled by 10 loaders (beside 10,000 keys) | 4.28 ms | 4.25 ms to 4.3 ms |
| a namespace delivered again, filled by 50 loaders (beside 10,000 keys) | 12.2 ms | 12.2 ms to 12.3 ms |
| loadTranslations, 100 namespaces | 1.05 ms | 1.03 ms to 1.16 ms |
| setRoute, to new params among 200 routes | 0.083 ms | 0.0795 ms to 0.0897 ms |
| a navigation to new params, a loader with cache: false beside a cached one | 0.0858 ms | 0.0785 ms to 0.0981 ms |
| setRoute, to new params among 200 routes of 50 locales (10,000 loaders) | 0.0752 ms | 0.0715 ms to 0.0771 ms |
| loadTranslations of a new instance, 100 namespaces of 100 locales (10,000 loaders) | 1.14 ms | 1.12 ms to 1.16 ms |
| loadTranslations again, 100 namespaces of 100 locales (10,000 loaders) | 1.61 ms | 1.61 ms to 1.64 ms |
| setLocale, between two loaded locales (10,000 keys) | 0.506 ms | 0.497 ms to 0.509 ms |
| snapshot({ records: true }) (10,000 keys) | 1.84 ms | 1.82 ms to 1.9 ms |
| snapshot({ records: true }), a locale and its fallback of 10 seeded namespaces of 5 keys | 70 µs | 69.8 µs to 70.7 µs |
| snapshot(), a level of 2,000 keys holding an own __proto__ key | 0.846 ms | 0.835 ms to 1.21 ms |
| hydrate() (10,000 keys) | 9.3 ms | 9.1 ms to 9.61 ms |
| the server load, a page render (10,000 keys) | 18.8 ms | 18.4 ms to 19.5 ms |
| the server load, a data request under a defaultLocale map of 20 keys, a browser's header | 14.8 µs | 14.5 µs to 15 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that refuses a locale | 19.6 µs | 19.3 µs to 20.1 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that names no locale served, which the defaults answer | 12.7 µs | 12.4 µs to 12.8 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header that names no locale served and refuses the default | 14.5 µs | 14.2 µs to 14.9 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a header of 100 ranges, of several subtags, that refuses every locale a key lists | 425 µs | 423 µs to 429 µs |
| the server load, a data request under a defaultLocale map of 20 keys, a locale preferredLocale answers beside a header of 100 ranges | 7.62 µs | 7.56 µs to 8 µs |
| the universal load, a page render after its server load (10,000 keys) | 0.285 ms | 0.282 ms to 0.293 ms |
| reroute, a translated pathname (10 entries of 5 locales) | 2.06 µs | 1.78 µs to 2.34 µs |
| delocalize, a translated pathname (10 entries of 5 locales) | 1.1 µs | 1.05 µs to 1.14 µs |
| reroute, a pathname no entry translates (10 entries of 5 locales) | 0.717 µs | 0.62 µs to 0.837 µs |
| reroute, a pathname another pathname of its page serves (10 entries of 5 locales) | 5.81 µs | 5.76 µs to 5.85 µs |
| reroute, a pathname of a pattern the locales share (10 entries of 5 locales) | 1.48 µs | 1.45 µs to 1.51 µs |
| localizePath, a canonical path to a locale (10 entries of 5 locales) | 1.91 µs | 1.9 µs to 1.92 µs |
| localizePath of delocalize, a translated pathname to another locale (10 entries of 5 locales) | 2.94 µs | 2.93 µs to 2.96 µs |
| reroute, a translated pathname (1,000 entries of 5 locales) | 1.63 µs | 1.62 µs to 1.64 µs |
| delocalize, a translated pathname (1,000 entries of 5 locales) | 1.09 µs | 1.07 µs to 1.11 µs |
| reroute, a pathname no entry translates (1,000 entries of 5 locales) | 0.573 µs | 0.561 µs to 0.579 µs |
| reroute, a pathname another pathname of its page serves (1,000 entries of 5 locales) | 6.01 µs | 5.93 µs to 6.05 µs |
| reroute, a pathname of a pattern the locales share (1,000 entries of 5 locales) | 1.58 µs | 1.54 µs to 1.6 µs |
| localizePath, a canonical path to a locale (1,000 entries of 5 locales) | 2.01 µs | 1.99 µs to 2.04 µs |
| localizePath of delocalize, a translated pathname to another locale (1,000 entries of 5 locales) | 3.14 µs | 3.12 µs to 3.17 µs |
| reroute, its first call, which compiles the table (1,000 entries of 5 locales) | 18.8 ms | 18 ms to 19.9 ms |
| reroute, its first call, which compiles a table the locales share half of (1,000 entries of 5 locales) | 20.8 ms | 20.1 ms to 21.8 ms |
| reroute, a pathname of 1,000 segments | 52.1 µs | 52 µs to 52.2 µs |
| reroute, a pathname of 1,000 segments another pathname of its page serves | 222 µs | 222 µs to 223 µs |
| the server load, a page render on a domain (10,000 keys) | 20.7 ms | 20.6 ms to 20.8 ms |
| delocalize, a URL on a domain (5 domains) | 0.324 µs | 0.318 µs to 0.332 µs |
| localizeHref, a link to the domain of another locale (5 domains) | 0.239 µs | 0.228 µs to 0.263 µs |
| reroute, a translated pathname on a host of its locale (10 entries of 5 locales, 2 hosts) | 1.85 µs | 1.82 µs to 1.88 µs |
| reroute, a translated pathname on a host of other locales (10 entries of 5 locales, 2 hosts) | 6 µs | 5.97 µs to 6.1 µs |
| delocalize, a translated pathname on a host of its locale (10 entries of 5 locales, 2 hosts) | 2.06 µs | 1.99 µs to 2.11 µs |
| delocalize, a pathname of a pattern the 3 locales of its host share (10 entries of 5 locales, 2 hosts) | 2.05 µs | 2.03 µs to 2.07 µs |
| reroute, a translated pathname on a host of its locale (1,000 entries of 5 locales, 2 hosts) | 1.88 µs | 1.87 µs to 1.9 µs |
| reroute, a translated pathname on a host of other locales (1,000 entries of 5 locales, 2 hosts) | 6.24 µs | 6.16 µs to 6.31 µs |
| delocalize, a translated pathname on a host of its locale (1,000 entries of 5 locales, 2 hosts) | 2.08 µs | 2.04 µs to 2.1 µs |
| delocalize, a pathname of a pattern the 3 locales of its host share (1,000 entries of 5 locales, 2 hosts) | 2.1 µs | 2.04 µs to 2.16 µs |

## Heap

Bytes of heap retained, read in a process of their own without V8's compilers: they move by a few bytes from process to process, differ from one Node version to another, and a reading near zero, on either side of it, means nothing retained.

| Row | Median | Spread |
| --- | ---: | --- |
| heap retained by 10,000 navigations to new params | -200 B | -200 B to -200 B |
| heap retained per additional instance holding a table of the same 200 keys | 21,504 B | 21,504 B to 21,504 B |
| heap retained per additional instance holding a table of the same 1,000 keys | 71,586 B | 71,586 B to 71,586 B |
