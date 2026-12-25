import { I18n } from '@sveltekit-i18n/base';
import type { Config } from '@sveltekit-i18n/base';
import { expect, it } from 'vitest';

import { effect } from '../tests/utils/effect.svelte.js';
import { collect, time, timeAsync } from './collect.js';
import { key, loaders, log, n, navigate, parser, table } from './data.js';

const record = collect(import.meta.filename);

const KEYS = 10_000;
const TIMEOUT = 600_000;

const gc = (globalThis as { gc?: () => void }).gc;

if (!gc) throw new Error('The time rows need --expose-gc.');

const loaded = async (keys = KEYS) => {
  const data = table(keys, 'namespaces');
  const i18n = new I18n({ parser, log, fallbackLocale: 'cs', loaders: loaders(data, ['en', 'cs']), translations: { cs: { only: { key: 'v' } } } });

  await i18n.loadTranslations('en', '/');
  await i18n.loadTranslations('cs', '/', { activate: false });

  return i18n;
};

it('t and l', async () => {
  const i18n = await loaded();
  const hit = key(KEYS / 2, KEYS, 'namespaces');

  expect([i18n.t(hit), i18n.t('only.key'), i18n.l('cs', hit)]).toEqual([`v${KEYS / 2}`, 'v', `v${KEYS / 2}`]);

  const micro = (fn: () => void) => 1_000 * time(fn, { inner: 2_000 });

  record(`t, a hit (${n(KEYS)} keys)`, 'time', 'µs', micro(() => i18n.t(hit)));
  record(`t, a missing key (${n(KEYS)} keys)`, 'time', 'µs', micro(() => i18n.t('ns0.missing')));
  record(`t, from fallbackLocale (${n(KEYS)} keys)`, 'time', 'µs', micro(() => i18n.t('only.key')));
  record(`t, with params (${n(KEYS)} keys)`, 'time', 'µs', micro(() => i18n.t(hit, { name: 'x' })));
  record(`l, a hit (${n(KEYS)} keys)`, 'time', 'µs', micro(() => i18n.l('cs', hit)));

  const chained = new I18n({ parser, log, fallbackLocale: { en: ['sk', 'cs'] }, translations: { en: { ns: { key: 'v' } }, sk: { ns: { key: 'v' } }, cs: { only: { key: 'v' } } } });

  await chained.loadTranslations('en', '/');
  record('t, from the second locale of a fallbackLocale map', 'time', 'µs', micro(() => chained.t('only.key')));

  // `Intl` throws on the locale, which the config serves as it is spelled.
  const rejected = new I18n({ parser, log, translations: { qqq_x: { ns: { key: 'v' } } } });

  expect(rejected.l('qqq_x', 'ns.key')).toBe('v');
  record('l, a hit in a locale Intl rejects', 'time', 'µs', micro(() => rejected.l('qqq_x', 'ns.key')));

  // A call reads its own locales' tables, so the others it is held beside cost it nothing.
  const wide = new I18n({ parser, log, fallbackLocale: 'l1', translations: Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`l${index}`, { ns: { key: 'v' } }])) });

  await wide.loadTranslations('l0', '/');
  expect([wide.t('ns.key'), wide.l('l199', 'ns.key')]).toEqual(['v', 'v']);
  record('t, a hit beside 200 locales', 'time', 'µs', micro(() => wide.t('ns.key')));
  record('l, a hit beside 200 locales', 'time', 'µs', micro(() => wide.l('l199', 'ns.key')));

  // An effect follows what it reads, which a read outside one does not.
  effect(() => {
    record('t in an effect, a hit beside 200 locales', 'time', 'µs', micro(() => wide.t('ns.key')));
    record('l in an effect, a hit beside 200 locales', 'time', 'µs', micro(() => wide.l('l199', 'ns.key')));
    record('translations in an effect, read whole beside 200 locales', 'time', 'µs', micro(() => wide.translations));
  })();

  let writes = 0;

  record('translations, read whole beside 200 locales', 'time', 'µs', micro(() => wide.translations));
  record('addTranslations, a key of one locale beside 200 locales', 'time', 'µs', 1_000 * time(() => wide.addTranslations({ l5: { ns: { [`k${writes++ % 50}`]: 'v' } } }), { inner: 200 }));
}, TIMEOUT);

it('enumerating a table', async () => {
  const keys = 200;
  const i18n = new I18n({ parser, log, loaders: loaders(table(keys, 'namespaces')) });

  await i18n.loadTranslations('en', '/');

  const { en } = i18n.translations;

  expect(Object.keys(en)).toHaveLength(keys);
  record(`Object.keys of a loaded table of ${n(keys)} keys`, 'time', 'µs', 1_000 * time(() => Object.keys(en), { inner: 2_000 }));
}, TIMEOUT);

it('a config', () => {
  // Each descriptor expands to a loader per locale, all sharing its routes list.
  const descriptors = Array.from({ length: 2_000 }, (_, n) => ({
    locale: ['en', 'cs', 'de', 'fr', 'es'],
    namespace: `page${n}`,
    routes: [new RegExp(`^/page${n}/(?<id>[^/]+)$`)],
    loader: async () => ({ title: 'v' }),
  }));

  expect(new I18n({ parser, log, loaders: descriptors }).locales).toHaveLength(5);

  record(`new I18n, ${n(2_000)} loader descriptors of 5 locales each`, 'time', 'ms', time(() => new I18n({ parser, log, loaders: descriptors }), { samples: 5 }));
}, TIMEOUT);

it('addTranslations', () => {
  for (const keys of [10_000, 100_000]) {
    const data = { en: table(keys, 'nested') };

    for (const preprocess of ['full', 'preserveArrays', 'none'] as const) {
      let i18n = new I18n({ parser, log, preprocess });

      record(`addTranslations, preprocess '${preprocess}' (${n(keys)} nested keys)`, 'time', 'ms', time(() => i18n.addTranslations(data), {
        samples: keys > 10_000 ? 5 : 15,
        setup: () => { i18n = new I18n({ parser, log, preprocess }); },
      }));
    }
  }
}, TIMEOUT);

it('a seed over a wide namespace a loader delivered', async () => {
  const keys = 2_000;
  const data = Object.fromEntries(Array.from({ length: keys }, (_, i) => [`g.k${i}`, `v${i}`]));
  let i18n = new I18n({ parser, log });

  // One key in each spelling, so both the merge and the dot notation mask a key of the delivery.
  record(`addTranslations, a seed over a flat namespace of ${n(keys)} delivered keys`, 'time', 'ms', await timeAsync(async () => {
    i18n.addTranslations({ en: { common: { 'g.k0': 'flat' } } });
    i18n.addTranslations({ en: { common: { g: { k1: 'nested' } } } });
  }, {
    samples: 5,
    setup: async () => {
      i18n = new I18n({ parser, log, loaders: [{ locale: 'en', namespace: 'common', loader: async () => data }] });
      await i18n.loadTranslations('en', '/');
    },
  }));

  expect([i18n.t('common.g.k0'), i18n.t('common.g.k1'), i18n.t(`common.g.k${keys - 1}`)]).toEqual(['flat', 'nested', `v${keys - 1}`]);
}, TIMEOUT);

it('a delivery into a namespace other loaders fill', async () => {
  for (const count of [1, 10, 50]) {
    const shared = Array.from({ length: count }, (_, n) => ({
      locale: 'en',
      namespace: 'shared',
      loader: async () => Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${n}_${i}`, 'v'])),
    }));
    const i18n = new I18n({ parser, log, loaders: [...loaders(table(KEYS, 'single')), ...shared] });

    await i18n.loadTranslations('en', '/');

    record(`a namespace delivered again, filled by ${count} loader${count === 1 ? '' : 's'} (beside ${n(KEYS)} keys)`, 'time', 'ms', await timeAsync(() => i18n.loadTranslations('en', '/'), {
      setup: () => i18n.invalidate('en', 'shared'),
    }));
  }
}, TIMEOUT);

it('a sibling delivery over strings and lists', async () => {
  const beside = loaders(table(KEYS, 'namespaces'));
  const sibling = (count: number, value: (n: number) => unknown) => [0, 1].map((n) => ({
    locale: 'en',
    namespace: 'lists',
    ...(n ? { routes: ['/b'] } : {}),
    loader: async () => Object.fromEntries(Array.from({ length: count }, (_, i) => [`l${i}`, value(n)])),
  }));
  const lists = (count: number, from: number, to: number) => sibling(count, (n) => Array.from({ length: n ? to : from }, (_, item) => `v${n}_${item}`));
  const nested = (levels: number, value: unknown) => Array.from({ length: levels }).reduce((below) => ({ d: below }), value);
  const deep = (levels: number) => [0, 1].map((n) => ({
    locale: 'en',
    namespace: 'lists',
    ...(n ? { routes: ['/b'] } : {}),
    loader: async () => ({ l0: ['v1_0'], deep: nested(levels, n ? [] : Array.from({ length: 200 }, (_, item) => `v${item}`)) }),
  }));
  const rows: Record<string, [Config.T, string, string]> = {
    [`setRoute, a sibling loader replacing ${n(KEYS)} strings`]: [{ parser, log, loaders: sibling(KEYS, (n) => `v${n}`) }, 'lists.l0', 'v1'],
    [`setRoute, a sibling loader shortening 100 lists of 10 to 5 items (beside ${n(KEYS)} keys)`]: [{ parser, log, loaders: [...beside, ...lists(100, 10, 5)] }, 'lists.l0.4', 'v1_4'],
    [`setRoute, a sibling loader shortening a list of 10 to 5 items (beside ${n(KEYS)} keys)`]: [{ parser, log, loaders: [...beside, ...lists(1, 10, 5)] }, 'lists.l0.4', 'v1_4'],
    [`setRoute, a sibling loader replacing ${n(1_000)} lists of 10 items by as long ones`]: [{ parser, log, loaders: lists(1_000, 10, 10) }, 'lists.l0.4', 'v1_4'],
    ...Object.fromEntries([12, 40].map((levels) => [
      `setRoute, a sibling loader emptying a list of 200 items ${levels} levels deep (beside ${n(KEYS)} keys)`,
      [{ parser, log, loaders: [...beside, ...deep(levels)] }, 'lists.l0.0', 'v1_0'],
    ])),
  };

  for (const [name, [config, hit, value]] of Object.entries(rows)) {
    let i18n = new I18n(config);

    record(name, 'time', 'ms', await timeAsync(() => i18n.setRoute('/b'), {
      setup: async () => {
        i18n = new I18n(config);
        await i18n.loadTranslations('en', '/a');
        gc();
      },
    }));

    expect(i18n.t(hit)).toBe(value);
  }
}, TIMEOUT);

it('nested, listed and deep tables', async () => {
  const LEVELS = 1_000;
  const deep = (leaf: Record<string, string>) => {
    let value: any = leaf;

    for (let i = 0; i < LEVELS; i += 1) value = { k: value };

    return value;
  };
  const tables = {
    [`${n(KEYS)} nested keys`]: { preprocess: 'none', data: table(KEYS, 'nested').n },
    [`${n(KEYS)} keys in lists`]: {
      preprocess: 'preserveArrays',
      data: Array.from({ length: KEYS / 2 }, (_, i) => ({ k: `v${i}`, l: [`a${i}`] })),
    },
    [`a branch ${n(LEVELS)} levels deep`]: { preprocess: 'full', data: deep({ a: 'a', b: 'b' }) },
  } as const;

  for (const [name, { preprocess, data }] of Object.entries(tables)) {
    const config = { parser, log, preprocess, loaders: [{ locale: 'en', namespace: 'n', loader: async () => data }] };
    let i18n = new I18n(config);

    await i18n.loadTranslations('en', '/');

    expect(Object.keys(i18n.snapshot().en)).toEqual(['n']);
    record(`snapshot(), preprocess '${preprocess}' (${name})`, 'time', 'ms', time(() => i18n.snapshot()));

    // A seed over the delivery masks it and merges into the namespace.
    record(`addTranslations, a seed over the delivery, preprocess '${preprocess}' (${name})`, 'time', 'ms', await timeAsync(async () => {
      i18n.addTranslations({ en: { n: data } });
    }, {
      setup: async () => {
        i18n = new I18n(config);
        await i18n.loadTranslations('en', '/');
        gc();
      },
    }));
  }
}, TIMEOUT);

it('loads', async () => {
  const data = table(10_000, 'namespaces');
  const many = loaders(Object.fromEntries(Object.entries(data).slice(0, 100)));
  let i18n = new I18n({ parser, log, loaders: many });

  record('loadTranslations, 100 namespaces', 'time', 'ms', await timeAsync(() => i18n.loadTranslations('en'), {
    setup: () => { i18n = new I18n({ parser, log, loaders: many }); },
  }));

  const routed = Array.from({ length: 200 }, (_, n) => ({
    locale: 'en',
    namespace: `page${n}`,
    routes: [new RegExp(`^/page${n}/(?<id>[^/]+)$`)],
    loader: async () => ({ title: 'v' }),
  }));
  const router = new I18n({ parser, log, loaders: routed });
  let id = 0;

  await router.loadTranslations('en', '/');

  record('setRoute, to new params among 200 routes', 'time', 'ms', await timeAsync(() => router.setRoute(`/page199/${id++}`)));

  const item = [/^\/item\/(?<id>\d+)$/];
  const navigator = new I18n({
    parser,
    log,
    loaders: [
      { locale: 'en', namespace: 'live', routes: item, cache: false, loader: async ({ params }) => ({ id: params.id ?? '' }) },
      { locale: 'en', namespace: 'item', routes: item, loader: async ({ params }) => ({ id: params.id ?? '' }) },
    ],
  });
  let page = 0;

  await navigator.loadTranslations('en', '/item/0');

  record('a navigation to new params, a loader with cache: false beside a cached one', 'time', 'ms', await timeAsync(() => navigate(navigator, `/item/${++page}`)));

  expect(navigator.translations.en).toEqual({ 'live.id': `${page}`, 'item.id': `${page}` });

  const others = Array.from({ length: 50 }, (_, n) => `l${n}`);
  const wide = new I18n({ parser, log, sanitizeLocales: false, loaders: routed.map((loader) => ({ ...loader, locale: others })) });
  let step = 0;

  await wide.loadTranslations('l0', '/');

  record(`setRoute, to new params among 200 routes of 50 locales (${n(10_000)} loaders)`, 'time', 'ms', await timeAsync(() => wide.setRoute(`/page199/${step++}`)));

  // A load that delivers several namespaces orders them, beside the loaders
  // of 99 other locales.
  const hundred = Array.from({ length: 100 }, (_, n) => `l${n}`);
  const spread = routed.slice(0, 100).map(({ routes, ...loader }) => ({ ...loader, locale: hundred }));
  let reloaded = new I18n({ parser, log, sanitizeLocales: false, loaders: spread });

  record(`loadTranslations of a new instance, 100 namespaces of 100 locales (${n(10_000)} loaders)`, 'time', 'ms', await timeAsync(() => reloaded.loadTranslations('l99'), {
    setup: () => { reloaded = new I18n({ parser, log, sanitizeLocales: false, loaders: spread }); },
  }));
  record(`loadTranslations again, 100 namespaces of 100 locales (${n(10_000)} loaders)`, 'time', 'ms', await timeAsync(() => reloaded.loadTranslations('l99'), {
    setup: () => reloaded.invalidate('l99'),
  }));

  const switcher = await loaded();
  let locale = 'en';

  record(`setLocale, between two loaded locales (${n(KEYS)} keys)`, 'time', 'ms', await timeAsync(() => switcher.setLocale(locale = locale === 'en' ? 'cs' : 'en')));
}, TIMEOUT);

it('a load of hundreds of loaders', async () => {
  const count = 500;
  // A namespace per page, each load beside the fetches a request of another
  // route left in flight.
  const gates: Array<() => void> = [];
  const pages = Array.from({ length: count }, (_, index) => ({
    locale: 'en',
    namespace: `page${index}`,
    loader: ({ route }: { route?: string }) => (route === '/held'
      ? new Promise<{ title: string }>((resolve) => { gates.push(() => resolve({ title: 'held' })); })
      : Promise.resolve({ title: 'v' })),
  }));
  const i18n = new I18n({ parser, log, loaders: pages });

  await i18n.loadTranslations('en', '/');

  record(`loadTranslations after invalidate(), ${n(count)} namespaces delivered again`, 'time', 'ms', await timeAsync(() => i18n.loadTranslations('en', '/'), {
    setup: () => i18n.invalidate('en'),
  }));

  let held: Promise<unknown> = Promise.resolve();

  record(`loadTranslations, ${n(count)} namespaces while ${n(count)} fetches of another route are in flight`, 'time', 'ms', await timeAsync(() => i18n.loadTranslations('en', '/'), {
    setup: async () => {
      gates.splice(0).forEach((open) => open());
      await held;
      i18n.invalidate('en');
      held = i18n.loadTranslations('en', '/held', { activate: false });
    },
  }));

  gates.splice(0).forEach((open) => open());
  await held;

  expect(Object.keys(i18n.translations.en)).toHaveLength(count);
}, TIMEOUT);

it('expiry at an activating trigger', async () => {
  // Loaders of another route: the trigger at `/` expires them and fetches
  // none, so the row is the expiry's alone.
  const count = 1_600;
  const others = (rest: Record<string, unknown> = {}) => Array.from({ length: count }, (_, i) => ({
    locale: 'en', namespace: `ns${i}`, routes: ['/other'], loader: async () => ({ title: 'v' }), ...rest,
  }));
  const handedOff = { en: Object.fromEntries(others().map(({ namespace }) => [namespace, { title: 'v' }])) };
  let plain = new I18n({ parser, log, cache: 0, loaders: others() });

  record(`an activating trigger after a plain hydrate() of ${n(count)} namespaces, cache: 0`, 'time', 'ms', await timeAsync(() => plain.loadTranslations('en', '/'), {
    samples: 5,
    setup: () => {
      plain = new I18n({ parser, log, cache: 0, loaders: others() });
      plain.hydrate({ translations: handedOff });
    },
  }));

  let own = new I18n({ parser, log, loaders: others({ cache: 0 }) });

  record(`an activating trigger expiring ${n(count)} loaders of cache: 0 of their own`, 'time', 'ms', await timeAsync(() => own.loadTranslations('en', '/'), {
    samples: 5,
    setup: async () => {
      own = new I18n({ parser, log, loaders: others({ cache: 0 }) });
      await own.loadTranslations('en', '/other');
    },
  }));

  let windowed = new I18n({ parser, log, loaders: others({ cache: 5_000 }) });

  record(`a plain hydrate() of ${n(count)} namespaces, each loader of cache: 5000 of its own`, 'time', 'ms', time(() => windowed.hydrate({ translations: handedOff }), {
    samples: 5,
    setup: () => { windowed = new I18n({ parser, log, loaders: others({ cache: 5_000 }) }); },
  }));

  let uncached = new I18n({ parser, log, cache: false, loaders: others() });

  record(`a plain hydrate() of ${n(count)} namespaces, cache: false`, 'time', 'ms', time(() => uncached.hydrate({ translations: handedOff }), {
    samples: 5,
    setup: () => { uncached = new I18n({ parser, log, cache: false, loaders: others() }); },
  }));

  const dotted = () => others().map((loader) => ({ ...loader, namespace: `app.${loader.namespace}` }));
  const dottedOff = { en: Object.fromEntries(dotted().map(({ namespace }) => [`${namespace}.title`, 'v'])) };
  let shared = new I18n({ parser, log, loaders: dotted() });

  record(`a plain hydrate() of ${n(count)} namespaces sharing a first segment`, 'time', 'ms', time(() => shared.hydrate({ translations: dottedOff }), {
    samples: 5,
    setup: () => { shared = new I18n({ parser, log, loaders: dotted() }); },
  }));

  // A seeded namespace no loader feeds, handed off ahead of the loaders' own.
  const seededOff = { en: { seed: { title: 'v' }, ...handedOff.en } };
  let unfed = new I18n({ parser, log, loaders: others() });

  record(`a plain hydrate() of ${n(count)} namespaces, a seeded one first`, 'time', 'ms', time(() => unfed.hydrate({ translations: seededOff }), {
    samples: 5,
    setup: () => { unfed = new I18n({ parser, log, loaders: others() }); },
  }));

  const fifty = Array.from({ length: 50 }, (_, i) => `l${i}`);
  const perLocale = (rest: Record<string, unknown> = {}) => fifty.flatMap((locale) => others(rest).slice(0, 200).map((loader) => ({ ...loader, locale })));
  const localesOff = Object.fromEntries(fifty.map((locale) => [locale, Object.fromEntries(others().slice(0, 200).map(({ namespace }) => [namespace, { title: 'v' }]))]));

  for (const [label, rest] of [['', {}], [', each loader of cache: 5000 of its own', { cache: 5_000 }]] as const) {
    let wide = new I18n({ parser, log, sanitizeLocales: false, loaders: perLocale(rest) });

    record(`a plain hydrate() of 50 locales of 200 namespaces${label}`, 'time', 'ms', time(() => wide.hydrate({ translations: localesOff }), {
      samples: 5,
      setup: () => { wide = new I18n({ parser, log, sanitizeLocales: false, loaders: perLocale(rest) }); },
    }));
  }
}, TIMEOUT);

it('the SSR hand-off', async () => {
  const server = await loaded();
  const envelope = server.snapshot({ records: true });

  record(`snapshot({ records: true }) (${n(KEYS)} keys)`, 'time', 'ms', time(() => server.snapshot({ records: true })));

  // Seeded namespaces a loader also delivers, so each is a table the merge built.
  const five = (prefix: string) => Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`k${i}`, `${prefix}${i}`]));
  const namespaces = Array.from({ length: 10 }, (_, i) => `ns${i}`);
  const seeds = Object.fromEntries(namespaces.map((namespace) => [namespace, five('s')]));
  const seeded = new I18n({
    parser,
    log,
    fallbackLocale: 'cs',
    translations: { en: seeds, cs: seeds },
    loaders: ['en', 'cs'].flatMap((locale) => namespaces.map((namespace) => ({ locale, namespace, loader: async () => ({ ...five('l'), extra: 'v' }) }))),
  });

  await seeded.loadTranslations('en', '/');

  expect(seeded.snapshot({ records: true }).records).toHaveLength(20);

  record('snapshot({ records: true }), a locale and its fallback of 10 seeded namespaces of 5 keys', 'time', 'µs', 1_000 * time(() => seeded.snapshot({ records: true }), { inner: 200 }));

  const width = 2_000;
  const wide = new I18n({ parser, log, loaders: [{ locale: 'en', namespace: 'nav', loader: async () => ({ home: 'Home' }) }] });

  await wide.loadTranslations('en', '/');
  wide.addTranslations({ en: { common: JSON.parse(JSON.stringify(table(width, 'flat')).replace('{', '{"__proto__": "x", ')) } });

  expect(Object.keys(wide.snapshot().en.common)).toHaveLength(width);

  record(`snapshot(), a level of ${n(width)} keys holding an own __proto__ key`, 'time', 'ms', time(() => wide.snapshot(), { samples: 5 }));

  const config = { parser, log, loaders: loaders(table(KEYS, 'namespaces'), ['en', 'cs']) };
  let client = new I18n(config);

  record(`hydrate() (${n(KEYS)} keys)`, 'time', 'ms', time(() => client.hydrate(envelope), {
    setup: () => { client = new I18n(config); },
  }));
}, TIMEOUT);
