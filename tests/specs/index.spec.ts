import * as devalue from 'devalue';
import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import i18n from '../../src/index.js';
import type { Config, Extension, I18n, Loader, Matcher, Parser, Schema, Snapshot, Translations } from '../../src/index.js';
import { logger, loggerFactory, setLogger } from '../../src/logger.js';
import { capturesParams, configLocales, maskOutputKeys, maskTranslations, matchLoaders, mergeReplacing, mergeTranslations, matchLocale, omitProtoKeys, paramsSignature, read, resolveLoaders, routeParams, routePrefix, sanitizeLocales, serialize, testRoute, textDirection, toDotNotation, translate, withoutBasePath } from '../../src/utils.js';
import * as publicUtils from '../../src/exports/utils.js';
import type { DotNotation } from '../../src/exports/utils.js';
import { CONFIG, getTranslations } from '../data/index.js';
import { effect, effectsRun, flushSync, root } from '../utils/effect.svelte.js';
import { derived } from '../utils/state.svelte.js';
import { collectGarbage, filterTranslationKeys } from '../utils/index.js';

const TRANSLATIONS = getTranslations();

const { initLocale = '', loaders = [], parser, log } = CONFIG;

// Counts the descriptors read off a resolved loader list, wherever the core
// visits them from, for the loader inputs a test registers; any other list is
// the one `resolveLoaders` built.
const visits = vi.hoisted(() => ({ inputs: new WeakSet<object>(), reads: 0 }));

vi.mock('../../src/utils.js', async (importOriginal) => {
  const utils = await importOriginal<typeof import('../../src/utils.js')>();

  return {
    ...utils,
    resolveLoaders: (...args: Parameters<typeof utils.resolveLoaders>) => {
      const list = utils.resolveLoaders(...args);

      return args[0] && visits.inputs.has(args[0])
        ? new Proxy(list, {
          get: (target, key, receiver) => {
            if (typeof key === 'string' && /^\d+$/.test(key)) visits.reads += 1;

            return Reflect.get(target, key, receiver);
          },
        })
        : list;
    },
  };
});

// Unlike the shared no-op `parser`, this one returns the loaded value, so a spec
// can assert on actual translation output.
const valueParser = { parse: (text: any, _params: any, _locale: any, key: string) => (text === undefined ? key : text) };

// The widths of the levels `fn` builds with `Object.fromEntries`, which
// defines each key of a level once, in one pass.
const levelsBuilt = (fn: () => unknown): number[] => {
  const fromEntries = vi.spyOn(Object, 'fromEntries');

  try {
    fn();

    return fromEntries.mock.calls.map(([entries]) => Array.from(entries).length);
  } finally {
    fromEntries.mockRestore();
  }
};

// How many times `fn` filters the key list of a level holding `key`: leaving
// `__proto__` keys out walks every level that way, a scan for one never does.
const levelsWalked = (fn: () => unknown, key: string): number => {
  const filter = vi.spyOn(Array.prototype, 'filter');
  let lists: unknown[];

  try {
    fn();
  } finally {
    lists = [...filter.mock.contexts];
    filter.mockRestore();
  }

  return lists.filter((list) => Array.isArray(list) && list.includes(key)).length;
};

// The public descriptor type is a union over the two namespace spellings, so
// reading one takes the same resolution the core applies at the config boundary.
const resolved = resolveLoaders(loaders);

// The library logs through one module-level singleton, so a test that
// asserts on its output installs a capturing logger and restores the
// previous one afterwards — restoring anything else would silently change
// the level for every later test.
const captureLogs = () => {
  const previous = logger;
  type Entry = { message: string; error?: unknown };
  const captured = { error: [] as Entry[], warn: [] as Entry[] };

  setLogger(loggerFactory({
    level: 'warn',
    logger: {
      error: (message: any, error?: unknown) => { captured.error.push({ message: `${message}`, error }); },
      warn: (message: any, error?: unknown) => { captured.warn.push({ message: `${message}`, error }); },
    } as any,
  }));

  return { captured, restore: () => { setLogger(previous); } };
};

// A loader each call of which waits for the test to settle it.
const held = () => {
  const calls: Array<{ resolve: (data: unknown) => void; reject: (reason: unknown) => void }> = [];
  const loader = vi.fn(() => new Promise<any>((resolve, reject) => { calls.push({ resolve, reject }); }));

  return { loader, calls };
};

describe('i18n instance', () => {
  it('exports all properties and methods', () => {
    const instance = new i18n();

    // Called per property: destructured matchers are not bound in vitest.
    expect(instance).toHaveProperty('locale');
    expect(instance).toHaveProperty('locales');
    expect(instance).toHaveProperty('loading');
    expect(instance).toHaveProperty('initialized');
    expect(instance).toHaveProperty('translations');
    expect(instance).toHaveProperty('rawTranslations');
    expect(instance).toHaveProperty('t');
    expect(instance).toHaveProperty('l');
    expect(instance).toHaveProperty('loadConfig');
    expect(instance).toHaveProperty('loadTranslations');
    expect(instance).toHaveProperty('loadNamespace');
    expect(instance).toHaveProperty('addTranslations');
    expect(instance).toHaveProperty('setLocale');
    expect(instance).toHaveProperty('setRoute');
    expect(instance).toHaveProperty('preload');
    expect(instance).toHaveProperty('invalidate');
    expect(instance).toHaveProperty('snapshot');
    expect(instance).toHaveProperty('hydrate');
    expect(instance).toHaveProperty('destroy');
    // The v2 SSR hand-off primitive is deleted from v3, not deprecated — pin
    // its absence so it cannot quietly return.
    expect(instance).not.toHaveProperty('getTranslationProps');
  });
  it('`setRoute` does not trigger loading when no locale was requested', async () => {
    const instance = new i18n({ loaders, parser, log });

    await instance.setRoute('/');

    expect(instance.locale).toBe(undefined);
    expect(instance.initialized).toBe(false);
    expect(instance.loading).toBe(false);
  });
  it('`setRoute` triggers loading once a locale was requested', async () => {
    const instance = new i18n({ loaders, parser, log });

    await instance.setLocale(initLocale);

    const promise = instance.setRoute('/');

    expect(instance.loading).toBe(true);
    expect(instance.initialized).toBe(false);

    await promise;

    expect(instance.initialized).toBe(true);
  });
  it('`setLocale` does not trigger loading when no route is set', async () => {
    const instance = new i18n({ loaders, parser, log });

    await instance.setLocale(initLocale);

    expect(instance.loading).toBe(false);
    expect(Object.keys(instance.translations).length).toBe(0);
  });
  it('`setLocale` triggers loading when a route is set', async () => {
    const instance = new i18n({ loaders, parser, log });

    await instance.setRoute('');

    const promise = instance.setLocale(initLocale);

    expect(instance.loading).toBe(true);

    await promise;

    expect(Object.keys(instance.translations).length).toBeGreaterThan(0);
  });
  it('`setLocale` does not set an unknown locale', async () => {
    const instance = new i18n({ loaders, parser, log });

    await instance.setRoute('');
    await instance.setLocale('unknown');

    expect(instance.loading).toBe(false);
    expect(instance.locale).toBe(undefined);
  });
  it.each([
    ['calls `setLocale()`', (instance: I18n) => instance.setLocale('xx')],
    ['assigns `locale`', (instance: I18n) => { instance.locale = 'xx'; return Promise.resolve(); }],
    ['calls `loadTranslations()`', (instance: I18n) => instance.loadTranslations('xx', '/about')],
  ])('keeps the request as it was when it %s for a locale nothing serves', async (_, call) => {
    const about = vi.fn(async () => ({ title: 'About' }));
    const instance = new i18n({
      parser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
        { namespace: 'about', locale: 'en', routes: ['/about'], loader: about },
      ],
    });

    await instance.loadTranslations('en', '/');
    await call(instance);

    expect(instance.snapshot({ records: true }).route).toBe('/');

    await instance.setRoute('/about');

    expect(about).toHaveBeenCalledTimes(1);
    expect(instance.locale).toBe('en');
  });
  it('keeps the request as it was when a reconfiguration names an `initLocale` nothing serves', async () => {
    const about = vi.fn(async () => ({ title: 'About' }));
    const config = {
      parser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
        { namespace: 'about', locale: 'en', routes: ['/about'], loader: about },
      ],
    };
    const instance = new i18n(config);

    await instance.loadTranslations('en', '/');
    await instance.loadConfig({ ...config, initLocale: 'xx' });
    await instance.setRoute('/about');

    expect(about).toHaveBeenCalledTimes(1);
    expect(instance.locale).toBe('en');
  });
  it('keeps a locale requested before a config is loaded', async () => {
    const instance = new i18n();

    void instance.setLocale('en');
    await instance.loadConfig({ parser, log, loaders: [{ namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) }] });
    await instance.setRoute('/');

    expect(instance.locale).toBe('en');
  });
  it('assigning `locale` does not load until a route is set', async () => {
    const instance = new i18n({ loaders, parser, log });

    instance.locale = initLocale;

    expect(instance.loading).toBe(false);

    const promise = instance.setRoute('');

    expect(instance.loading).toBe(true);

    await promise;

    expect(instance.initialized).toBe(true);
  });
  it('the active `locale` is case-insensitive to the requested one', async () => {
    const instance = new i18n({ loaders, parser, log });

    await instance.setRoute('');
    await instance.setLocale(initLocale.toUpperCase());

    expect(instance.locale).toBe(initLocale.toLowerCase());
  });
  it('`locale` can be non-standard', async () => {
    const nonStandardLocale = 'ku';
    const instance = new i18n({
      loaders: [{
        namespace: 'common',
        locale: nonStandardLocale.toUpperCase(),
        loader: async () => (await import(`../data/translations/${nonStandardLocale}/common.json`)).default,
      }],
      parser,
      log,
    });

    await instance.setRoute('');
    await instance.setLocale(nonStandardLocale);

    expect(instance.locale).toBe(nonStandardLocale);
    expect(instance.locales).toContainEqual(nonStandardLocale);
    expect(instance.translations[nonStandardLocale]).toEqual(
      expect.objectContaining(filterTranslationKeys(TRANSLATIONS[nonStandardLocale], ['common'])),
    );
  });
  it('`addTranslations` adds raw translations', () => {
    const instance = new i18n();

    const translations = getTranslations('none');

    instance.addTranslations(translations);

    expect(instance.rawTranslations).toStrictEqual(translations);
  });
  it('`addTranslations` adds preprocessed translations', () => {
    const instance = new i18n();

    instance.addTranslations(getTranslations('none'));

    expect(instance.translations).toStrictEqual(TRANSLATIONS);
  });
  it('a plain `hydrate` prevents a duplicit load', () => {
    const instance = new i18n({ loaders, parser, log });

    instance.hydrate({ translations: TRANSLATIONS });
    void instance.loadTranslations(initLocale);

    expect(instance.loading).toBe(false);
  });
  it('a cache-served load still activates the locale', async () => {
    const instance = new i18n({ loaders, parser, log });

    instance.hydrate({ translations: TRANSLATIONS });
    await instance.loadTranslations(initLocale);

    expect(instance.locale).toBe(initLocale);
  });
  it('`preprocess` works when set to `full`', async () => {
    const instance = new i18n({ loaders, parser, log, preprocess: 'full' });

    await instance.loadTranslations(initLocale);

    expect(instance.translations[initLocale]['common.preprocess.0.test.array']).toBe('passed');
  });
  it('`preprocess` works when set to `preserveArrays`', async () => {
    const instance = new i18n({ loaders, parser, log, preprocess: 'preserveArrays' });

    await instance.loadTranslations(initLocale);

    expect(instance.translations[initLocale]['common.preprocess']).toStrictEqual([
      { 'test.array': 'passed' },
      'string',
      null,
      0,
      1,
      -1,
      true,
      false,
    ]);
  });
  it('`preprocess` works when set to `none`', async () => {
    const instance = new i18n({ loaders, parser, log, preprocess: 'none' });

    await instance.loadTranslations(initLocale);

    expect(instance.translations).toStrictEqual(instance.rawTranslations);
    expect(instance.translations[initLocale].common.preprocess[0].test.array).toBe('passed');
  });
  it('`preprocess` set to a custom function stores its output as-is', async () => {
    const instance = new i18n({
      loaders,
      parser,
      log,
      preprocess: (input) => Object.fromEntries(
        Object.entries(input).map(([key, value]) => [`app.${key}`, value]),
      ),
    });

    await instance.loadTranslations(initLocale);

    // A custom function replaces the flattening rather than feeding it: the
    // nesting survives and the namespace is reachable only under the key the
    // function produced.
    expect(instance.translations[initLocale]['app.common'].preprocess[0].test.array).toBe('passed');
    expect(instance.translations[initLocale].common).toBeUndefined();
    expect(instance.rawTranslations[initLocale].common.preprocess[0].test.array).toBe('passed');
  });
  it('initializes properly with `initLocale`', async () => {
    const instance = new i18n();

    await instance.loadConfig(CONFIG);

    expect(instance.initialized).toBe(true);
  });
  it('does not initialize without `initLocale`', async () => {
    const instance = new i18n();

    await instance.loadConfig({ loaders, parser, log });

    expect(instance.initialized).toBe(false);
  });
  it('`loading` is set for the duration of a load and released after', async () => {
    const instance = new i18n({ loaders, parser, log });

    const promise = instance.loadTranslations(initLocale, '/');

    expect(instance.loading).toBe(true);

    await promise;

    expect(instance.loading).toBe(false);
  });
  it('includes `locales` after config load', async () => {
    const instance = new i18n();

    await instance.loadConfig(CONFIG);

    expect(instance.locales).toContain(initLocale);
  });
  it('includes the current `locale` value', async () => {
    const instance = new i18n();

    await instance.loadConfig(CONFIG);

    expect(instance.locale).toBe(initLocale);
  });
  it('includes `translations` for `initLocale` only after config load', async () => {
    const instance = new i18n();

    await instance.loadConfig(CONFIG);

    const keys = resolved.filter(({ routes }) => !routes).map(({ namespace }) => namespace);

    instance.locales.forEach((locale) => {
      expect(instance.translations[locale]).toEqual(
        (locale === initLocale)
          ? expect.objectContaining(filterTranslationKeys(TRANSLATIONS[locale], keys))
          : expect.not.objectContaining(TRANSLATIONS[locale]),
      );
    });
  });
  it('includes both `translations` when using `fallbackLocale`', async () => {
    const instance = new i18n();
    const fallbackLocale = resolved.find(({ locale }) => locale.toLowerCase() !== initLocale.toLowerCase())?.locale;

    await instance.loadConfig({ ...CONFIG, fallbackLocale });

    const keys = resolved.filter(({ routes }) => !routes).map(({ namespace }) => namespace);

    instance.locales.forEach((locale) => {
      expect(instance.translations[locale]).toEqual(
        expect.objectContaining(filterTranslationKeys(TRANSLATIONS[locale], keys)),
      );
    });
  });
  it('`fallbackLocales()` lists the locales a missing key is read in', async () => {
    const instance = new i18n({ loaders, parser });

    expect(instance.fallbackLocales()).toEqual([]);
    expect(instance.fallbackLocales('cs')).toEqual([]);

    await instance.loadConfig({ loaders, parser, fallbackLocale: 'EN', sanitizeLocales: (locale) => locale.toLowerCase() });

    expect(instance.locale).toBeUndefined();
    expect(instance.fallbackLocales()).toEqual([]);
    expect(instance.fallbackLocales('')).toEqual([]);
    expect(instance.fallbackLocales('CS')).toEqual(['en']);
    expect(instance.fallbackLocales('EN')).toEqual([]);

    await instance.loadTranslations('en', '');

    expect(instance.locale).toBe('en');
    expect(instance.fallbackLocales()).toEqual([]);

    await instance.loadConfig({ loaders, parser });

    expect(instance.fallbackLocales('cs')).toEqual([]);
  });
  it('a `fallbackLocale` map lists the fallbacks of each locale, by its key, by range, then by `*`', () => {
    const instance = new i18n({ parser, log, fallbackLocale: { SK: ['cs', 'en'], 'pt-BR': 'pt', de: ['de', 'en', 'en'], '*': 'en' } });

    expect(instance.fallbackLocales('sk')).toEqual(['cs', 'en']);
    expect(instance.fallbackLocales('sk-SK')).toEqual(['cs', 'en']);
    expect(instance.fallbackLocales('pt-BR')).toEqual(['pt']);
    // A key is no fallback of the locales it is finer than.
    expect(instance.fallbackLocales('pt-PT')).toEqual(['en']);
    expect(instance.fallbackLocales('de')).toEqual(['en']);
    expect(instance.fallbackLocales('cs')).toEqual(['en']);
    expect(instance.fallbackLocales('en')).toEqual([]);
    expect(instance.fallbackLocales()).toEqual([]);
    // Past the length of a language range, no key is read by range.
    expect(instance.fallbackLocales(`sk-${'ab-'.repeat(19)}ab`)).toEqual(['cs', 'en']);
    expect(instance.fallbackLocales(`sk-${'ab-'.repeat(20000)}ab`)).toEqual(['en']);

    // A key finer than the locale is not its key, whatever the order of the keys.
    expect(new i18n({ parser, log, fallbackLocale: { 'en-GB': 'en-US', '*': 'cs' } }).fallbackLocales('en')).toEqual(['cs']);
    // An empty list is a list: its locale has no fallback.
    const none = new i18n({ parser, log, fallbackLocale: { sk: [], '*': 'en' } });

    expect(none.fallbackLocales('sk')).toEqual([]);
    expect(none.fallbackLocales('sk-SK')).toEqual([]);
    expect(none.fallbackLocales('cs')).toEqual(['en']);
    expect(new i18n({ parser, log, fallbackLocale: { sk: [] } }).fallbackLocales('sk')).toEqual([]);

    const partial = new i18n({ parser, log, fallbackLocale: { sk: 'cs' } });

    expect(partial.fallbackLocales('sk')).toEqual(['cs']);
    expect(partial.fallbackLocales('cs')).toEqual([]);

    const named = new i18n({ parser, log, sanitizeLocales: (locale) => locale, fallbackLocale: JSON.parse('{ "__proto__": "cs", "sk": "cs" }') as Record<string, string> });

    expect(named.fallbackLocales('__proto__')).toEqual(['cs']);
    expect(named.fallbackLocales('constructor')).toEqual([]);
    expect(named.fallbackLocales('valueOf')).toEqual([]);
  });
  it('a `fallbackLocale` map loads the fallbacks of the active locale alone, and `t` reads them in order', async () => {
    const calls: string[] = [];
    const tables: Record<string, Record<string, string>> = {
      sk: { a: 'sk a' },
      cs: { a: 'cs a', b: 'cs b' },
      en: { a: 'en a', b: 'en b', c: 'en c' },
      de: { a: 'de a', d: 'de d' },
    };
    const loaders = Object.keys(tables).map((locale) => ({ namespace: 'common', locale, loader: async () => { calls.push(locale); return tables[locale]; } }));
    const instance = new i18n({ loaders, parser: valueParser, log, fallbackLocale: { sk: ['cs', 'en'], '*': 'en' } });

    await instance.loadTranslations('sk', '');

    expect(calls.sort()).toEqual(['cs', 'en', 'sk']);
    expect(['a', 'b', 'c', 'd'].map((key) => instance.t(`common.${key}`))).toEqual(['sk a', 'cs b', 'en c', 'common.d']);
    expect(instance.l('cs', 'common.c')).toBe('en c');
    expect(instance.l('en', 'common.d')).toBe('common.d');
    expect(Object.keys(instance.snapshot()).sort()).toEqual(['cs', 'en', 'sk']);

    await instance.setLocale('de');

    expect(calls.sort()).toEqual(['cs', 'de', 'en', 'sk']);
    expect(instance.fallbackLocales()).toEqual(['en']);
    expect(['a', 'b', 'd'].map((key) => instance.t(`common.${key}`))).toEqual(['de a', 'en b', 'de d']);
    expect(Object.keys(instance.snapshot()).sort()).toEqual(['de', 'en']);
  });
  it('a `fallbackLocale` map follows a reconfiguration, an empty list, and the hand-off', async () => {
    const calls: string[] = [];
    const tables: Record<string, Record<string, string>> = { sk: { a: 'sk a' }, cs: { a: 'cs a', b: 'cs b' }, en: { a: 'en a', b: 'en b', c: 'en c' } };
    const loaders = Object.keys(tables).map((locale) => ({ id: locale, namespace: 'common', locale, loader: async () => { calls.push(locale); return tables[locale]; } }));
    const config = { loaders, parser: valueParser, log };
    const instance = new i18n({ ...config, fallbackLocale: { sk: [], '*': 'en' } });

    // No active locale: what the map lists for every locale.
    expect(Object.keys(instance.snapshot({ records: true }).translations)).toEqual([]);

    await instance.loadTranslations('sk', '');

    expect(calls).toEqual(['sk']);
    expect(instance.t('common.b')).toBe('common.b');

    await instance.loadConfig({ ...config, fallbackLocale: { sk: ['cs', 'en'] } });
    await instance.loadTranslations('sk', '');

    expect(instance.fallbackLocales()).toEqual(['cs', 'en']);
    expect(['b', 'c'].map((key) => instance.t(`common.${key}`))).toEqual(['cs b', 'en c']);

    const calledBefore = calls.length;
    const client = new i18n({ ...config, fallbackLocale: { sk: ['cs', 'en'] } });

    client.hydrate(instance.snapshot({ records: true }));
    await client.loadTranslations('sk', '');

    expect(calls.length).toBe(calledBefore);
    expect(['a', 'b', 'c'].map((key) => client.t(`common.${key}`))).toEqual(['sk a', 'cs b', 'en c']);
  });
  it('a `fallbackLocale` map rejects with the control flow of the fallbacks in `loaders` order', async () => {
    const toEn: unknown = { status: 307, location: '/en' };
    const toCs: unknown = { status: 307, location: '/cs' };
    const loaders = [
      { namespace: 'common', locale: 'en', loader: async () => { throw toEn; } },
      { namespace: 'common', locale: 'cs', loader: async () => { throw toCs; } },
      { namespace: 'common', locale: 'sk', loader: async () => ({}) },
    ];
    const instance = new i18n({ loaders, parser, log, fallbackLocale: { sk: ['cs', 'en'] } });

    await expect(instance.loadTranslations('sk', '')).rejects.toBe(toEn);
  });
  it('a `fallbackLocale` map gives an unknown locale what it lists under `*`, in a config without `defaultLocale`', async () => {
    const loaders = ['en', 'cs'].map((locale) => ({ namespace: 'common', locale, loader: async () => ({}) }));
    const instance = new i18n({ loaders, parser, log, fallbackLocale: { sk: 'cs', '*': ['pl', 'en'] } });

    await instance.loadTranslations('de', '');

    expect(instance.locale).toBe('en');

    const partial = new i18n({ loaders, parser, log, fallbackLocale: { sk: 'cs' } });

    await partial.loadTranslations('sk', '');

    expect(partial.locale).toBeUndefined();

    const stated = new i18n({ loaders, parser, log, defaultLocale: 'cs', fallbackLocale: { '*': 'en' } });

    await stated.loadTranslations('de', '');

    expect(stated.locale).toBe('cs');
  });
  it('a `fallbackLocale` map refetches the locales it lists for the active one once their `cache` window elapsed', async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      const loaders = ['sk', 'cs', 'en', 'de'].map((locale) => ({ namespace: 'common', locale, loader: async () => { calls.push(locale); return { greeting: locale }; } }));
      const instance = new i18n({ loaders, parser, log, cache: 1000, fallbackLocale: { sk: ['cs', 'en'], '*': 'de' } });

      await instance.loadTranslations('sk', '');

      expect([...calls].sort()).toEqual(['cs', 'en', 'sk']);

      vi.advanceTimersByTime(999);
      await instance.loadTranslations('sk', '');

      expect(calls).toHaveLength(3);

      vi.advanceTimersByTime(1);
      await instance.loadTranslations('sk', '');

      expect([...calls].sort()).toEqual(['cs', 'cs', 'en', 'en', 'sk', 'sk']);
    } finally {
      vi.useRealTimers();
    }
  });
  it('a `fallbackLocale` map: a preload evaluates the `cache` window of its locale\'s list, and the call handed its token fetches none of it again', async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      const tables: Record<string, Record<string, string>> = { de: { a: 'de a' }, sk: { a: 'sk a' }, cs: { a: 'cs a', b: 'cs b' }, en: { a: 'en a', b: 'en b', c: 'en c' } };
      const loaders = Object.keys(tables).map((locale) => ({ namespace: 'common', locale, loader: async () => { calls.push(locale); return tables[locale]; } }));
      const instance = new i18n({ loaders, parser: valueParser, log, cache: 1000, fallbackLocale: { sk: ['cs', 'en'] } });

      await instance.loadTranslations('sk', '');
      await instance.loadTranslations('de', '');

      expect([...calls].sort()).toEqual(['cs', 'de', 'en', 'sk']);

      vi.advanceTimersByTime(1000);

      const preloaded = await instance.preload('sk', '');

      expect([...calls].slice(4).sort()).toEqual(['cs', 'en', 'sk']);
      expect(instance.locale).toBe('de');

      vi.advanceTimersByTime(1000);

      const call = instance.loadTranslations('sk', '', { preloaded });

      expect(instance.locale).toBe('sk');
      expect(['a', 'b', 'c'].map((key) => instance.t(`common.${key}`))).toEqual(['sk a', 'cs b', 'en c']);

      await call;

      expect(calls).toHaveLength(7);
    } finally {
      vi.useRealTimers();
    }
  });
  it('a `fallbackLocale` map reads its keys and the locales it lists through a custom `sanitizeLocales`, and `*` as it is', async () => {
    const seen: string[] = [];
    const sanitizeLocales = (locale: string) => { seen.push(locale); return locale.replace(/^x-/i, '').toLowerCase(); };
    const tables: Record<string, Record<string, string>> = { sk: { a: 'sk a' }, cs: { a: 'cs a', b: 'cs b' }, en: { a: 'en a', b: 'en b', c: 'en c' } };
    const loaders = Object.keys(tables).map((locale) => ({ namespace: 'common', locale, loader: async () => tables[locale] }));
    const instance = new i18n({ loaders, parser: valueParser, log, sanitizeLocales, fallbackLocale: { 'x-SK': ['x-CS', 'EN'], '*': 'x-EN' } });

    expect(seen).toEqual(expect.arrayContaining(['x-SK', 'x-CS', 'EN', 'x-EN']));
    expect(seen).not.toContain('*');

    await instance.loadTranslations('Sk', '');

    expect(instance.locale).toBe('sk');
    expect(instance.fallbackLocales()).toEqual(['cs', 'en']);
    expect(instance.fallbackLocales('DE')).toEqual(['en']);
    expect(['a', 'b', 'c'].map((key) => instance.t(`common.${key}`))).toEqual(['sk a', 'cs b', 'en c']);
  });
  it('names the fallbacks of a `fallbackLocale` map in the debug lines of a missing key, and no fallback where there is none', async () => {
    const lines: string[] = [];
    const debug = { level: 'debug' as const, logger: { debug: (message: string) => { lines.push(message); } } as any };
    const tables: Record<string, Record<string, string>> = { sk: { a: 'sk a' }, cs: { a: 'cs a', b: 'cs b' }, en: { a: 'en a', b: 'en b', c: 'en c' } };
    const loaders = Object.keys(tables).map((locale) => ({ namespace: 'common', locale, loader: async () => tables[locale] }));
    const missed = (fn: () => unknown) => {
      lines.length = 0;
      fn();

      return [...lines];
    };
    const instance = new i18n({ loaders, parser: valueParser, log: debug, fallbackLocale: { sk: ['cs', 'en'], cs: [] } });

    await instance.loadTranslations('sk', '');

    expect(missed(() => instance.t('common.a'))).toEqual([]);
    expect(missed(() => instance.t('common.c'))).toEqual([
      '[i18n]: No translation provided for \'common.c\' key in locale \'sk\'. Trying \'cs\', \'en\'.',
    ]);
    expect(missed(() => instance.t('common.d'))).toEqual([
      '[i18n]: No translation provided for \'common.d\' key in locale \'sk\'. Trying \'cs\', \'en\'.',
      '[i18n]: No translation provided for \'common.d\' key in the fallback of \'sk\': \'cs\', \'en\'.',
    ]);
    expect(missed(() => instance.l('cs', 'common.c'))).toEqual([
      '[i18n]: No translation provided for \'common.c\' key in locale \'cs\'.',
    ]);

    // A string keeps its wording, but for its own locale, which has no fallback.
    const string = new i18n({ loaders, parser: valueParser, log: debug, fallbackLocale: 'en' });

    await string.loadTranslations('sk', '');

    expect(missed(() => string.t('common.d'))).toEqual([
      '[i18n]: No translation provided for \'common.d\' key in locale \'sk\'. Trying its fallback.',
      '[i18n]: No translation provided for \'common.d\' key in the fallback of \'sk\'.',
    ]);
    expect(missed(() => string.l('en', 'common.d'))).toEqual([
      '[i18n]: No translation provided for \'common.d\' key in locale \'en\'.',
    ]);

    const none = new i18n({ loaders, parser: valueParser, log: debug });

    await none.loadTranslations('sk', '');

    expect(missed(() => none.t('common.d'))).toEqual([
      '[i18n]: No translation provided for \'common.d\' key in locale \'sk\'.',
    ]);
  });
  it('logs only the warning of an empty key under a `fallbackLocale` map', async () => {
    const lines: string[] = [];
    const push = (message: string) => { lines.push(message); };
    const log = { level: 'debug' as const, logger: { debug: push, warn: push } as any };
    const instance = new i18n({ loaders: [{ namespace: 'common', locale: 'sk', loader: async () => ({ a: 'sk a' }) }], parser: valueParser, log, fallbackLocale: { sk: ['cs', 'en'] } });

    await instance.loadTranslations('sk', '');
    lines.length = 0;

    expect(instance.t('')).toBe('');
    expect(lines).toEqual(['[i18n]: No translation key provided (\'sk\' locale). Skipping translation...']);
  });
  it('names the fallbacks of a `fallbackLocale` map in the debug lines of a miss under `fallbackValue` and without a parser', async () => {
    const lines: string[] = [];
    const push = (message: string) => { lines.push(message); };
    const log = { level: 'debug' as const, logger: { debug: push, warn: push } as any };
    const loaders = [
      { namespace: 'common', locale: 'sk', loader: async () => ({ a: 'sk a' }) },
      { namespace: 'common', locale: 'en', loader: async () => ({ b: 'en b' }) },
    ];
    const valued = new i18n({ loaders, parser: valueParser, log, fallbackLocale: { sk: ['cs', 'en'] }, fallbackValue: 'none' });

    await valued.loadTranslations('sk', '');
    lines.length = 0;

    expect(valued.t('common.c')).toBe('none');
    expect(lines).toEqual([
      '[i18n]: No translation provided for \'common.c\' key in locale \'sk\'. Trying \'cs\', \'en\'.',
      '[i18n]: No translation provided for \'common.c\' key in the fallback of \'sk\': \'cs\', \'en\'.',
    ]);

    const raw = new i18n({ loaders, parser: undefined as any, log, fallbackLocale: { sk: ['cs', 'en'] } });

    await raw.loadTranslations('sk', '');
    lines.length = 0;

    expect(raw.t('common.b')).toBe('en b');
    expect(lines).toEqual([
      '[i18n]: No translation provided for \'common.b\' key in locale \'sk\'. Trying \'cs\', \'en\'.',
      '[i18n]: No parser configured. Returning raw value for \'common.b\' key.',
    ]);
  });
  it('`fallbackLocale` is used instead of an unknown locale', async () => {
    const fallbackLocale = resolved.find(({ locale }) => locale.toLowerCase() !== initLocale.toLowerCase())?.locale;

    const instance = new i18n({ loaders, parser, fallbackLocale });

    await instance.loadTranslations('de', '');

    expect(instance.locale).toBe(fallbackLocale);
  });
  it('`defaultLocale` is used instead of an unknown locale, and loads nothing by itself', async () => {
    const defaultLocale = resolved.find(({ locale }) => locale.toLowerCase() !== initLocale.toLowerCase())?.locale;

    const instance = new i18n({ loaders, parser, defaultLocale });

    expect(instance.locale).toBeUndefined();
    expect(instance.loading).toBe(false);

    await instance.loadTranslations('de', '');

    expect(instance.locale).toBe(defaultLocale);
  });
  it('a config that states `defaultLocale` selects by it alone', async () => {
    const calls: string[] = [];
    const loader = (locale: string) => ({ namespace: 'common', locale, loader: async () => { calls.push(locale); return {}; } });

    const instance = new i18n({ loaders: [loader('en'), loader('cs')], parser, log, defaultLocale: 'cs', fallbackLocale: 'en' });

    await instance.loadTranslations('de', '');

    expect(instance.locale).toBe('cs');
    expect(instance.fallbackLocales()).toEqual(['en']);
    expect(calls.sort()).toEqual(['cs', 'en']);
  });
  it('a config loaded without `defaultLocale` selects by `fallbackLocale` again', async () => {
    const loaders = [{ namespace: 'common', locale: ['en', 'cs'], loader: async () => ({}) }];
    const instance = new i18n({ loaders, parser, log, defaultLocale: 'cs', fallbackLocale: 'en' });

    await instance.loadConfig({ loaders, parser, log, fallbackLocale: 'en' });
    await instance.loadTranslations('de', '');

    expect(instance.locale).toBe('en');
  });
  it('a `defaultLocale` nothing serves leaves an unknown locale ignored, whatever `fallbackLocale` says', async () => {
    const instance = new i18n({ loaders: [{ namespace: 'common', locale: 'en', loader: async () => ({}) }], parser, log, defaultLocale: 'fr', fallbackLocale: 'en' });

    await instance.loadTranslations('de', '');

    expect(instance.locale).toBeUndefined();
  });
  it('a `defaultLocale` that sanitizes to nothing leaves the selection to `fallbackLocale`', async () => {
    const instance = new i18n({ loaders: [{ namespace: 'common', locale: 'en', loader: async () => ({}) }], parser, log, defaultLocale: undefined, fallbackLocale: 'en' });

    await instance.loadTranslations('de', '');

    expect(instance.locale).toBe('en');
  });
  it('a `defaultLocale` map selects by the requested locale, then by `*`', async () => {
    const loaders = ['en', 'cs', 'pt-BR'].map((locale) => ({ namespace: 'common', locale, loader: async () => ({}) }));
    const instance = new i18n({ loaders, parser, log, defaultLocale: { SK: 'cs', pt: ['pt-PT', 'pt-br'], '*': 'en' } });

    await instance.loadTranslations('sk', '');
    expect(instance.locale).toBe('cs');

    await instance.loadTranslations('pt', '');
    expect(instance.locale).toBe('pt-BR');

    await instance.loadTranslations('de', '');
    expect(instance.locale).toBe('en');

    await instance.loadTranslations('constructor', '');
    expect(instance.locale).toBe('en');
  });

  it('a `defaultLocale` map matches a key by range once none spells the requested locale', async () => {
    const loaders = ['en', 'cs', 'de'].map((locale) => ({ namespace: 'common', locale, loader: async () => ({}) }));
    const instance = new i18n({ loaders, parser, log, defaultLocale: { sk: 'cs', 'sk-UA': 'de', '*': 'en' } });

    await instance.loadTranslations('sk-SK', '');
    expect(instance.locale).toBe('cs');

    await instance.loadTranslations('sk-UA', '');
    expect(instance.locale).toBe('de');

    await instance.loadTranslations('pl-PL', '');
    expect(instance.locale).toBe('en');
  });
  it('a `defaultLocale` map reads no key by range for a locale past the length of a language range', async () => {
    const loaders = ['en', 'cs'].map((locale) => ({ namespace: 'common', locale, loader: async () => ({}) }));
    const instance = new i18n({ loaders, parser, log, defaultLocale: { sk: 'cs', '*': 'en' } });

    await instance.loadTranslations(`sk-${'ab-'.repeat(19)}ab`, '');
    expect(instance.locale).toBe('cs');

    await instance.loadTranslations(`sk-${'ab-'.repeat(20000)}ab`, '');
    expect(instance.locale).toBe('en');
  });

  it('a `defaultLocale` map without `*` leaves a locale it does not name ignored', async () => {
    const loaders = ['en', 'cs'].map((locale) => ({ namespace: 'common', locale, loader: async () => ({}) }));
    const instance = new i18n({ loaders, parser, log, defaultLocale: { sk: 'cs', de: 'fr' }, fallbackLocale: 'en' });

    await instance.loadTranslations('de', '');
    expect(instance.locale).toBeUndefined();

    await instance.loadTranslations('fr', '');
    expect(instance.locale).toBeUndefined();

    await instance.loadTranslations('sk', '');
    expect(instance.locale).toBe('cs');
  });

  it('a `defaultLocale` map that names no locale leaves the selection to `fallbackLocale`', async () => {
    const instance = new i18n({ loaders: [{ namespace: 'common', locale: 'en', loader: async () => ({}) }], parser, log, defaultLocale: { sk: [] }, fallbackLocale: 'en' });

    await instance.loadTranslations('de', '');
    expect(instance.locale).toBe('en');
  });

  it('`initLocale` keeps its load beside `defaultLocale`', async () => {
    const instance = new i18n({ loaders: [{ namespace: 'common', locale: ['en', 'cs'], loader: async () => ({}) }], parser, log, initLocale: 'cs', defaultLocale: 'en' });

    await vi.waitFor(() => expect(instance.locale).toBe('cs'));

    await instance.loadTranslations('de', '');

    expect(instance.locale).toBe('en');
  });
  it('includes `translations` only for loaders without routes', async () => {
    const instance = new i18n();

    await instance.loadConfig(CONFIG);

    const keys = resolved.filter(({ routes }) => !!routes).map(({ namespace }) => namespace);

    expect(instance.translations[initLocale]).toEqual(
      expect.not.objectContaining(filterTranslationKeys(TRANSLATIONS[initLocale], keys)),
    );
  });
  it('`loadTranslations` works without a route', async () => {
    const instance = new i18n();

    await instance.loadConfig({ loaders, parser, log });
    expect(instance.initialized).toBe(false);

    await instance.loadTranslations(initLocale);
    expect(instance.initialized).toBe(true);
  });
  it('`loadTranslations` works for given routes only', async () => {
    const instance = new i18n({ loaders, parser, log });
    const url = '/path#hash?a=b&c=d';
    const keys = resolved.filter(({ routes }) => routes?.includes(url)).map(({ namespace }) => namespace);

    await instance.loadTranslations(initLocale, '/');
    expect(instance.translations[initLocale]).toEqual(
      expect.not.objectContaining(filterTranslationKeys(TRANSLATIONS[initLocale], keys)),
    );

    await instance.loadTranslations(initLocale, url);
    expect(instance.translations[initLocale]).toEqual(
      expect.objectContaining(TRANSLATIONS[initLocale]),
    );
  });
  it('loads a namespace the same whether it is named `namespace` or the deprecated `key`', async () => {
    const loader = async () => ({ greeting: 'Hi' });

    const current = new i18n({ parser, log, loaders: [{ namespace: 'common', locale: 'en', loader }] });
    const legacy = new i18n({ parser, log, loaders: [{ key: 'common', locale: 'en', loader }] });

    await Promise.all([
      current.loadTranslations('en', '/'),
      legacy.loadTranslations('en', '/'),
    ]);

    expect(legacy.translations).toEqual(current.translations);
    expect(legacy.rawTranslations).toEqual(current.rawTranslations);
    expect(legacy.t('common.greeting')).toBe(current.t('common.greeting'));
  });
  it('keeps a deprecated-name loader from refetching, exactly as the current name does', async () => {
    let calls = 0;
    const loader = async () => { calls += 1; return { greeting: 'Hi' }; };

    const instance = new i18n({ parser, log, loaders: [{ key: 'common', locale: 'en', loader }] });

    await instance.loadTranslations('en', '/');
    await instance.loadTranslations('en', '/');

    expect(calls).toBe(1);
  });
  it('a failed load rejects the returned promise', async () => {
    const instance = new i18n({
      parser,
      log,
      preprocess: () => { throw new Error('preprocess boom'); },
      loaders: [{ namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hi' }) }],
    });

    await expect(instance.loadTranslations('en', '/')).rejects.toThrow('preprocess boom');

    // The failed load must not stay pending forever.
    expect(instance.loading).toBe(false);
  });
  it('records no loader whose data a custom `preprocess` failed on, so the next trigger fetches it again', async () => {
    let fail = true;
    const loader = vi.fn(async () => ({ greeting: 'Hi' }));
    const instance = new i18n({
      parser,
      log,
      preprocess: (input) => { if (fail) throw new Error('preprocess boom'); return input; },
      loaders: [{ namespace: 'common', locale: 'en', loader }],
    });

    await expect(instance.loadTranslations('en', '/')).rejects.toThrow('preprocess boom');
    expect(instance.rawTranslations).toEqual({});

    fail = false;
    await instance.loadTranslations('en', '/');

    expect(loader).toHaveBeenCalledTimes(2);
    expect(instance.translations.en).toEqual({ common: { greeting: 'Hi' } });
  });
  it('starts no `cache` window with data a custom `preprocess` failed on', async () => {
    vi.useFakeTimers();
    try {
      let fail = true;
      const loader = vi.fn(async () => ({ greeting: 'Hi' }));
      const instance = new i18n({
        parser,
        log,
        cache: 1000,
        preprocess: (input) => { if (fail) throw new Error('preprocess boom'); return input; },
        loaders: [{ namespace: 'common', locale: 'en', loader }],
      });

      await expect(instance.loadTranslations('en', '/')).rejects.toThrow('preprocess boom');

      fail = false;
      vi.advanceTimersByTime(900);
      await instance.loadTranslations('en', '/');
      vi.advanceTimersByTime(600);
      await instance.loadTranslations('en', '/');

      expect(loader).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
  it('reports a config that fails to apply, and rejects `loadConfig()` with it', async () => {
    const { captured, restore } = captureLogs();
    const thrown = new Error('preprocess boom');
    const config = { parser, preprocess: () => { throw thrown; }, translations: { en: { greeting: 'Hello' } } };

    try {
      const instance = new i18n(config);

      expect(captured.error.filter(({ error }) => error === thrown)).toHaveLength(1);

      await expect(instance.loadConfig(config)).rejects.toBe(thrown);
    } finally {
      restore();
    }

    expect(captured.error.filter(({ error }) => error === thrown)).toHaveLength(2);
  });
  it('`fallbackValue` works with a `string` value', async () => {
    const fallbackValue = 'CUSTOM_FALLBACK_VALUE';

    const instance = new i18n({ ...CONFIG, fallbackValue });

    await instance.loadTranslations(initLocale);

    expect(instance.t('unknown.key')).toBe(fallbackValue);
  });
  it('`fallbackValue` works with an `undefined` value', async () => {
    const fallbackValue = undefined;

    const instance = new i18n({ ...CONFIG, fallbackValue });

    await instance.loadTranslations(initLocale);

    expect(instance.t('unknown.key')).toBe(fallbackValue);
  });
  it('returns the translation key when `fallbackValue` is not present', async () => {
    const instance = new i18n(CONFIG);

    await instance.loadTranslations(initLocale);

    const key = 'unknown.key';

    expect(instance.t(key)).toBe(key);
  });
  it('answers a missing translation itself rather than asking the parser', async () => {
    const parse = vi.fn(() => 'PARSED');

    const instance = new i18n({ ...CONFIG, parser: { parse } });

    await instance.loadTranslations(initLocale);

    const key = 'unknown.key';

    expect(instance.t(key)).toBe(key);
    expect(parse).not.toHaveBeenCalled();
  });
  it('treats `Object.prototype` keys as missing translations', async () => {
    const fallbackValue = 'CUSTOM_FALLBACK_VALUE';

    const instance = new i18n({ ...CONFIG, fallbackValue });

    await instance.loadTranslations(initLocale);

    // These keys exist on `Object.prototype`; they must not leak as translations.
    ['toString', 'constructor', 'valueOf', 'hasOwnProperty', '__proto__'].forEach((key) => {
      expect(instance.t(key)).toBe(fallbackValue);
    });
  });
  it('handles a locale named like an `Object.prototype` member', async () => {
    // A loader locale colliding with a prototype member must not throw when the
    // `loadedKeys` cache is indexed by it, must keep its data, and must still
    // be deduped by that cache.
    let calls = 0;
    const instance = new i18n({
      ...CONFIG,
      initLocale: undefined,
      loaders: [
        {
          namespace: 'common',
          locale: '__proto__',
          loader: async () => { calls += 1; return { greeting: 'Hi' }; },
        },
      ],
    });

    await expect(instance.loadTranslations('__proto__')).resolves.not.toThrow();

    expect(read(instance.translations, '__proto__')).toEqual(
      expect.objectContaining({ 'common.greeting': 'Hi' }),
    );

    // The dedupe cache must hold an OWN entry for the locale — on a plain
    // object the write would go through the `__proto__` setter instead, and
    // the loader would refire on every route change.
    await instance.loadTranslations('__proto__', '/second');
    expect(calls).toBe(1);
  });
  it('keeps a literal `__proto__` translation key as an own property', () => {
    const instance = new i18n({ parser, log });

    // JSON.parse creates real own '__proto__' keys (object literals would not).
    instance.addTranslations({ en: JSON.parse('{"__proto__": "boom", "plain": "ok"}') });

    const table = instance.translations.en;

    expect(read(table, '__proto__')).toBe('boom');
    expect(table.plain).toBe('ok');
    expect(({} as any).boom).toBe(undefined); // Object.prototype untouched
  });
  it('`addTranslations` fails soft on a `null` payload', () => {
    const instance = new i18n({ parser, log });

    // A module that resolved to `null` is consumer input, not a bug in the
    // instance: every other step tolerates it, so the whole call must too.
    expect(() => instance.addTranslations({ en: null as any, de: { greeting: 'Hallo' } })).not.toThrow();

    expect(read(instance.translations, 'de')).toEqual(
      expect.objectContaining({ greeting: 'Hallo' }),
    );
  });
  it('merges two loaders sharing a prototype-named locale into one table', async () => {
    const instance = new i18n({
      ...CONFIG,
      initLocale: undefined,
      loaders: [
        { namespace: 'a', locale: '__proto__', loader: async () => ({ one: '1' }) },
        { namespace: 'b', locale: '__proto__', loader: async () => ({ two: '2' }) },
      ],
    });

    await instance.loadTranslations('__proto__');

    expect(read(instance.translations, '__proto__')).toEqual(
      expect.objectContaining({ 'a.one': '1', 'b.two': '2' }),
    );
  });
  it('logger works as expected', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    try {
      const instance = new i18n({
        ...CONFIG,
        initLocale: 'unknown',
        log: { level: 'debug', logger: console, prefix: '[PREFIX] ' },
      });

      await vi.waitFor(() => {
        expect(warn).toHaveBeenCalledWith("[PREFIX] 'unknown' locale is non-standard.");
      });

      expect(debug).toHaveBeenCalledWith('[PREFIX] Setting config.');
      expect(instance.loading).toBe(false);
    } finally {
      debug.mockRestore();
      warn.mockRestore();
    }
  });
  it('keeps successful translations when one loader throws', async () => {
    const errorSpy = vi.fn();
    const instance = new i18n({
      parser: valueParser,
      log: { level: 'error', logger: { error: errorSpy, warn: () => {}, debug: () => {} } },
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
        { namespace: 'broken', locale: 'en', loader: async () => { throw new Error('loader boom'); } },
      ],
    });

    await instance.loadTranslations('en', '/');

    expect(instance.t('common.greeting')).toBe('Hello');
    expect(errorSpy).toHaveBeenCalled();
  });
  it('merges loaders sharing a locale and key instead of keeping the last one', async () => {
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', routes: ['/'], loader: async () => ({ menu: { home: 'Home' } }) },
        { namespace: 'common', locale: 'en', loader: async () => ({ menu: { about: 'About' }, greeting: 'Hello' }) },
      ],
    });

    await instance.loadTranslations('en', '/');

    expect(instance.t('common.menu.home')).toBe('Home');
    expect(instance.t('common.menu.about')).toBe('About');
    expect(instance.t('common.greeting')).toBe('Hello');
    expect(instance.rawTranslations['en']['common']).toEqual({ menu: { home: 'Home', about: 'About' }, greeting: 'Hello' });
  });
  it('keeps the last loader value on a leaf conflict and reports it', async () => {
    const warnSpy = vi.fn();
    const instance = new i18n({
      parser: valueParser,
      log: { level: 'warn', logger: { error: () => {}, warn: warnSpy, debug: () => {} } },
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ home: { title: 'Title' } }) },
        { namespace: 'common', locale: 'en', loader: async () => ({ home: 'Home' }) },
      ],
    });

    await instance.loadTranslations('en', '/');

    expect(instance.t('common.home')).toBe('Home');
    expect(warnSpy).toHaveBeenCalledWith("[i18n]: Conflicting translations for 'common.home'. Keeping the value of the last loader.");
  });
  it('merges data added to a namespace that already holds some', async () => {
    const warnSpy = vi.fn();
    const instance = new i18n({
      parser: valueParser,
      log: { level: 'warn', logger: { error: () => {}, warn: warnSpy, debug: () => {} } },
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ menu: { home: 'Home' } }) },
      ],
    });

    await instance.loadTranslations('en', '/');
    instance.addTranslations({ en: { common: { menu: { about: 'About' } } } });

    expect(instance.t('common.menu.home')).toBe('Home');
    expect(instance.t('common.menu.about')).toBe('About');
    expect(instance.rawTranslations['en']['common']).toEqual({ menu: { home: 'Home', about: 'About' } });
    expect(instance.snapshot()).toEqual({ en: { common: { menu: { home: 'Home', about: 'About' } } } });

    instance.addTranslations({ en: { common: { menu: { home: 'Domov' } } } });

    expect(instance.t('common.menu.home')).toBe('Domov');
    expect(warnSpy).not.toHaveBeenCalled();
  });
  it('merges a large catalogue in bounded time, into an empty table and over a full one', () => {
    const instance = new i18n({ parser, log });
    const data = Object.fromEntries(Array.from({ length: 10000 }, (_, i) => [`key${i}`, `${i}`]));
    const start = performance.now();

    instance.addTranslations({ en: { common: data } });
    instance.addTranslations({ en: { common: data } });
    // Milliseconds when each key is merged once; tens of seconds when the table is rebuilt per key.
    expect(performance.now() - start).toBeLessThan(1000);
    expect(Object.keys(instance.translations.en)).toHaveLength(10000);
    expect(instance.translations.en['common.key9999']).toBe('9999');
  });
  it.each<[string, Config.T['preprocess']]>([
    ['unset', undefined],
    ['preserveArrays', 'preserveArrays'],
    ['none', 'none'],
    ['custom', (input: any) => Object.assign(Object.create(null), toDotNotation(input))],
  ])('adding and hydrating a locale\'s first data gives both tables a plain prototype (`preprocess` %s)', async (_, preprocess) => {
    const returned: unknown[] = [];
    const tracked = typeof preprocess === 'function'
      ? (input: any) => {
        const output = preprocess(input);

        returned.push(output);

        return output;
      }
      : preprocess;
    const plain = (instance: I18n) => {
      expect(Object.getPrototypeOf(instance.translations.en)).toBe(Object.prototype);
      expect(Object.getPrototypeOf(instance.rawTranslations.en)).toBe(Object.prototype);
      expect(returned).not.toContain(instance.translations.en);
    };

    const seeded = new i18n({ parser, log, preprocess: tracked });
    const first = { common: { a: 'A' } };

    seeded.addTranslations({ en: first });
    plain(seeded);
    expect(seeded.translations.en).not.toBe(first);

    seeded.addTranslations({ en: { common: { b: 'B' } } });
    plain(seeded);
    expect(Object.keys(seeded.translations.en)).toHaveLength(preprocess === 'none' ? 1 : 2);

    const config = () => ({
      parser,
      log,
      preprocess: tracked,
      loaders: [{ locale: 'en', namespace: 'common', loader: async () => ({ a: 'A', b: { c: 'C' } }) }],
    });
    const server = new i18n(config());

    await server.loadTranslations('en');
    plain(server);

    const client = new i18n(config());

    client.hydrate(server.snapshot({ records: true }));
    plain(client);
    expect(client.translations.en).toEqual(server.translations.en);
  });
  it('hands out each level it builds as built, without copying it, and a locale\'s first dot-notated table without a merge', async () => {
    const setPrototypeOf = vi.spyOn(Object, 'setPrototypeOf');
    // The levels given `Object.prototype` in place since the last check.
    const finished = () => {
      const levels = setPrototypeOf.mock.calls.filter(([, prototype]) => prototype === Object.prototype).map(([level]) => level);

      setPrototypeOf.mockClear();

      return levels;
    };

    try {
      const instance = new i18n({ parser, log, loaders: [{ locale: 'en', namespace: 'common', loader: async () => ({ a: 'A', b: { c: 'C' } }) }] });

      await instance.loadTranslations('en');

      const tables = finished().filter((level) => Object.hasOwn(level as object, 'common.a'));

      // The dot notation's level is the table: finished once, and merged into nothing.
      expect(tables).toHaveLength(1);
      expect(tables[0]).toBe(instance.translations.en);
      expect(instance.translations.en).toEqual({ 'common.a': 'A', 'common.b.c': 'C' });

      instance.addTranslations({ en: { common: { d: 'D' } } });

      const levels = finished();
      const handedOut = [instance.translations.en, instance.rawTranslations.en, instance.rawTranslations.en.common];

      // Each level built is finished once: the raw namespace and locale the
      // merge rebuilt, the added data dot-notated and the table it is merged
      // into, the seed kept to rebuild the namespace, and its dot-notated keys
      // that mask the delivery.
      expect(levels.map((level) => Object.keys(level as object))).toEqual([
        ['a', 'b', 'd'],
        ['common'],
        ['common.d'],
        ['common.a', 'common.b.c', 'common.d'],
        ['common'],
        ['common.d'],
      ]);
      // And the levels handed out are those finished, not copies of them.
      handedOut.forEach((level) => expect(levels.filter((finishedLevel) => finishedLevel === level)).toHaveLength(1));
      expect(instance.translations.en).toEqual({ 'common.a': 'A', 'common.b.c': 'C', 'common.d': 'D' });
    } finally {
      setPrototypeOf.mockRestore();
    }
  });
  it('seeds over a wide namespace a loader delivered, building its level once per mask, in either spelling of a key', async () => {
    const data = Object.fromEntries(Array.from({ length: 10000 }, (_, i) => [`g.key${i}`, `${i}`]));
    const instance = new i18n({
      parser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => data },
        { namespace: 'common', locale: 'en', cache: false, loader: async () => ({ extra: 'E' }) },
      ],
    });

    await instance.loadTranslations('en', '/');

    const wide = (fn: () => unknown) => levelsBuilt(fn).filter((width) => width >= 1000);

    // The delivery's level is built once per mask: the merge's mask leaves out
    // the seed's spelling of a key, the dot notation's every spelling.
    expect(wide(() => instance.addTranslations({ en: { common: { 'g.key0': 'flat' } } }))).toEqual([9999]);
    expect(wide(() => instance.addTranslations({ en: { common: { g: { key1: 'nested' } } } }))).toEqual([9999, 9998]);

    // The `cache: false` loader delivers again, so the namespace is rebuilt from the masked deliveries.
    await instance.loadTranslations('en', '/');

    expect(instance.translations.en['common.extra']).toBe('E');
    expect(instance.translations.en['common.g.key0']).toBe('flat');
    expect(instance.translations.en['common.g.key1']).toBe('nested');
    expect(instance.translations.en['common.g.key9999']).toBe('9999');
  });
  it('a loader receives its sanitized locale and the triggering route', async () => {
    const received: unknown[] = [];
    const instance = new i18n({
      parser,
      log,
      loaders: [
        { namespace: 'common', locale: 'EN', loader: async (props) => { received.push(props); return { greeting: 'Hello' }; } },
      ],
    });

    await instance.loadTranslations('en', '/path');

    expect(received).toEqual([{ locale: 'en', namespace: 'common', route: '/path', params: {} }]);
  });
  it('a fallback-locale loader receives its own locale, not the requested one', async () => {
    const received: unknown[] = [];
    const push = async (props: Loader.Props) => { received.push(props); return { greeting: 'Hello' }; };
    const instance = new i18n({
      parser,
      log,
      fallbackLocale: 'EN',
      loaders: [
        { namespace: 'common', locale: 'EN', loader: push },
        { namespace: 'common', locale: 'DE', loader: push },
      ],
    });

    await instance.loadTranslations('de', '/path');

    expect(received).toEqual(expect.arrayContaining([
      { locale: 'de', namespace: 'common', route: '/path', params: {} },
      { locale: 'en', namespace: 'common', route: '/path', params: {} },
    ]));
    expect(received).toHaveLength(2);
  });
  it('sanitizes every locale once, so a `sanitizeLocales` that is not idempotent still matches', async () => {
    const instance = new i18n({
      parser,
      log,
      sanitizeLocales: (locale) => `${locale}-x`,
      initLocale: 'de',
      fallbackLocale: 'en',
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
        { namespace: 'common', locale: 'de', loader: async () => ({ greeting: 'Hallo' }) },
      ],
    });

    await instance.setRoute('/');
    await instance.loadTranslations('de');

    expect(instance.locale).toBe('de-x');
    expect(instance.translations).toEqual({
      'de-x': { 'common.greeting': 'Hallo' },
      'en-x': { 'common.greeting': 'Hello' },
    });
    expect(instance.locales).toEqual(['en-x', 'de-x']);
    expect(Object.keys(instance.snapshot()).sort()).toEqual(['de-x', 'en-x']);
  });
  it('calls a loader naming several locales and namespaces once per pair', async () => {
    const received: Loader.Props[] = [];
    const instance = new i18n({
      parser,
      log,
      fallbackLocale: 'en',
      loaders: [
        {
          locale: ['EN', 'de'],
          namespace: ['common', 'nav'],
          loader: async (props) => { received.push(props); return { title: `${props.locale}:${props.namespace}` }; },
        },
      ],
    });

    await instance.loadTranslations('de', '/path');

    expect(received).toHaveLength(4);
    expect(received).toEqual(expect.arrayContaining([
      { locale: 'en', namespace: 'common', route: '/path', params: {} },
      { locale: 'en', namespace: 'nav', route: '/path', params: {} },
      { locale: 'de', namespace: 'common', route: '/path', params: {} },
      { locale: 'de', namespace: 'nav', route: '/path', params: {} },
    ]));
    expect(instance.translations.de).toEqual({ 'common.title': 'de:common', 'nav.title': 'de:nav' });
    expect(instance.locales).toEqual(['en', 'de']);
  });
  it('passes the named groups of the first matching route to a loader as `params`', async () => {
    const received: Loader.Params[] = [];
    const instance = new i18n({
      parser,
      log,
      loaders: [
        {
          namespace: 'article',
          locale: 'en',
          routes: ['/article/list', /^\/article\/(?<articleId>\d+)(?:\/(?<section>[a-z]+))?/, /^\/article\/(?<other>.+)/],
          loader: async ({ params }) => { received.push(params); return { title: 'Article' }; },
        },
      ],
    });

    await instance.loadTranslations('en', '/article/5');
    await instance.loadTranslations('en', '/article/list');

    // A group that took no part is left out; a string route yields none.
    expect(received).toEqual([{ articleId: '5' }, {}]);
    expect(Object.getPrototypeOf(received[0])).toBe(Object.prototype);
  });
  it('runs a loader again when its params change, replacing the data of the previous ones', async () => {
    const calls: string[] = [];
    const instance = new i18n({
      parser,
      log,
      loaders: [
        {
          namespace: 'article',
          locale: 'en',
          routes: [/^\/article\/(?<articleId>\d+)/],
          loader: async ({ params }) => {
            calls.push(params.articleId);

            return params.articleId === '5' ? { title: 'Five', only5: 'stale' } : { title: 'Six' };
          },
        },
      ],
    });

    await instance.loadTranslations('en', '/article/5');
    expect(instance.translations.en).toEqual({ 'article.title': 'Five', 'article.only5': 'stale' });

    await instance.loadTranslations('en', '/article/6');
    expect(instance.translations.en).toEqual({ 'article.title': 'Six' });
    expect(instance.rawTranslations.en).toEqual({ article: { title: 'Six' } });

    // The params decide, not the route that yielded them.
    await instance.loadTranslations('en', '/article/6/comments');
    expect(calls).toEqual(['5', '6']);
  });
  it('applies only the latest params when an older load settles after a newer one', async () => {
    const resolvers: Record<string, () => void> = {};
    const instance = new i18n({
      parser,
      log,
      loaders: [
        {
          namespace: 'item',
          locale: 'en',
          routes: [/^\/item\/(?<id>\d+)$/],
          loader: ({ params }) => new Promise((resolve) => { resolvers[params.id] = () => resolve({ id: params.id }); }),
        },
      ],
    });

    await instance.setLocale('en');
    const first = instance.setRoute('/item/1');
    const second = instance.setRoute('/item/2');

    resolvers['2']?.();
    await second;
    resolvers['1']?.();
    await first;

    expect(instance.translations.en).toEqual({ 'item.id': '2' });

    // The record holds item 2's params, so staying on it fetches nothing more.
    await instance.setRoute('/item/2');
    expect(Object.keys(resolvers)).toEqual(['1', '2']);
  });
  it('treats a loader that returns nothing as having delivered no keys', async () => {
    const loader = vi.fn(async ({ params }: Loader.Props) => (params.id === '1' ? { title: 'One' } : undefined as any));
    const instance = new i18n({
      parser,
      log,
      loaders: [{ namespace: 'item', locale: 'en', routes: [/^\/item\/(?<id>\d+)$/], loader }],
    });

    await instance.loadTranslations('en', '/item/1');
    await instance.loadTranslations('en', '/item/2');

    expect(instance.translations.en).toEqual({});

    await instance.loadTranslations('en', '/item/2');
    expect(loader).toHaveBeenCalledTimes(2);
  });
  it('applies an older load of a loader whose newer load asks for the same params', async () => {
    const resolvers: Array<() => void> = [];
    const instance = new i18n({
      parser,
      log,
      loaders: [
        { namespace: 'common', locale: 'de', loader: () => new Promise((resolve) => { resolvers.push(() => resolve({ greeting: 'Hallo' })); }) },
      ],
    });

    await instance.setRoute('/');
    const activating = instance.setLocale('de');
    void instance.loadTranslations('de', '/about', { activate: false });

    resolvers[0]?.();
    await activating;

    expect(instance.locale).toBe('de');
    expect(instance.translations.de).toEqual({ 'common.greeting': 'Hallo' });
  });
  it('replaces the data of the previous params across a reconfiguration', async () => {
    const config = {
      parser,
      log,
      loaders: [
        {
          namespace: 'article',
          locale: 'en',
          routes: [/^\/a\/(?<id>\d+)/],
          loader: async ({ params }: Loader.Props) => (params.id === '1' ? { title: 'One', only1: 'x' } : { title: 'Two' }),
        },
      ],
    };
    const instance = new i18n(config);

    await instance.loadTranslations('en', '/a/1');
    await instance.loadConfig(config);
    await instance.loadTranslations('en', '/a/2');

    expect(instance.translations.en).toEqual({ 'article.title': 'Two' });
  });
  it('keeps both tables consistent when a custom `preprocess` renames the keys of replaced data', async () => {
    const instance = new i18n({
      parser,
      log,
      preprocess: (table: any) => Object.fromEntries(Object.entries(toDotNotation(table) as Record<string, unknown>).map(([key, value]) => [key.replace('article.', 'A/'), value])),
      loaders: [
        {
          namespace: 'article',
          locale: 'en',
          routes: [/^\/a\/(?<id>\d+)/],
          loader: async ({ params }: Loader.Props) => (params.id === '1' ? { title: 'One', only1: 'x' } : { title: 'Two' }),
        },
      ],
    });

    await instance.loadTranslations('en', '/a/1');
    await instance.loadTranslations('en', '/a/2');

    expect(instance.rawTranslations.en).toEqual({ article: { title: 'Two' } });
    expect(instance.translations.en).toEqual({ 'A/title': 'Two' });
  });
  it('keeps the data of the previous params when a custom `preprocess` fails on their replacement, and fetches it again', async () => {
    let fail = false;
    const loader = vi.fn(async ({ params }: Loader.Props) => ({ title: `Article ${params.id}`, [`only${params.id}`]: 'x' }));
    const instance = new i18n({
      parser,
      log,
      preprocess: (table: any) => { if (fail) throw new Error('preprocess boom'); return toDotNotation(table); },
      loaders: [{ namespace: 'article', locale: 'en', routes: [/^\/a\/(?<id>\d+)/], loader }],
    });

    await instance.loadTranslations('en', '/a/1');
    fail = true;

    await expect(instance.loadTranslations('en', '/a/2')).rejects.toThrow('preprocess boom');
    expect(instance.rawTranslations.en).toEqual({ article: { title: 'Article 1', only1: 'x' } });
    expect(instance.translations.en).toEqual({ 'article.title': 'Article 1', 'article.only1': 'x' });

    fail = false;
    await instance.loadTranslations('en', '/a/2');

    expect(loader).toHaveBeenCalledTimes(3);
    expect(instance.translations.en).toEqual({ 'article.title': 'Article 2', 'article.only2': 'x' });
  });
  it('keeps both tables and fetches again when a custom `preprocess` fails on the namespace a loader\'s new params rebuild', async () => {
    let fail = false;
    const loader = vi.fn(async ({ params }: Loader.Props) => ({ title: `Article ${params.id}` }));
    const instance = new i18n({
      parser,
      log,
      // Only the rebuilt table of the locale holds both namespaces.
      preprocess: (table: any) => { if (fail && Object.keys(table).length > 1) throw new Error('preprocess boom'); return toDotNotation(table); },
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
        { namespace: 'article', locale: 'en', routes: [/^\/a\/(?<id>\d+)/], loader },
      ],
    });

    await instance.loadTranslations('en', '/a/1');
    const tables = { raw: instance.rawTranslations, translations: instance.translations };
    fail = true;

    await expect(instance.setRoute('/a/2')).rejects.toThrow('preprocess boom');
    expect({ raw: instance.rawTranslations, translations: instance.translations }).toEqual(tables);

    fail = false;
    await instance.setRoute('/a/2');

    expect(loader).toHaveBeenCalledTimes(3);
    expect(instance.translations.en).toEqual({ 'common.greeting': 'Hello', 'article.title': 'Article 2' });
  });
  describe('a locale a re-delivery rebuilds', () => {
    const articleLoader = { namespace: 'article', locale: 'en', routes: [/^\/a\/(?<id>\d+)/], loader: async ({ params }: Loader.Props) => ({ title: `Article ${params.id}` }) };
    const expectDerived = (instance: I18n) => expect(Object.entries(instance.translations.en)).toEqual(Object.entries(toDotNotation(instance.rawTranslations.en) ?? {}));

    it('is handed to a custom `preprocess` once, whole', async () => {
      const preprocess = vi.fn((table: Translations.SerializedTranslations) => toDotNotation(table) ?? {});
      const instance = new i18n({
        parser,
        log,
        preprocess,
        loaders: [{ namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) }, articleLoader],
      });

      instance.addTranslations({ en: { article: { seed: 's' } } });
      await instance.loadTranslations('en', '/a/1');
      preprocess.mockClear();
      await instance.setRoute('/a/2');

      expect(preprocess.mock.calls).toEqual([[{ article: { seed: 's', title: 'Article 2' }, common: { greeting: 'Hello' } }]]);
    });
    it('is derived from its raw table when a seeded leaf became a branch', async () => {
      const instance = new i18n({
        parser,
        log,
        loaders: [{ namespace: 't', locale: 'en', routes: ['/t'], loader: async () => ({ a: { b: 'B' } }) }, articleLoader],
      });

      instance.addTranslations({ en: { t: { a: 'seed' } } });
      await instance.loadTranslations('en', '/t');
      await instance.setRoute('/a/1');
      await instance.setRoute('/a/2');

      expectDerived(instance);
    });
    it('is derived from its raw table when a seeded branch became a leaf', async () => {
      const instance = new i18n({
        parser,
        log,
        loaders: [{ namespace: '7', locale: 'en', routes: ['/s'], loader: async () => 'leaf' as any }, articleLoader],
      });

      instance.addTranslations({ en: { 7: { a: { b: 'B' } } } });
      await instance.loadTranslations('en', '/s');
      await instance.setRoute('/a/1');
      await instance.setRoute('/a/2');

      expectDerived(instance);
    });
    it('is derived from its raw table after `loadConfig` switched `preprocess`', async () => {
      const instance = new i18n({ parser, log, preprocess: 'preserveArrays', loaders: [articleLoader] });

      instance.addTranslations({ en: { list: { items: ['a', 'b'] } } });
      await instance.loadTranslations('en', '/a/1');
      await instance.loadConfig({ parser, log, loaders: [articleLoader] });
      await instance.loadTranslations('en', '/a/2');

      expectDerived(instance);
    });
    it('keeps its place among the locales when the tables lack it', async () => {
      const instance = new i18n({
        parser,
        log,
        fallbackLocale: 'en',
        loaders: [
          { namespace: 'b', locale: 'en', loader: async () => ({ y: 'Y' }) },
          { namespace: 'x', locale: 'de', loader: async () => ({ z: 'Z' }) },
          { namespace: 'a', locale: 'en', cache: false, loader: async () => ({ v: 'V' }) },
          { namespace: 'c', locale: 'cs', loader: async () => ({ w: 'W' }) },
        ],
      });

      instance.hydrate({ translations: { cs: { c: { w: 'W' } } }, records: [{ id: '["en","a"]' }, { id: '["cs","c"]' }], locale: 'cs', route: '/' });
      await instance.loadTranslations('de', '/x');

      expect(Object.keys(instance.translations)).toEqual(['cs', 'en', 'de']);
      expect(Object.keys(instance.translations)).toEqual(Object.keys(instance.rawTranslations));
    });
  });
  describe('a key whose shape a later delivery changes', () => {
    const sibling = (first: unknown, second: unknown, preprocess?: Config.T['preprocess'], namespace = 'common') => new i18n({
      parser: valueParser,
      log,
      fallbackLocale: 'en',
      ...(preprocess && { preprocess }),
      loaders: [
        { id: 'first', locale: 'cs', namespace, loader: async () => first as any },
        { id: 'second', locale: 'cs', namespace, routes: ['/b'], loader: async () => second as any },
        { locale: 'en', namespace, loader: async () => ({ list: ['EN0', 'EN1', 'EN2'] }) },
      ],
    });
    const expectDerived = (instance: I18n, preserveArrays = false) => expect(instance.translations.cs).toEqual(toDotNotation(instance.rawTranslations.cs, preserveArrays) ?? {});

    it('leaves no item of a list a sibling loader shortened on a later route', async () => {
      const one = sibling({ list: ['a', 'b', 'c'] }, { list: ['z'] });
      const two = sibling({ list: ['a', 'b', 'c'] }, { list: ['z'] });

      await one.loadTranslations('cs', '/b');
      await two.loadTranslations('cs', '/a');
      await two.setRoute('/b');

      expect(two.rawTranslations.cs).toEqual({ common: { list: ['z'] } });
      expect(two.translations.cs).toEqual({ 'common.list.0': 'z' });
      expect(two.translations).toEqual(one.translations);
      expect(two.t('common.list.1')).toBe('EN1');
    });
    it('leaves no item of a list shortened under an empty key', async () => {
      const loaded = sibling({ list: ['a', 'b', 'c'] }, { list: ['z'] }, undefined, '');
      const nested = sibling({ '': { list: ['a', 'b', 'c'] }, 'keep': 'k' }, { '': { list: ['z'] } });
      const seeded = new i18n({ parser: valueParser, log, translations: { cs: { '': { list: ['a', 'b', 'c'] } } } });
      const doubled = new i18n({ parser: valueParser, log, translations: { cs: { '': { '': { list: ['a', 'b', 'c'] } } } } });

      await loaded.loadTranslations('cs', '/a');
      await loaded.setRoute('/b');
      await nested.loadTranslations('cs', '/a');
      await nested.setRoute('/b');
      seeded.addTranslations({ cs: { '': { list: ['z'] } } });
      doubled.addTranslations({ cs: { '': { '': { list: ['z'] } } } });

      expect(loaded.translations.cs).toEqual({ 'list.0': 'z' });
      expect(loaded.t('list.1')).toBe('EN1');
      expect(nested.translations.cs).toEqual({ 'common..list.0': 'z', 'common.keep': 'k' });
      expect(seeded.translations.cs).toEqual({ 'list.0': 'z' });
      expect(doubled.translations.cs).toEqual({ 'list.0': 'z' });
    });
    it.each([
      ['a leaf that replaced a branch', { a: { b: 'B', c: 'C' }, keep: 'k' }, { a: 'leaf' }],
      ['a branch that replaced a leaf', { a: 'leaf', keep: 'k' }, { a: { b: 'B' } }],
      ['a branch that replaced a list', { a: ['x', 'y'], keep: 'k' }, { a: { b: 'B' } }],
      ['a list that replaced a branch', { a: { 0: 'x', b: 'B' }, keep: 'k' }, { a: ['y'] }],
      ['a namespace that became a leaf', { a: { b: 'B' } }, 'leaf'],
      ['an object in a list that lost a key', { a: [{ b: 'B', c: 'C' }, { b: 'B' }], keep: 'k' }, { a: [{ b: 'Z' }, { b: 'Z' }] }],
      ['a list that lost a hole\'s neighbour', { a: ['x', 'y', 'z'], keep: 'k' }, { a: Object.assign([], { 0: 'p', 2: 'r' }) }],
      ['a list that replaced a branch holding its `length`', { a: { length: 'l', 0: 'x' }, keep: 'k' }, { a: ['y'] }],
      ['a leaf that replaced a branch beside the key spelled with dots', { a: { b: 'B', c: 'C' }, keep: 'k' }, { 'a': 'leaf', 'a.b': 'dotted' }],
      ['a leaf that replaced a branch of more levels than a key is followed through', { a: Array.from({ length: 70 }).reduce((value) => ({ k: value }), 'deep'), keep: 'k' }, { a: 'leaf' }],
      ['a branch under an empty key that became a leaf', { '': { '': { b: 'B' }, 'c': 'C' }, 'keep': 'k' }, { '': 'leaf' }],
    ])('derives the table from the raw one after %s', async (_, first, second) => {
      const full = sibling(first, second);
      const preserved = sibling(first, second, 'preserveArrays');
      const bare = sibling(first, second, undefined, '');

      for (const instance of [full, preserved, bare]) {
        await instance.loadTranslations('cs', '/a');
        await instance.setRoute('/b');
      }

      expectDerived(full);
      expectDerived(preserved, true);
      expectDerived(bare);
    });
    it('reads none of the table beside a list a sibling loader shortened', async () => {
      let enumerated = 0;
      const beside = new Proxy({ a: 'A', b: { c: 'C' } }, {
        ownKeys(target) {
          enumerated += 1;

          return Reflect.ownKeys(target);
        },
      });
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [
          { locale: 'cs', namespace: 'beside', loader: async () => beside },
          { locale: 'cs', namespace: 'common', loader: async () => ({ list: ['a', 'b', 'c'], same: ['a', 'b'] }) },
          { locale: 'cs', namespace: 'common', routes: ['/b'], loader: async () => ({ list: ['z'], same: ['y', 'z'] }) },
        ],
      });

      await instance.loadTranslations('cs', '/a');

      expect(enumerated).toBeGreaterThan(0);

      enumerated = 0;
      await instance.setRoute('/b');

      expect(enumerated).toBe(0);
      expect(instance.translations.cs).toEqual({ 'beside.a': 'A', 'beside.b.c': 'C', 'common.list.0': 'z', 'common.same.0': 'y', 'common.same.1': 'z' });
    });
    it('hands the locale to a custom `preprocess` whole, and a delivery that changes no shape alone', async () => {
      const preprocess = vi.fn((table: Translations.SerializedTranslations) => toDotNotation(table) ?? {});
      const reshaped = sibling({ list: ['a', 'b', 'c'], keep: 'k' }, { list: ['z'] }, preprocess);
      const merged = sibling({ a: 'A', keep: 'k' }, { a: 'Z' }, preprocess);
      const listed = sibling({ list: ['a', { b: 'B' }], keep: 'k' }, { list: ['y', { b: 'Z', c: 'C' }, 'more'] }, preprocess);

      await reshaped.loadTranslations('cs', '/a');
      await merged.loadTranslations('cs', '/a');
      await listed.loadTranslations('cs', '/a');
      preprocess.mockClear();
      await reshaped.setRoute('/b');
      await merged.setRoute('/b');
      await listed.setRoute('/b');

      expect(preprocess.mock.calls).toEqual([
        [{ common: { list: ['z'], keep: 'k' } }],
        [{ common: { a: 'Z' } }],
        [{ common: { list: ['y', { b: 'Z', c: 'C' }, 'more'] } }],
      ]);
      expect(reshaped.translations.cs).toEqual({ 'common.list.0': 'z', 'common.keep': 'k' });
      expect(merged.translations.cs).toEqual({ 'common.a': 'Z', 'common.keep': 'k' });
      expect(listed.translations.cs).toEqual({ 'common.list.0': 'y', 'common.list.1.b': 'Z', 'common.list.1.c': 'C', 'common.list.2': 'more', 'common.keep': 'k' });
    });
    it('leaves no item of a list a seed shortened, nor once a sibling loader delivering again rebuilt the namespace', async () => {
      const deliveries = [{ once: 'o' }, {}];
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [
          { locale: 'cs', namespace: 'common', loader: async () => ({ list: ['a', 'b', 'c'], keep: 'k' }) },
          { locale: 'cs', namespace: 'common', routes: ['/b'], cache: false, loader: async () => deliveries.shift() ?? {} },
        ],
      });

      await instance.loadTranslations('cs', '/a');
      instance.addTranslations({ cs: { common: { list: ['z'] } } });

      expect(instance.translations.cs).toEqual({ 'common.list.0': 'z', 'common.keep': 'k' });

      await instance.setRoute('/b');

      expect(instance.translations.cs).toEqual({ 'common.list.0': 'z', 'common.keep': 'k', 'common.once': 'o' });

      await instance.loadTranslations('cs', '/b');

      expect(instance.translations.cs).toEqual({ 'common.list.0': 'z', 'common.keep': 'k' });
      expect(instance.rawTranslations.cs).toEqual({ common: { list: ['z'], keep: 'k' } });
    });
    it('keeps a seed spelled with dots under a key of the list a sibling loader shortened', async () => {
      const instance = sibling({ list: ['a', 'b', 'c'] }, { list: ['z'] });

      await instance.loadTranslations('cs', '/a');
      instance.addTranslations({ cs: { 'common.list.1': 'seeded', 'common.list.3': 'beyond' } });
      await instance.setRoute('/b');

      expect(instance.translations.cs).toEqual({ 'common.list.0': 'z', 'common.list.1': 'seeded', 'common.list.3': 'beyond' });
      expectDerived(instance);
    });
    it.each([
      ['in the namespace', { b: 'B', c: 'C' }, 'a.b'],
      ['in the namespace, of more levels than a key is followed through', Array.from({ length: 70 }).reduce((value) => ({ k: value }), { b: 'B', c: 'C' }), `a${'.k'.repeat(70)}.b`],
    ])('keeps a seed spelled with dots %s under a key of the branch a leaf replaced', async (_, branch, key) => {
      const instance = sibling({ a: branch }, { a: 'leaf' });

      await instance.loadTranslations('cs', '/a');
      instance.addTranslations({ cs: { common: { [key]: 'seeded' } } });
      await instance.setRoute('/b');

      expect(instance.translations.cs).toEqual({ 'common.a': 'leaf', [`common.${key}`]: 'seeded' });
      expectDerived(instance);
    });
    it('keeps what the delivery sets over a seed spelled with dots', async () => {
      const instance = sibling({ other: 'first', list: ['a', 'b'] }, { other: 'second', list: ['z'] });

      await instance.loadTranslations('cs', '/a');
      instance.addTranslations({ cs: { 'common.other': 'seeded' } });
      await instance.setRoute('/b');

      expect(instance.translations.cs).toEqual({ 'common.other': 'second', 'common.list.0': 'z' });
    });
    it('leaves no item of a list a second seed shortened', () => {
      const instance = new i18n({ parser: valueParser, log, translations: { cs: { common: { list: ['a', 'b', 'c'], keep: 'k' } } } });

      instance.addTranslations({ cs: { common: { list: ['z'] } } });

      expect(instance.translations.cs).toEqual({ 'common.list.0': 'z', 'common.keep': 'k' });
    });
    it.each([
      ['a plain hand-off', undefined],
      ['a hand-off with records', [{ id: 'second' }]],
    ])('leaves no item of a list %s shortened', async (_, records) => {
      const instance = sibling({ list: ['a', 'b', 'c'], keep: 'k' }, {});

      await instance.loadTranslations('cs', '/a');
      instance.hydrate({ translations: { cs: { common: { list: ['z'] } } }, ...(records && { records, locale: 'cs', route: '/b' }) });

      expectDerived(instance);
      expect(read(instance.translations.cs, 'common.list.1')).toBeUndefined();
    });
  });
  describe('params wanted by the current route', () => {
    const itemLoader = (resolvers: Record<string, () => void>, locale = 'en') => ({
      namespace: 'item',
      locale,
      routes: [/^\/item\/(?<id>\d+)$/],
      loader: ({ params }: Loader.Props) => new Promise<Record<string, string>>((resolve) => { resolvers[params.id] = () => resolve({ id: params.id }); }),
    });

    it('hands a custom `preprocess` plain data when new params replace what a loader delivered', async () => {
      const instance = new i18n({
        parser: valueParser,
        log,
        preprocess: (input) => toDotNotation(structuredClone(input)) ?? {},
        loaders: [
          { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
          { namespace: 'item', locale: 'en', routes: [/^\/item\/(?<id>\d+)$/], loader: async ({ params }: Loader.Props) => ({ id: params.id }) },
        ],
      });

      await instance.loadTranslations('en', '/item/1');
      await instance.setRoute('/item/2');

      expect(instance.translations.en).toEqual({ 'common.greeting': 'Hello', 'item.id': '2' });
    });
    it('reads none of the other locales\' loaders on a navigation', async () => {
      const navigate = async (count: number) => {
        const locales = Array.from({ length: count }, (_, index) => `l${index}`);
        const input = Array.from({ length: 20 }, (_, index) => ({
          locale: locales,
          namespace: `n${index}`,
          ...(index % 2 ? { routes: [new RegExp(`^/r${index}/(?<id>\\d+)$`)] } : {}),
          loader: async ({ params }: Loader.Props) => ({ id: params.id ?? '' }),
        }));

        visits.inputs.add(input);
        visits.reads = 0;

        const instance = new i18n({ parser, log, sanitizeLocales: false, loaders: input });

        await instance.loadTranslations('l0', '/r1/0');

        // The count sees the descriptors the config load and the first load read.
        expect(visits.reads).toBeGreaterThan(0);

        visits.reads = 0;

        // New params on every step, so every step replaces the tables.
        for (let step = 1; step <= 50; step += 1) await instance.setRoute(`/r${(step % 10) * 2 + 1}/${step}`);

        expect([instance.locale, instance.locales.length]).toEqual(['l0', count]);

        return visits.reads;
      };

      expect(await navigate(50)).toBe(await navigate(1));
    });
    it('reads none of the other locales\' loaders to order the deliveries of a load', async () => {
      const reload = async (count: number) => {
        const locales = Array.from({ length: count }, (_, index) => `l${index}`);
        const input = Array.from({ length: 10 }, (_, index) => ({
          locale: locales,
          namespace: `n${index}`,
          loader: async () => ({ key: 'v' }),
        }));

        visits.inputs.add(input);
        visits.reads = 0;

        const instance = new i18n({ parser, log, sanitizeLocales: false, loaders: input });

        await instance.loadTranslations('l0');

        // The count sees the descriptors the config load and the first load read.
        expect(visits.reads).toBeGreaterThan(0);

        visits.reads = 0;

        // Every reload delivers all ten namespaces at once.
        for (let step = 0; step < 10; step += 1) {
          instance.invalidate('l0');
          await instance.loadTranslations('l0');
        }

        expect(Object.keys(instance.translations.l0)).toHaveLength(10);

        return visits.reads;
      };

      expect(await reload(50)).toBe(await reload(1));
    });

    it('finds the fetch a load shares without walking the fetches in flight', async () => {
      // The fetches in flight the lookups of one load walk, entry by entry.
      const walked = async (inflight: number) => {
        const gate = held();
        const input = Array.from({ length: 20 }, (_, index) => ({
          locale: 'en',
          namespace: `n${index}`,
          loader: ({ route }: Loader.Props) => (route?.startsWith('/held') ? gate.loader() : Promise.resolve({ key: 'v' })),
        }));
        const instance = new i18n({ parser, log, loaders: input });
        const warm = Array.from({ length: inflight }, (_, index) => instance.loadTranslations('en', `/held/${index}`, { activate: false }));

        expect(gate.calls).toHaveLength(20 * inflight);

        const find = vi.spyOn(Array.prototype, 'find');
        let lists: unknown[];

        try {
          await instance.loadTranslations('en', '/');
        } finally {
          lists = [...find.mock.contexts];
          find.mockRestore();
        }

        expect(Object.keys(instance.translations.en)).toHaveLength(20);

        gate.calls.forEach(({ resolve }) => { resolve({ key: 'held' }); });
        await Promise.all(warm);

        return lists.flatMap((list) => (Array.isArray(list) ? list : [])).filter((entry) => entry && typeof entry === 'object' && 'request' in entry && 'outcome' in entry).length;
      };

      expect(await walked(20)).toBe(await walked(0));
    });

    it('walks a locale\'s raw table and its seeds once for a load that replaces many of its namespaces', async () => {
      // The tables holding the seeded `beside` namespace a reload walks with `Object.entries`.
      const walked = async (count: number) => {
        const input = Array.from({ length: count }, (_, index) => ({ locale: 'en', namespace: `n${index}`, loader: async () => ({ key: 'v' }) }));
        const seeds = Object.fromEntries(input.map(({ namespace }) => [namespace, { seeded: 'v' }]));
        const instance = new i18n({ parser, log, loaders: input, translations: { en: { beside: { key: 'v' }, ...seeds } } });

        await instance.loadTranslations('en');
        instance.invalidate('en');

        const entries = vi.spyOn(Object, 'entries');
        let tables: unknown[];

        try {
          await instance.loadTranslations('en');
        } finally {
          tables = entries.mock.calls.map(([table]) => table);
          entries.mockRestore();
        }

        expect(Object.keys(instance.translations.en)).toHaveLength(2 * count + 1);
        expect(Object.keys(instance.rawTranslations.en)).toEqual(['beside', ...input.map(({ namespace }) => namespace)]);

        return tables.filter((table) => Object.hasOwn(table as object, 'beside')).length;
      };

      const once = await walked(1);

      expect(once).toBeGreaterThan(0);
      expect(await walked(50)).toBe(once);
    });

    it('lays the seeds of the namespaces a load replaces back in the order of their loaders', async () => {
      const input = ['a', 'b.c', 'b'].map((namespace) => ({ locale: 'en', namespace, loader: async () => ({ key: 'v' }) }));
      const instance = new i18n({
        parser,
        log,
        loaders: input,
        translations: { en: { 'b.d': 'seeded', b: { seeded: 'v' }, beside: { key: 'v' }, 'b.c': { seeded: 'v' }, a: { seeded: 'v' } } },
      });

      await instance.loadTranslations('en');
      instance.invalidate('en');
      await instance.loadTranslations('en');

      expect(Object.keys(instance.rawTranslations.en)).toEqual(['beside', 'a', 'b.c', 'b.d', 'b']);
      expect(instance.translations.en).toEqual({
        'beside.key': 'v', 'a.seeded': 'v', 'a.key': 'v', 'b.c.seeded': 'v', 'b.c.key': 'v', 'b.d': 'seeded', 'b.seeded': 'v', 'b.key': 'v',
      });
    });

    it('builds a locale\'s level of the namespaces a load delivers in one pass', () => {
      const delivered = resolveLoaders(Array.from({ length: 50 }, (_, index) => ({ locale: 'en', namespace: `n${index}`, loader: async () => ({}) })))
        .map((loader) => ({ ...loader, data: { key: 'v' } }));
      let serialized: Translations.SerializedTranslations = {};

      expect(levelsBuilt(() => { serialized = serialize(delivered); })).toEqual([50]);
      expect(Object.keys(serialized.en)).toEqual(delivered.map(({ namespace }) => namespace));
    });

    it('names no namespace after a symbol a loader states outside its type', () => {
      const delivered = resolveLoaders([{ locale: 'en', namespace: Symbol('s') as any, loader: async () => ({}) }])
        .map((loader) => ({ ...loader, data: { key: 'v' } }));

      expect(Reflect.ownKeys(serialize(delivered).en ?? {})).toEqual([]);
    });

    it('enters no table set a navigation replaces into a weak collection', async () => {
      const instance = new i18n({
        parser,
        log,
        loaders: [{ locale: 'en', namespace: 'item', routes: [/^\/item\/(?<id>\d+)$/], loader: async ({ params }: Loader.Props) => ({ id: params.id ?? '' }) }],
      });

      await instance.loadTranslations('en', '/item/0');

      // A navigation to new params replaces the table set, so a memo keyed by
      // it misses on each one: an entry per navigation would only add a
      // lookup, and memory held until a later collection.
      const navigate = async () => {
        // The WeakSet spy first: spying registers the spy in a WeakMap.
        const added = vi.spyOn(WeakSet.prototype, 'add');
        const set = vi.spyOn(WeakMap.prototype, 'set');

        try {
          for (let id = 1; id <= 100; id += 1) await instance.setRoute(`/item/${id}`);

          const { locales } = instance;

          return { entered: [set.mock.calls.length, added.mock.calls.length], locales };
        } finally {
          set.mockRestore();
          added.mockRestore();
        }
      };

      expect([await navigate(), instance.translations.en]).toEqual([{ entered: [0, 0], locales: ['en'] }, { 'item.id': '100' }]);
    });

    it('drops an older load for other params once the route returned to the params it holds', async () => {
      const resolvers: Record<string, () => void> = {};
      const instance = new i18n({ parser, log, loaders: [itemLoader(resolvers)] });

      await instance.setLocale('en');
      const first = instance.setRoute('/item/1');
      resolvers['1']?.();
      await first;

      const second = instance.setRoute('/item/2');
      await instance.setRoute('/item/1');
      resolvers['2']?.();
      await second;

      expect(instance.translations.en).toEqual({ 'item.id': '1' });
    });
    it('applies a joined load once the route asks for its params again', async () => {
      const resolvers: Record<string, () => void> = {};
      const instance = new i18n({ parser, log, loaders: [itemLoader(resolvers)] });

      await instance.setLocale('en');
      const first = instance.setRoute('/item/1');
      const second = instance.setRoute('/item/2');
      const third = instance.setRoute('/item/1');

      resolvers['1']?.();
      await third;
      expect(instance.translations.en).toEqual({ 'item.id': '1' });

      resolvers['2']?.();
      await Promise.all([first, second]);
      expect(instance.translations.en).toEqual({ 'item.id': '1' });
    });
    it('leaves what the current route displays to its own load when a warm load asks for other params', async () => {
      const resolvers: Record<string, () => void> = {};
      const instance = new i18n({ parser, log, loaders: [itemLoader(resolvers)] });

      await instance.setLocale('en');
      const active = instance.setRoute('/item/1');
      const warm = instance.loadTranslations('en', '/item/2', { activate: false });

      resolvers['1']?.();
      await active;
      expect(instance.translations.en).toEqual({ 'item.id': '1' });

      resolvers['2']?.();
      await warm;
      expect(instance.translations.en).toEqual({ 'item.id': '1' });
    });
    it('applies what a warm load fetched for other params once the route asks for them, without fetching again', async () => {
      const item = vi.fn(async ({ params }: Loader.Props) => ({ id: params.id }));
      const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'item', locale: 'en', routes: [/^\/item\/(?<id>\d+)$/], loader: item }] });

      await instance.loadTranslations('en', '/item/1');
      await instance.loadTranslations('en', '/item/2', { activate: false });
      await instance.loadTranslations('en', '/item/2', { activate: false });
      expect(instance.translations.en).toEqual({ 'item.id': '1' });

      const load = instance.setRoute('/item/2');

      // Applied as the trigger runs, so a commit shows the new params at once.
      expect(instance.translations.en).toEqual({ 'item.id': '2' });
      await load;
      expect(item.mock.calls.map(([{ params }]) => params.id)).toEqual(['1', '2']);
      expect(instance.snapshot({ records: true }).records).toEqual([{ id: expect.any(String), signature: paramsSignature({ id: '2' }) }]);
    });
    it('parks only the latest warm load of other params per loader', async () => {
      const item = vi.fn(async ({ params }: Loader.Props) => ({ id: params.id }));
      const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'item', locale: 'en', routes: [/^\/item\/(?<id>\d+)$/], loader: item }] });

      await instance.loadTranslations('en', '/item/1');
      await instance.loadTranslations('en', '/item/2', { activate: false });
      await instance.loadTranslations('en', '/item/3', { activate: false });
      await instance.setRoute('/item/2');
      await instance.setRoute('/item/3');

      // 2 was replaced by 3 before the route asked for it.
      expect(item.mock.calls.map(([{ params }]) => params.id)).toEqual(['1', '2', '3', '2']);
      expect(instance.translations.en).toEqual({ 'item.id': '3' });
    });
    it('fetches what a warm load fetched for other params again once it was invalidated', async () => {
      const item = vi.fn(async ({ params }: Loader.Props) => ({ id: params.id }));
      const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'item', locale: 'en', routes: [/^\/item\/(?<id>\d+)$/], loader: item }] });

      await instance.loadTranslations('en', '/item/1');
      await instance.loadTranslations('en', '/item/2', { activate: false });
      instance.invalidate('en', 'item');
      await instance.setRoute('/item/2');

      expect(instance.translations.en).toEqual({ 'item.id': '2' });
      expect(item).toHaveBeenCalledTimes(3);
    });
    it('keeps nothing a warm load fetched for other params from a loader with `cache: false`', async () => {
      const item = vi.fn(async ({ params }: Loader.Props) => {
        if (item.mock.calls.length > 2) throw new Error('down');

        return { id: params.id };
      });
      const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'item', locale: 'en', cache: false, routes: [/^\/item\/(?<id>\d+)$/], loader: item }] });

      await instance.loadTranslations('en', '/item/1');
      await instance.loadTranslations('en', '/item/2', { activate: false });
      await instance.setRoute('/item/2');

      // The loader runs again and fails soft: nothing of the warm load shows.
      expect(item).toHaveBeenCalledTimes(3);
      expect(instance.translations.en).toEqual({ 'item.id': '1' });
    });
    it('fetches params again once their parked data was applied and replaced', async () => {
      const item = vi.fn(async ({ params }: Loader.Props) => ({ id: `${params.id}#${item.mock.calls.length}` }));
      const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'item', locale: 'en', routes: [/^\/item\/(?<id>\d+)$/], loader: item }] });

      await instance.loadTranslations('en', '/item/1');
      await instance.loadTranslations('en', '/item/2', { activate: false });
      await instance.setRoute('/item/2');
      await instance.setRoute('/item/1');
      await instance.setRoute('/item/2');

      expect(instance.translations.en).toEqual({ 'item.id': '2#4' });
    });
    it('parks a warm load that would replace what a loader no route asks for delivered', async () => {
      const article = vi.fn(async ({ params }: Loader.Props) => ({ title: `A${params.id}` }));
      const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'article', locale: 'en', routes: [/^\/article\/(?<id>\d+)$/], loader: article }] });

      await instance.loadTranslations('en', '/home');
      await instance.loadTranslations('en', '/article/2', { activate: false });
      await instance.loadTranslations('en', '/article/3', { activate: false });
      expect(instance.translations.en).toEqual({ 'article.title': 'A2' });

      void instance.setRoute('/article/3');
      expect(instance.translations.en).toEqual({ 'article.title': 'A3' });
      expect(article).toHaveBeenCalledTimes(2);
    });
    it('parks a warm load of other params than a reconfiguration handed on', async () => {
      const config = () => ({ parser: valueParser, log, loaders: [{ id: 'item', namespace: 'item', locale: 'en', routes: [/^\/item\/(?<id>\d+)$/], loader: async ({ params }: Loader.Props) => ({ id: params.id }) }] });
      const instance = new i18n(config());

      await instance.loadTranslations('en', '/item/1');
      await instance.loadConfig(config());
      await instance.loadTranslations('en', '/item/2', { activate: false });

      expect(instance.translations.en).toEqual({ 'item.id': '1' });
    });
    it('applies a warm load of a loader no route asks for once what it delivered before was invalidated', async () => {
      const article = vi.fn(async ({ params }: Loader.Props) => ({ title: `A${params.id ?? ''}` }));
      const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'article', locale: 'en', routes: [/^\/article\/(?<id>\d+)$/], loader: article }] });

      await instance.loadTranslations('en', '/home');
      await instance.loadTranslations('en', '/article/2', { activate: false });
      instance.invalidate('en', 'article');
      await instance.loadNamespace('article');

      expect(instance.translations.en).toEqual({ 'article.title': 'A' });
      await instance.loadNamespace('article');
      expect(article).toHaveBeenCalledTimes(2);
    });
    it.each([
      ['what it delivered was invalidated', false],
      ['it failed for them', true],
    ])('wants no params of a loader the route left once %s', async (_, fails) => {
      const article = vi.fn(async ({ params }: Loader.Props) => {
        if (fails && params.id) throw new Error('unavailable');

        return { title: `A${params.id ?? ''}` };
      });
      const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'article', locale: 'en', routes: [/^\/article\/(?<id>\d+)$/], loader: article }] });

      await instance.loadTranslations('en', '/article/1');
      await instance.setRoute('/');
      if (!fails) instance.invalidate('en', 'article');
      await instance.loadNamespace('article');

      expect(instance.translations.en).toEqual({ 'article.title': 'A' });
      await instance.loadNamespace('article');
      expect(article).toHaveBeenCalledTimes(2);
    });
    it('wants no params of a loader of a locale a later request left', async () => {
      const article = vi.fn(async ({ params }: Loader.Props) => ({ title: `A${params.id ?? ''}` }));
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [
          { namespace: 'article', locale: 'en', routes: [/^\/article\/(?<id>\d+)$/], loader: article },
          { namespace: 'common', locale: 'de', loader: async () => ({ ok: 'ja' }) },
        ],
      });

      await instance.loadTranslations('en', '/article/1');
      await instance.setLocale('de');
      await instance.setRoute('/');
      instance.invalidate('en', 'article');
      await instance.loadNamespace('article', 'en');

      expect(instance.translations.en).toEqual({ 'article.title': 'A' });
      expect(article).toHaveBeenCalledTimes(2);
    });
    it('parks what a load for a route left delivers over earlier params, for the trigger that asks for them', async () => {
      const resolvers: Record<string, () => void> = {};
      const item = itemLoader(resolvers);
      const loader = vi.fn(item.loader);
      const instance = new i18n({ parser: valueParser, log, loaders: [{ ...item, loader }] });

      const first = instance.loadTranslations('en', '/item/1');
      resolvers['1']();
      await first;

      const left = instance.setRoute('/item/2');
      await instance.setRoute('/');
      resolvers['2']();
      await left;

      expect(instance.translations.en).toEqual({ 'item.id': '1' });

      await instance.setRoute('/item/2');

      expect(instance.translations.en).toEqual({ 'item.id': '2' });
      expect(loader).toHaveBeenCalledTimes(2);
    });
    it('shows what the request asked last asks of a loader, whichever load lands last', async () => {
      const item = held();
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [{ namespace: 'item', locale: 'en', routes: [/^\/(?:item|alt)\/(?<id>\d+)$/], loader: item.loader }],
      });
      const opened = instance.loadTranslations('en', '/item/1');

      item.calls[0].resolve({ at: '/item/1' });
      await opened;

      const left = instance.setRoute('/item/2');
      const current = instance.setRoute('/alt/2');

      item.calls[2].resolve({ at: '/alt/2' });
      await current;
      expect(instance.t('item.at')).toBe('/alt/2');

      item.calls[1].resolve({ at: '/item/2' });
      await left;
      expect(instance.snapshot({ records: true }).route).toBe('/alt/2');
      expect(instance.locale).toBe('en');
      expect(instance.t('item.at')).toBe('/alt/2');
    });
    it('shows what the request asked last fetched of a loader with `cache: false` and no params, a seed laid over it included', async () => {
      const live = held();
      const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'live', locale: 'en', cache: false, loader: live.loader }] });
      const opened = instance.loadTranslations('en', '/');

      live.calls[0].resolve({ at: '/' });
      await opened;

      const left = instance.setRoute('/a');
      const current = instance.setRoute('/b');

      live.calls[2].resolve({ at: '/b' });
      await current;
      instance.addTranslations({ en: { live: { seeded: 'yes' } } });

      live.calls[1].resolve({ at: '/a' });
      await left;
      expect(instance.snapshot({ records: true }).route).toBe('/b');
      expect(instance.t('live.at')).toBe('/b');
      expect(instance.t('live.seeded')).toBe('yes');
    });
    it('shows what a load of the route asked last delivers when that request joined it, whichever load lands last', async () => {
      const item = held();
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [{ namespace: 'item', locale: 'en', routes: [/^\/(?:item|alt)\/(?<id>\d+)$/], loader: item.loader }],
      });
      const opened = instance.loadTranslations('en', '/item/1');

      item.calls[0].resolve({ at: '/item/1' });
      await opened;

      const left = instance.setRoute('/item/2');
      const superseded = instance.setRoute('/alt/2');
      const back = instance.setRoute('/item/2');

      item.calls[1].resolve({ at: '/item/2' });
      await back;
      item.calls[2].resolve({ at: '/alt/2' });
      await Promise.all([left, superseded]);

      expect(item.loader).toHaveBeenCalledTimes(3);
      expect(instance.snapshot({ records: true }).route).toBe('/item/2');
      expect(instance.t('item.at')).toBe('/item/2');
    });
    it('shows what a load of the route asked last fetched of a loader with `cache: false` before that request joined it', async () => {
      const live = held();
      const slow = held();
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [
          { namespace: 'live', locale: 'en', cache: false, loader: live.loader },
          { namespace: 'slow', locale: 'en', routes: ['/a'], loader: slow.loader },
        ],
      });
      const opened = instance.loadTranslations('en', '/');

      live.calls[0].resolve({ at: '/' });
      await opened;

      const first = instance.setRoute('/a');

      live.calls[1].resolve({ at: '/a' });

      const away = instance.setRoute('/b');

      live.calls[2].resolve({ at: '/b' });
      await away;
      expect(instance.t('live.at')).toBe('/b');

      const back = instance.setRoute('/a');

      slow.calls[0].resolve({ ok: 'yes' });
      await Promise.all([first, back]);

      expect(live.loader).toHaveBeenCalledTimes(3);
      expect(instance.snapshot({ records: true }).route).toBe('/a');
      expect(instance.t('slow.ok')).toBe('yes');
      expect(instance.t('live.at')).toBe('/a');
    });
    it('keeps what the request asked last shows of a loader, fetching nothing, over a load an earlier request left', async () => {
      const item = held();
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [{ namespace: 'item', locale: 'en', routes: [/^\/(?:item|alt)\/(?<id>\d+)$/], loader: item.loader }],
      });
      const opened = instance.loadTranslations('en', '/item/1');

      item.calls[0].resolve({ at: '/item/1' });
      await opened;

      const left = instance.setRoute('/item/2');
      const preloading = instance.preload('en', '/alt/2');

      item.calls[2].resolve({ at: '/alt/2' });

      const preloaded = await preloading;

      expect(instance.t('item.at')).toBe('/item/1');

      await instance.setRoute('/alt/2', { preloaded });
      expect(instance.t('item.at')).toBe('/alt/2');

      item.calls[1].resolve({ at: '/item/2' });
      await left;

      expect(item.loader).toHaveBeenCalledTimes(3);
      expect(instance.t('item.at')).toBe('/alt/2');
    });
    it('lets a warm load asked after the request show what it fetched, and drops one asked before it that lands later', async () => {
      const live = held();
      const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'live', locale: 'en', cache: false, loader: live.loader }] });
      const opened = instance.loadTranslations('en', '/');

      live.calls[0].resolve({ at: 'opened' });
      await opened;

      const earlier = instance.loadNamespace('live');
      const current = instance.setRoute('/b');

      live.calls[2].resolve({ at: 'current' });
      await current;
      live.calls[1].resolve({ at: 'earlier' });
      await earlier;
      expect(instance.t('live.at')).toBe('current');

      const later = instance.loadNamespace('live');

      live.calls[3].resolve({ at: 'later' });
      await later;
      expect(instance.t('live.at')).toBe('later');
    });
    it('shows what an earlier request fetched of a loader over what the loader showed, while the later request\'s own fetch of the same params fails soft', async () => {
      const live = held();
      const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'live', locale: 'en', loader: live.loader }] });
      const opened = instance.loadTranslations('en', '/');

      live.calls[0].resolve({ at: 'old' });
      await opened;
      instance.invalidate();

      const left = instance.setRoute('/a');
      const current = instance.setRoute('/b');

      live.calls[1].resolve({ at: 'new' });
      await left;
      expect(instance.t('live.at')).toBe('new');

      live.calls[2].reject(new Error('down'));
      await current;

      expect(instance.snapshot({ records: true })).toMatchObject({ route: '/b', records: [{ id: '["en","live"]' }] });
      expect(instance.t('live.at')).toBe('new');
    });
    it('applies what a load for a route left delivers while it replaces nothing', async () => {
      const resolvers: Record<string, () => void> = {};
      const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'common', locale: 'en', loader: async () => ({ ok: 'yes' }) }, itemLoader(resolvers)] });

      await instance.loadTranslations('en', '/');
      const left = instance.setRoute('/item/1');
      await instance.setRoute('/');
      resolvers['1']();
      await left;

      expect(instance.translations.en).toEqual({ 'common.ok': 'yes', 'item.id': '1' });
    });

    describe('while the load that applies them is in flight', () => {
      // `side` runs on every trigger; `hold` keeps the next one in flight.
      // `/alt/2` selects `item` for the same params as `/item/2`, and `alt` too.
      const loaders = (item: Loader.T, side: Loader.T) => [
        { id: 'item', namespace: 'item', locale: 'en', routes: [/^\/(?:item|alt)\/(?<id>\d+)$/], loader: item },
        { id: 'side', namespace: 'side', locale: 'en', cache: false as const, loader: side },
        { id: 'alt', namespace: 'alt', locale: 'en', routes: [/^\/alt\//], loader: async () => ({ ok: 'yes' }) },
      ];

      const setup = async () => {
        const releases: Array<() => void> = [];
        let holding = false;
        const side = vi.fn(() => (holding ? new Promise<any>((resolve) => { releases.push(() => resolve({})); }) : Promise.resolve({})));
        const item = vi.fn(async ({ params }: Loader.Props) => ({ id: params.id }));
        const instance = new i18n({ parser: valueParser, log, loaders: loaders(item, side) });

        await instance.loadTranslations('en', '/item/1');
        await instance.loadTranslations('en', '/item/2', { activate: false });

        const hold = <T>(trigger: () => T): T => {
          holding = true;
          const result = trigger();
          holding = false;

          return result;
        };

        return { item, instance, hold, release: () => releases.forEach((release) => release()) };
      };

      it('keeps what it took when a warm load parks other params meanwhile', async () => {
        const { item, instance, hold, release } = await setup();

        const load = hold(() => instance.setRoute('/item/2'));
        await instance.loadTranslations('en', '/item/3', { activate: false });
        release();
        await load;

        expect(instance.translations.en).toMatchObject({ 'item.id': '2' });
        expect(item.mock.calls.map(([{ params }]) => params.id)).toEqual(['1', '2', '3']);
      });
      it('fetches what it took again when an invalidation drops it', async () => {
        for (const namespace of ['item', undefined]) {
          const { item, instance, hold, release } = await setup();

          const load = hold(() => instance.setRoute('/item/2'));
          instance.invalidate('en', namespace);
          release();
          await load;

          expect(instance.translations.en).toMatchObject({ 'item.id': '2' });
          expect(item).toHaveBeenCalledTimes(3);
        }
      });
      it('applies nothing it took once the instance was destroyed', async () => {
        const { instance, hold, release } = await setup();

        const load = hold(() => instance.setRoute('/item/2'));
        instance.destroy();
        release();
        await load;

        expect(instance.translations.en).toMatchObject({ 'item.id': '1' });
      });
      it('lets a trigger for the same params join it instead of fetching them', async () => {
        const { item, instance, hold, release } = await setup();

        const load = hold(() => instance.setRoute('/item/2'));
        const again = instance.setRoute('/item/2');
        release();
        await Promise.all([load, again]);

        expect(instance.translations.en).toMatchObject({ 'item.id': '2' });
        expect(item).toHaveBeenCalledTimes(2);
      });
      it('lets a trigger that selects more use it instead of fetching it again', async () => {
        const { item, instance, hold, release } = await setup();

        const load = hold(() => instance.setRoute('/item/2'));
        const warm = instance.loadTranslations('en', '/alt/2', { activate: false });
        release();
        await Promise.all([load, warm]);

        expect(instance.translations.en).toMatchObject({ 'item.id': '2' });
        expect(item).toHaveBeenCalledTimes(2);
      });
      it('applies nothing it took once newer data for those params was recorded', async () => {
        const { instance, hold, release } = await setup();
        const server = new i18n({ parser: valueParser, log, loaders: loaders(async ({ params }) => ({ id: `new${params.id}` }), async () => ({})) });

        await server.loadTranslations('en', '/item/2');

        const load = hold(() => instance.setRoute('/item/2'));
        instance.hydrate(server.snapshot({ records: true }));
        release();
        await load;

        expect(instance.translations.en).toMatchObject({ 'item.id': 'new2' });
      });
    });
    it('fetches what a warm load fetched for other params again once the locale\'s `cache` window elapsed', async () => {
      vi.useFakeTimers();
      try {
        let version = 0;
        const item = vi.fn(async ({ params }: Loader.Props) => ({ id: `${params.id}@${version}` }));
        const instance = new i18n({ parser: valueParser, log, cache: 1000, loaders: [{ namespace: 'item', locale: 'en', routes: [/^\/item\/(?<id>\d+)$/], loader: item }] });

        await instance.loadTranslations('en', '/item/1');
        instance.invalidate('en');
        await instance.loadTranslations('en', '/item/2', { activate: false });

        version = 1;
        vi.advanceTimersByTime(10_000);
        await instance.setRoute('/item/2');

        expect(instance.translations.en).toEqual({ 'item.id': '2@1' });
        expect(item).toHaveBeenCalledTimes(3);
      } finally {
        vi.useRealTimers();
      }
    });
    it('activates a locale only through the load of the params its route asks for', async () => {
      const resolvers: Record<string, () => void> = {};
      const instance = new i18n({ parser, log, loaders: [itemLoader(resolvers, 'de')] });

      await instance.setRoute('/item/1');
      const first = instance.setLocale('de');
      const second = instance.setRoute('/item/2');

      resolvers['1']?.();
      await first;
      expect(instance.locale).toBeUndefined();

      resolvers['2']?.();
      await second;
      expect(instance.locale).toBe('de');
      expect(instance.translations.de).toEqual({ 'item.id': '2' });
    });
  });
  it('runs a params loader again for a route without params though its namespace arrived as plain data', async () => {
    const instance = new i18n({
      parser,
      log,
      loaders: [
        {
          namespace: 'item',
          locale: 'en',
          routes: [/^\/item$/, /^\/item\/(?<id>\d+)$/],
          loader: async ({ params }: Loader.Props) => (params.id ? { [`only${params.id}`]: params.id } : { list: 'All' }),
        },
      ],
    });

    await instance.loadTranslations('en', '/item/5');
    instance.hydrate({ translations: { en: { item: { static: 'Static' } } } });
    await instance.loadTranslations('en', '/item');

    expect(instance.translations.en).toEqual({ 'item.static': 'Static', 'item.list': 'All' });
  });
  it('keeps the part of a loader that cannot be handed on across a reconfiguration', async () => {
    const config = {
      parser,
      log,
      loaders: [
        // Identical content: neither loader is identifiable.
        { namespace: 'a', locale: 'en', routes: ['/a/1'], loader: async () => ({ first: 'First' }) },
        { namespace: 'a', locale: 'en', routes: ['/a/1'], loader: async () => ({ second: 'Second' }) },
        {
          namespace: 'a',
          locale: 'en',
          routes: [/^\/a\/(?<id>\d+)/],
          loader: async ({ params }: Loader.Props) => ({ [`only${params.id}`]: params.id }),
        },
      ],
    };
    const instance = new i18n(config);

    await instance.loadTranslations('en', '/a/1');
    await instance.loadConfig(config);
    await instance.loadTranslations('en', '/a/2');

    expect(instance.translations.en).toEqual({ 'a.first': 'First', 'a.second': 'Second', 'a.only2': '2' });
  });
  describe('what a loader delivered for params, across a reconfiguration', () => {
    const product = /^\/p\/(?<id>\d+)$/;
    let fail = false;
    let retired = false;
    const titles = async ({ params }: Loader.Props) => ({ [`title${params.id}`]: 'T', ...(retired ? {} : { [`retired${params.id}`]: 'X' }) });
    const reviews = async ({ params }: Loader.Props) => {
      if (fail) throw new Error('reviews');

      return { [`reviews${params.id}`]: 'R' };
    };
    const other = async () => ({ other: 'O' });
    // The loaders a reconfiguration reads are the ones the app already had, as
    // `{ ...config, … }` hands them over.
    const config = (reviewsRoutes: Loader.Route[]) => ({
      parser,
      log,
      loaders: [
        { namespace: 'product', locale: 'en', routes: [product], loader: titles },
        { namespace: 'product', locale: 'en', routes: reviewsRoutes, loader: reviews },
        { namespace: 'product', locale: 'en', routes: ['/other'], loader: other },
      ],
    });
    const cases = [
      // Identical content: neither loader is identifiable by its id.
      ['share their content', [product], [product]],
      // Each identifiable, under an id the new routes change.
      ['change their routes', [product, '/old'], [product, '/new']],
    ] as const;

    beforeEach(() => {
      fail = false;
      retired = true;
    });

    it.each(cases)('is replaced by new params when the loaders %s', async (_, before, after) => {
      const instance = new i18n(config([...before]));

      await instance.loadTranslations('en', '/p/1');
      await instance.loadConfig(config([...after]));
      await instance.setRoute('/p/2');

      expect(instance.translations.en).toEqual({ 'product.title2': 'T', 'product.reviews2': 'R' });
      expect(instance.snapshot({ records: true }).seeds).toBeUndefined();

      await instance.setRoute('/p/3');

      expect(instance.rawTranslations.en).toEqual({ product: { title3: 'T', reviews3: 'R' } });
    });
    it.each(cases)('is replaced by a refetch of the same params when the loaders %s', async (_, before, after) => {
      const instance = new i18n(config([...before]));

      retired = false;
      await instance.loadTranslations('en', '/p/1');
      await instance.loadConfig(config([...after]));

      retired = true;
      instance.invalidate('en');
      await instance.setRoute('/p/1');

      expect(instance.rawTranslations.en).toEqual({ product: { title1: 'T', reviews1: 'R' } });
    });
    it.each(cases)('stays shown through a warm load of other params when the loaders %s', async (_, before, after) => {
      const instance = new i18n(config([...before]));

      await instance.loadTranslations('en', '/p/1');
      await instance.loadConfig(config([...after]));
      await instance.loadTranslations('en', '/p/2', { activate: false });
      await instance.loadTranslations('en', '/other', { activate: false });

      expect(instance.translations.en).toEqual({ 'product.title1': 'T', 'product.reviews1': 'R', 'product.other': 'O' });
    });
    it('stays shown when its loader fails for the same params', async () => {
      const instance = new i18n(config([product, '/old']));

      await instance.loadTranslations('en', '/p/1');
      await instance.loadConfig(config([product, '/new']));
      fail = true;
      await instance.loadTranslations('en', '/p/1');

      expect(instance.translations.en).toEqual({ 'product.title1': 'T', 'product.reviews1': 'R' });
    });
    it('is replaced by new params across two reconfigurations', async () => {
      const instance = new i18n(config([product, '/a']));

      await instance.loadTranslations('en', '/p/1');
      await instance.loadConfig(config([product, '/b']));
      await instance.loadConfig(config([product, '/c']));
      await instance.setRoute('/p/2');

      expect(instance.rawTranslations.en).toEqual({ product: { title2: 'T', reviews2: 'R' } });
    });
  });
  it('keeps a sibling loader\'s part and data supplied without a loader when a loader\'s params change', async () => {
    const instance = new i18n({
      parser,
      log,
      loaders: [
        { namespace: 'article', locale: 'en', loader: async () => ({ shared: 'Shared' }) },
        {
          namespace: 'article',
          locale: 'en',
          routes: [/^\/article\/(?<articleId>\d+)/],
          loader: async ({ params }) => ({ [`only${params.articleId}`]: params.articleId }),
        },
      ],
    });

    await instance.loadTranslations('en', '/article/5');
    instance.addTranslations({ en: { article: { static: 'Static' } } });
    await instance.loadTranslations('en', '/article/6');

    expect(instance.translations.en).toEqual({ 'article.static': 'Static', 'article.shared': 'Shared', 'article.only6': '6' });
    expect(instance.rawTranslations.en).toEqual({ article: { static: 'Static', shared: 'Shared', only6: '6' } });
  });
  it('runs each route-scoped loader of a shared namespace on its own route', async () => {
    const instance = new i18n({
      parser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', routes: ['/'], loader: async () => ({ menu: { home: 'Home' } }) },
        { namespace: 'common', locale: 'en', routes: ['/about'], loader: async () => ({ menu: { about: 'About' } }) },
      ],
    });

    await instance.loadTranslations('en', '/');
    await instance.loadTranslations('en', '/about');

    expect(instance.translations.en).toEqual({ 'common.menu.home': 'Home', 'common.menu.about': 'About' });
  });
  it('refetches for a parameterized loader whose namespace arrived as plain data', async () => {
    const loader = vi.fn(async () => ({ title: 'Six' }));
    const instance = new i18n({
      parser,
      log,
      loaders: [{ namespace: 'article', locale: 'en', routes: [/^\/article\/(?<articleId>\d+)/], loader }],
    });

    instance.hydrate({ translations: { en: { article: { title: 'Five' } } } });
    await instance.loadTranslations('en', '/article/6');

    expect(loader).toHaveBeenCalledTimes(1);
    expect(instance.translations.en).toEqual({ 'article.title': 'Six' });
  });
  it('lets a loader run again once a plain hand-off is invalidated', async () => {
    const loader = vi.fn(async () => ({ greeting: 'Hello' }));
    const instance = new i18n({ parser, log, loaders: [{ namespace: 'common', locale: 'en', loader }] });

    instance.hydrate({ translations: { en: { common: { greeting: 'Hi' } } } });
    await instance.loadTranslations('en', '/');
    expect(loader).not.toHaveBeenCalled();

    instance.invalidate('en');
    await instance.loadTranslations('en', '/');
    expect(loader).toHaveBeenCalledTimes(1);
  });
  it('records no load for a loader that threw, so the next trigger retries it', async () => {
    const loader = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ greeting: 'Hello' });
    const instance = new i18n({
      parser,
      log: { level: 'error', logger: { error: () => {}, warn: () => {}, debug: () => {} } },
      loaders: [
        { namespace: 'common', locale: 'en', loader },
        { namespace: 'nav', locale: 'en', loader: async () => ({ home: 'Home' }) },
      ],
    });

    await instance.loadTranslations('en', '/');
    await instance.loadTranslations('en', '/other');

    expect(loader).toHaveBeenCalledTimes(2);
    expect(instance.translations.en).toEqual({ 'nav.home': 'Home', 'common.greeting': 'Hello' });
  });
  it('forwards a thrown loader value to the configured logger unwrapped', async () => {
    const errorSpy = vi.fn();
    const boom = new Error('loader boom');
    const instance = new i18n({
      parser,
      log: { level: 'error', logger: { error: errorSpy, warn: () => {}, debug: () => {} } },
      loaders: [
        { namespace: 'broken', locale: 'en', loader: async () => { throw boom; } },
      ],
    });

    await instance.loadTranslations('en', '/');

    expect(errorSpy).toHaveBeenCalledWith(
      "[i18n]: Failed to load translation. Verify your 'en' > 'broken' Loader.",
      boom,
    );
  });
  it('matches `routes` through a custom matcher object', async () => {
    const seen: string[] = [];
    const instance = new i18n({
      parser,
      log,
      loaders: [
        {
          namespace: 'common',
          locale: 'en',
          routes: [{ test: (route: string) => { seen.push(route); return route.startsWith('/products'); } }],
          loader: async () => ({ greeting: 'Hello' }),
        },
      ],
    });

    await instance.loadTranslations('en', '/about');
    expect(instance.translations['en']).toBeUndefined();

    await instance.loadTranslations('en', '/products/123');
    expect(instance.translations['en']['common.greeting']).toBe('Hello');
    // The matcher may be consulted more than once per load — it is given the
    // bare route path every time, never a full URL.
    expect(Array.from(new Set(seen))).toEqual(['/about', '/products/123']);
  });
  it('matches `routes` through a predicate', async () => {
    const seen: string[] = [];
    const instance = new i18n({
      parser,
      log,
      loaders: [
        {
          namespace: 'common',
          locale: 'en',
          routes: [(route: string) => { seen.push(route); return route.startsWith('/products'); }],
          loader: async () => ({ greeting: 'Hello' }),
        },
      ],
    });

    await instance.loadTranslations('en', '/about');
    expect(instance.translations['en']).toBeUndefined();

    await instance.loadTranslations('en', '/products/123');
    expect(instance.translations['en']['common.greeting']).toBe('Hello');
    expect(Array.from(new Set(seen))).toEqual(['/about', '/products/123']);
  });
  it('reports a non-string loader key without throwing', async () => {
    const errorSpy = vi.fn();
    const instance = new i18n();

    await expect(instance.loadConfig({
      parser,
      log: { level: 'error', logger: { error: errorSpy, warn: () => {}, debug: () => {} } },
      loaders: [
        { namespace: Symbol('common') as unknown as string, locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
      ],
    })).resolves.toBeUndefined();

    expect(errorSpy).not.toHaveBeenCalled();
  });
  it('reports a loader with a non-string key that throws, without throwing itself', async () => {
    const errorSpy = vi.fn();
    const boom = new Error('Not reachable');
    const instance = new i18n({
      parser,
      log: { level: 'error', logger: { error: errorSpy, warn: () => {}, debug: () => {} } },
      loaders: [{ namespace: Symbol('common') as unknown as string, locale: 'en', loader: async () => { throw boom; } }],
    });

    await expect(instance.loadTranslations('en', '/')).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalledWith('[i18n]: Failed to load translation. Verify your \'en\' > \'Symbol(common)\' Loader.', boom);
  });
  it('loads two loaders of one non-string key without throwing', async () => {
    const namespace = Symbol('common') as unknown as string;
    const instance = new i18n({
      parser,
      log,
      loaders: [
        { namespace, locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
        { namespace, locale: 'en', loader: async () => ({ farewell: 'Bye' }) },
      ],
    });

    await expect(instance.loadTranslations('en', '/')).resolves.toBeUndefined();

    expect(instance.locale).toBe('en');
  });
  it('snapshots and hydrates beside a non-string key that has not delivered, without throwing', async () => {
    const config = {
      parser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
        { namespace: Symbol('other') as unknown as string, locale: 'en', routes: ['/other'], loader: async () => ({ greeting: 'Other' }) },
      ],
    };
    const server = new i18n(config);

    await server.loadTranslations('en', '/');

    expect(server.snapshot()).toEqual({ en: { common: { greeting: 'Hello' } } });

    const client = new i18n({ ...config, loaders: [...config.loaders].reverse() });

    expect(() => client.hydrate({ locale: 'en', route: '/', translations: server.snapshot() })).not.toThrow();
    expect(client.locale).toBe('en');
  });
  it('drops a loader whose accessor throws and keeps the resolvable ones', async () => {
    const errorSpy = vi.fn();
    const boom = new Error('locale accessor');
    const instance = new i18n({
      parser,
      log: { level: 'error', logger: { error: errorSpy, warn: () => {}, debug: () => {} } },
      loaders: [
        { namespace: 'broken', get locale(): string { throw boom; }, loader: async () => ({ greeting: 'Ahoj' }) },
        { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
      ],
    });

    // A public read returns the resolvable subset instead of propagating.
    expect(instance.locales).toEqual(['en']);
    expect(errorSpy).toHaveBeenCalledWith('[i18n]: Skipping a loader that cannot be read.', boom);

    await instance.loadTranslations('en', '/');

    expect(instance.translations['en']['common.greeting']).toBe('Hello');
  });
  it('reports a loader key containing a `.` character but keeps the loader', async () => {
    const errorSpy = vi.fn();
    const instance = new i18n();

    await instance.loadConfig({
      parser,
      log: { level: 'error', logger: { error: errorSpy, warn: () => {}, debug: () => {} } },
      initLocale: 'en',
      loaders: [
        { namespace: 'common.nested', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
      ],
    });

    expect(errorSpy).toHaveBeenCalledWith("[i18n]: Invalid 'common.nested' loader namespace. It shouldn't include the '.' character.");
    // Report-only: the loader still ran and its data landed in the table.
    expect(read(instance.translations['en'], 'common.nested.greeting')).toBe('Hello');
  });
  it('does not throw when `t`/`l` are used before a config is loaded', () => {
    const instance = new i18n();

    expect(() => instance.t('common.key')).not.toThrow();
    expect(() => instance.l('en', 'common.key')).not.toThrow();
  });

  it.skipIf(!effectsRun)('leaves the `t` identity alone when a locale it does not read is written', async () => {
    const instance = new i18n({ parser: valueParser, log, fallbackLocale: 'en', translations: { en: { greeting: 'Hello' }, cs: { greeting: 'Ahoj' }, de: { greeting: 'Hallo' } } });

    await instance.loadTranslations('cs', '/');

    const { t, l } = instance;

    instance.addTranslations({ de: { farewell: 'Tschüss' } });

    expect(instance.t).toBe(t);
    expect(instance.l).not.toBe(l);

    instance.addTranslations({ en: { farewell: 'Bye' } });

    expect(instance.t).not.toBe(t);
    expect(instance.t('farewell')).toBe('Bye');
  });

  it('refreshes the `t`/`l` identity when the config, the tables or the locale change', async () => {
    const instance = new i18n({ parser: valueParser, log, initLocale: 'en' });

    const initialT = instance.t;
    const initialL = instance.l;

    instance.addTranslations({ en: { greeting: 'Hello' }, cs: { greeting: 'Ahoj' } });

    expect(instance.t).not.toBe(initialT);
    expect(instance.l).not.toBe(initialL);

    const loadedT = instance.t;

    await instance.setLocale('cs');

    expect(instance.t).not.toBe(loadedT);

    const localeT = instance.t;
    const localeL = instance.l;

    await instance.loadConfig({
      parser: { parse: (text: any, _params: any, _locale: any, key: string) => `[${text ?? key}]` },
      log,
    });

    expect(instance.t).not.toBe(localeT);
    expect(instance.l).not.toBe(localeL);
  });

  it.skipIf(!effectsRun)('gives a read nothing tracks the `t` and the `l` an effect holds', async () => {
    const instance = new i18n({ parser: valueParser, log, fallbackLocale: 'cs', translations: { en: { greeting: 'Hello' }, cs: { farewell: 'Nashle' } } });
    const held: unknown[][] = [];
    const stop = effect(() => { held.push([instance.t, instance.l]); });
    const steps: (() => void | Promise<unknown>)[] = [
      () => {},
      () => instance.loadTranslations('en', '/'),
      () => instance.addTranslations({ en: { greeting: 'Hi' } }),
      () => instance.addTranslations({ cs: { farewell: 'Ahoj' } }),
      () => instance.addTranslations({ de: { greeting: 'Hallo' } }),
      () => instance.setLocale('de'),
      () => instance.loadConfig({ parser: valueParser, log, translations: { de: { greeting: 'Servus' } } }),
    ];
    const read: unknown[][] = [];

    for (const step of steps) {
      await step();
      flushSync();

      const [t, l] = held.at(-1) ?? [];

      expect(instance.t).toBe(t);
      expect(instance.l).toBe(l);
      read.push([t, l]);
    }

    stop();

    // Whether each step kept `t` and `l`: the activation writes no table, and
    // the write to `de` reaches `t` only once `de` is active.
    expect(read.slice(1).map(([t, l], step) => [t === read[step][0], l === read[step][1]])).toEqual([
      [false, true], [false, false], [false, false], [true, false], [false, true], [false, false],
    ]);
  });

  it.skipIf(effectsRun)('shows every write of an instance created while a component renders on a server', async () => {
    // Its client compile reads `window` as it is imported.
    const { default: Created } = await import('../components/Created.svelte');
    let created: any;

    void render(Created, {
      props: {
        create: () => {
          created = new i18n({ parser: valueParser, log, translations: { en: { greeting: 'Hello' } } });
          created.addTranslations({ en: { farewell: 'Bye' } });
        },
      },
    }).body;

    expect(created.translations).toEqual({ en: { greeting: 'Hello', farewell: 'Bye' } });
    expect(created.rawTranslations).toEqual({ en: { greeting: 'Hello', farewell: 'Bye' } });

    await created.loadTranslations('en', '/');
    created.addTranslations({ en: { question: 'How?' } });

    expect(['greeting', 'farewell', 'question'].map((key) => created.t(key))).toEqual(['Hello', 'Bye', 'How?']);
    expect(created.snapshot()).toEqual({ en: { greeting: 'Hello', farewell: 'Bye', question: 'How?' } });
  });

  describe.skipIf(!effectsRun)('follows a locale whose first table the effect itself wrote', () => {
    it.each<[string, (instance: any, held: any) => unknown]>([
      ['t', (instance) => instance.t('greeting')],
      ['a destructured t', (_, { t }) => t('greeting')],
      ['l', (instance) => instance.l('cs', 'greeting')],
      ['a destructured l', (_, { l }) => l('cs', 'greeting')],
      ['translations', (instance) => instance.translations.cs.greeting],
    ])('through `%s`', async (_, read) => {
      const instance = new i18n({ parser: valueParser, log, fallbackLocale: 'cs', translations: { en: { farewell: 'Bye' } } });

      await instance.loadTranslations('en', '/');

      const { t, l } = instance;
      const seen: unknown[] = [];
      let written = false;
      const stop = effect(() => {
        if (!written) instance.addTranslations({ cs: { greeting: '1' } });

        written = true;
        seen.push(read(instance, { t, l }));
      });

      flushSync();
      instance.addTranslations({ cs: { greeting: '2' } });
      flushSync();
      stop();

      expect(seen.at(-1)).toBe('2');
    });
  });

  it.skipIf(!effectsRun)('follows the fallback an effect first wrote through a `t` destructured before any locale was active', async () => {
    const instance = new i18n({ parser: valueParser, log, fallbackLocale: 'cs', translations: { en: { farewell: 'Bye' } } });
    const { t } = instance;

    await instance.loadTranslations('en', '/');

    const seen: unknown[] = [];
    let written = false;
    const stop = effect(() => {
      if (!written) instance.addTranslations({ cs: { greeting: '1' } });

      written = true;
      seen.push(t('greeting'));
    });

    instance.addTranslations({ cs: { greeting: '2' } });
    flushSync();
    stop();

    expect(seen.at(-1)).toBe('2');
  });

  it.skipIf(!effectsRun).each<[string, (instance: any) => string]>([
    ['translations', (instance) => instance.translations.en.greeting],
    ['rawTranslations', (instance) => instance.rawTranslations.en.greeting],
    ['t', (instance) => instance.t('greeting')],
    ['l', (instance) => instance.l('en', 'greeting')],
  ])('keeps `%s` followed once the component that made the instance is gone', async (_, read) => {
    let instance: any;
    const unmount = root(() => {
      instance = new i18n({ parser: valueParser, log, translations: { en: { greeting: 'Hello' } } });
    });

    await instance.loadTranslations('en', '/');
    unmount();

    const seen: string[] = [];
    const stop = effect(() => { seen.push(read(instance)); });

    ['Hi', 'Hey'].forEach((greeting) => {
      instance.addTranslations({ en: { greeting } });
      flushSync();
    });
    stop();

    expect(seen).toEqual(['Hello', 'Hi', 'Hey']);
  });

  describe.skipIf(!effectsRun)('leaves alone the reaction that made the instance and writes it', () => {
    const readers: [string, (instance: any) => unknown][] = [
      ['t', (instance) => instance.t('greeting')],
      ['l', (instance) => instance.l('en', 'greeting')],
      ['translations', (instance) => instance.translations.en?.greeting],
      ['locales', (instance) => instance.locales.includes('en') && instance.l('en', 'greeting')],
    ];

    it.each(readers)('an effect that reads `%s` between its writes', async (name, read) => {
      const seen: unknown[] = [];
      let runs = 0;
      let delivered = 0;
      let instance: any;
      const stop = effect(() => {
        // A second run is the failure: it would make another instance.
        if ((runs += 1) > 1) return;

        instance = new i18n({ parser: valueParser, log, loaders: [{ locale: 'en', namespace: 'ns', loader: async () => ({ loaded: `${delivered += 1}` }) }] });
        read(instance);
        instance.addTranslations({ en: { greeting: 'Hello' } });
        seen.push(read(instance));
        instance.addTranslations({ en: { greeting: 'Hi' } });
        seen.push(read(instance));
        void instance.loadTranslations('en', '/');
        read(instance);
      });

      await vi.waitFor(() => expect(instance.translations.en).toMatchObject({ 'ns.loaded': '1' }));
      flushSync();
      stop();

      expect(seen.at(-1)).toBe(name === 't' ? '' : 'Hi');
      expect({ runs, delivered }).toEqual({ runs: 1, delivered: 1 });
    });

    it.each(readers.slice(1))('a derived that reads `%s`, whose instance an effect follows', (_, read) => {
      let made = 0;
      const holder = derived(() => {
        const instance = new i18n({ parser: valueParser, log, translations: { en: { greeting: 'Hello' } } });

        made += 1;
        read(instance);

        return instance;
      });
      const seen: unknown[] = [];
      const stop = effect(() => { seen.push(read(holder.current)); });

      holder.current.addTranslations({ en: { greeting: 'Hi' } });
      flushSync();
      stop();

      expect(seen).toEqual(['Hello', 'Hi']);
      expect(made).toBe(1);
    });
  });

  it.skipIf(!effectsRun)('gives a derived read outside an effect every later write', async () => {
    const instance = new i18n({ parser: valueParser, log, translations: { en: { greeting: 'Hello' }, de: { greeting: 'Hallo' } } });

    await instance.loadTranslations('de', '/');

    const read = derived(() => [instance.translations.de.greeting, instance.rawTranslations.de.greeting, instance.t('greeting'), instance.l('de', 'greeting')]);

    expect(read.current).toEqual(['Hallo', 'Hallo', 'Hallo', 'Hallo']);
    expect(instance.locales).toEqual(['en', 'de']);

    instance.addTranslations({ de: { greeting: 'Servus' }, fr: { greeting: 'Salut' } });

    expect(read.current).toEqual(['Servus', 'Servus', 'Servus', 'Servus']);
    expect(instance.locales).toEqual(['en', 'de', 'fr']);
  });

  it.skipIf(!collectGarbage)('keeps no replaced table alive where two locales fall back to each other', async () => {
    const instance = new i18n({ parser: valueParser, log, fallbackLocale: { en: ['de'], de: ['en'] }, translations: { en: { greeting: 'Hello' }, de: { greeting: 'Hallo' } } });
    const replaced: WeakRef<object>[] = [];

    for (let round = 0; round < 20; round += 1) {
      for (const locale of ['en', 'de']) {
        replaced.push(new WeakRef(instance.translations[locale]));
        instance.addTranslations({ [locale]: { greeting: `${round}` } });
        await instance.loadTranslations(locale, '/');
        void instance.t;
      }
    }

    await collectGarbage?.();

    // The last few may still be on the stack or in a pending reaction.
    expect(replaced.filter((table) => table.deref()).length).toBeLessThan(6);
  });

  it('keeps destructured `t`/`l` translating against live state', async () => {
    const instance = new i18n({ parser: valueParser, log, initLocale: 'en' });

    // Snapshotted before any data exists: the reads happen when it is CALLED,
    // so it must keep up with everything that lands afterwards.
    const { t, l } = instance;

    instance.addTranslations({ en: { greeting: 'Hello' }, cs: { greeting: 'Ahoj' } });
    await instance.setLocale('en');

    expect(t('greeting')).toBe('Hello');
    expect(l('cs', 'greeting')).toBe('Ahoj');

    await instance.setLocale('cs');

    expect(t('greeting')).toBe('Ahoj');
  });

  describe.skipIf(!effectsRun)('re-runs a destructured `l` reader once the table of its locale arrives', () => {
    it.each([
      ['the key', {}, 'greeting'],
      ['the fallback', { fallbackLocale: 'en' }, 'Hello'],
    ])('after it read %s', async (_, options, before) => {
      const instance = new i18n({ parser: valueParser, log, ...options, translations: { en: { greeting: 'Hello' } } });

      await instance.loadTranslations('en', '/');

      const { l } = instance;
      const seen: string[] = [];
      const stop = effect(() => { seen.push(l('de', 'greeting')); });

      instance.addTranslations({ de: { greeting: 'Hallo' } });
      flushSync();
      stop();

      expect(seen).toEqual([before, 'Hallo']);
    });
  });

  // A custom `preprocess` may hand back the object it returned before, changed
  // in place: a table that keeps its identity still changes what `t` returns.
  describe.skipIf(!effectsRun)('re-runs `t` readers when a custom `preprocess` hands back its previous output, changed', () => {
    it('as a `cache: false` loader delivers again', async () => {
      const output: Record<string, string> = {};
      let delivered = 0;
      const instance = new i18n({
        parser: valueParser,
        log,
        preprocess: (input: any) => Object.assign(output, { 'c.hi': input.c.hi }),
        loaders: [{ namespace: 'c', locale: 'en', cache: false, loader: async () => ({ hi: `Hi ${delivered += 1}` }) }],
      });

      await instance.loadTranslations('en', '/');

      const seen: string[] = [];
      const stop = effect(() => { seen.push(instance.t('c.hi')); });

      await instance.loadTranslations('en', '/');
      flushSync();
      await instance.loadTranslations('en', '/');
      flushSync();
      stop();

      expect(seen).toEqual(['Hi 1', 'Hi 2', 'Hi 3']);
    });
    it('as another locale\'s write lands in the object two re-delivered tables share', async () => {
      const output: Record<string, any> = {};
      const instance = new i18n({
        parser: valueParser,
        log,
        preprocess: (input: any) => Object.assign(output, input),
        loaders: ['en', 'de'].map((locale) => ({ locale, namespace: 'ns', cache: false, loader: async () => ({ k: `${locale}-k` }) })),
      });

      // A second delivery replaces the first: each table is then the object
      // `preprocess` handed back, one for both locales.
      await instance.setRoute('/');
      await instance.setLocale('de');
      await instance.setLocale('de');
      await instance.loadTranslations('en', '/', { activate: false });
      await instance.loadTranslations('en', '/', { activate: false });

      expect(instance.translations.en).toBe(instance.translations.de);

      const seen: string[] = [];
      const stop = effect(() => { seen.push(instance.t('x')); });

      instance.addTranslations({ en: { x: 'X' } });
      flushSync();
      stop();

      expect(instance.t('x')).toBe('X');
      expect(seen.at(-1)).toBe('X');
    });
  });
});

describe('i18n locale keys', () => {
  it('`addTranslations` normalizes the locale key so `t` reaches the data', async () => {
    const instance = new i18n({ parser: valueParser, log, initLocale: 'EN', translations: { EN: { greeting: 'Hello' } } });

    await instance.loadTranslations('EN');

    expect(instance.locale).toBe('en');
    expect(Object.keys(instance.translations)).toEqual(['en']);
    expect(instance.t('greeting')).toBe('Hello');
  });

  it('`addTranslations` merges spellings that normalize to the same locale', () => {
    const instance = new i18n({ parser: valueParser, log });

    instance.addTranslations({ EN: { greeting: 'Hello' }, en: { farewell: 'Bye' } });

    expect(instance.rawTranslations).toStrictEqual({ en: { greeting: 'Hello', farewell: 'Bye' } });
  });

  it('`l` reaches the table through a non-canonical locale', () => {
    const instance = new i18n({ parser: valueParser, log, translations: { en: { greeting: 'Hello' } } });

    expect(instance.l('EN', 'greeting')).toBe('Hello');
  });

  it('a non-canonical `config.translations` key seeds the table its loader merges into', async () => {
    let calls = 0;
    const instance = new i18n({
      parser: valueParser,
      log,
      translations: { EN: { common: { greeting: 'Hello' } } },
      loaders: [{ namespace: 'common', locale: 'en', loader: async () => { calls += 1; return { farewell: 'Bye' }; } }],
    });

    await instance.loadTranslations('en');

    expect(calls).toBe(1);
    expect(instance.translations).toEqual({ en: { 'common.greeting': 'Hello', 'common.farewell': 'Bye' } });
  });

  it('`snapshot` carries data added under a non-canonical locale', async () => {
    const instance = new i18n({ parser: valueParser, log, translations: { EN: { common: { greeting: 'Hello' } } } });

    await instance.loadTranslations('EN');

    expect(instance.snapshot()).toEqual({ en: { common: { greeting: 'Hello' } } });
  });
});

describe('i18n sanitizeLocales config', () => {
  it('`false` keeps every locale exactly as it was authored', async () => {
    const instance = new i18n({
      parser: valueParser,
      log,
      sanitizeLocales: false,
      initLocale: 'CS',
      translations: { CS: { greeting: 'Ahoj' } },
    });

    await instance.loadTranslations('CS');

    expect(instance.locale).toBe('CS');
    expect(instance.locales).toEqual(['CS']);
    expect(Object.keys(instance.translations)).toEqual(['CS']);
    expect(instance.t('greeting')).toBe('Ahoj');
    expect(instance.l('CS', 'greeting')).toBe('Ahoj');
  });

  it('`false` keeps spellings of one locale apart', () => {
    const instance = new i18n({ parser: valueParser, log, sanitizeLocales: false });

    instance.addTranslations({ CS: { greeting: 'Ahoj' }, cs: { farewell: 'Ahoj' } });

    expect(instance.rawTranslations).toStrictEqual({ CS: { greeting: 'Ahoj' }, cs: { farewell: 'Ahoj' } });
  });

  it('a custom transform keys loaders, tables and the active locale', async () => {
    let calls = 0;
    const instance = new i18n({
      parser: valueParser,
      log,
      sanitizeLocales: (locale) => locale.toUpperCase(),
      loaders: [{ namespace: 'common', locale: 'en', loader: async () => { calls += 1; return { greeting: 'Hello' }; } }],
    });

    await instance.loadTranslations('en');

    expect(calls).toBe(1);
    expect(instance.locale).toBe('EN');
    expect(instance.locales).toEqual(['EN']);
    expect(Object.keys(instance.translations)).toEqual(['EN']);
    expect(instance.t('common.greeting')).toBe('Hello');

    // The bookkeeping is keyed through the same transform, so an authored
    // locale reaches the entry the load created.
    instance.invalidate('en');
    await instance.loadTranslations('EN');

    expect(calls).toBe(2);
  });

  it('normalizes `initLocale` and `fallbackLocale` the way the INCOMING config asks', async () => {
    // They are normalized before the config is applied, so they must not be
    // read through the strategy the instance is still configured with.
    const instance = new i18n();

    await instance.loadConfig({
      parser: valueParser,
      log,
      sanitizeLocales: false,
      initLocale: 'EN',
      fallbackLocale: 'CS',
      translations: { CS: { greeting: 'Ahoj' }, EN: { farewell: 'Ahoj' } },
    });

    expect(instance.locale).toBe('EN');
    expect(instance.t('greeting')).toBe('Ahoj');
  });

  it('a throwing transform falls back to the locale as authored', async () => {
    const instance = new i18n({
      parser: valueParser,
      log,
      sanitizeLocales: () => { throw new Error('nope'); },
      translations: { en: { greeting: 'Hello' } },
    });

    await expect(instance.loadTranslations('en')).resolves.toBeUndefined();

    expect(instance.locale).toBe('en');
    expect(instance.t('greeting')).toBe('Hello');
  });

  it.each([
    ['the default sanitizer', { loaders, translations: { 'zh-hans': { greeting: 'Nǐ hǎo' } } }],
    ['`false`', { sanitizeLocales: false, loaders: [{ namespace: 'common', locale: 'EN', loader: async () => ({}) }], translations: { CS: {} } }],
    ['a custom transform', { sanitizeLocales: (locale: string) => locale.toUpperCase(), loaders: [{ namespace: 'common', locale: ['en', 'cs'], loader: async () => ({}) }] }],
    ['a deprecated `key`', { loaders: [{ key: 'common', locale: 'de', loader: async () => ({}) }] }],
    ['a locale in loaders and translations both', { loaders: [{ namespace: 'common', locale: 'en', loader: async () => ({}) }], translations: { EN: {}, cs: {} } }],
    ['translations only', { translations: { en: { greeting: 'Hello' } } }],
    ['no locale at all', { initLocale: 'en', fallbackLocale: 'cs' }],
    ['a `defaultLocale` alone', { defaultLocale: 'en' }],
  ] as [string, Config.T][])('derives the locales of a config as the instance does, with %s', (_, config) => {
    expect(configLocales(config, resolveLoaders(config.loaders, config.sanitizeLocales))).toEqual(new i18n({ ...config, parser, log }).locales);
  });
});

describe('i18n basePath config', () => {
  const basePathConfig = (props: Loader.Props[]): Config.T => ({
    parser: valueParser,
    log,
    basePath: '/repo',
    loaders: [
      { namespace: 'common', locale: 'en', loader: async (input) => { props.push(input); return { a: 'A' }; } },
      { namespace: 'about', locale: 'en', routes: ['/about'], loader: async (input) => { props.push(input); return { b: 'B' }; } },
      { namespace: 'article', locale: 'en', routes: [/^\/article\/(?<id>\d+)$/], loader: async (input) => { props.push(input); return { title: `T${input.params.id}` }; } },
    ],
  });

  it('matches and hands a loader the route of `setRoute()` without it', async () => {
    const props: Loader.Props[] = [];
    const instance = new i18n(basePathConfig(props));

    await instance.setLocale('en');
    await instance.setRoute('/repo/about');

    expect(props.map(({ route }) => route)).toEqual(['/about', '/about']);
    expect(instance.t('about.b')).toBe('B');
    expect(instance.snapshot({ records: true }).route).toBe('/about');
  });

  it('captures params off the route of `loadTranslations()` without it', async () => {
    const props: Loader.Props[] = [];
    const instance = new i18n(basePathConfig(props));

    await instance.loadTranslations('en', '/repo/article/5');
    await instance.loadTranslations('en', '/repo/article/6');

    expect(props.filter(({ namespace }) => namespace === 'article').map(({ params }) => params)).toEqual([{ id: '5' }, { id: '6' }]);
    expect(instance.t('article.title')).toBe('T6');
  });

  it('strips the route of a warm load', async () => {
    const props: Loader.Props[] = [];
    const instance = new i18n(basePathConfig(props));

    await instance.loadTranslations('en', '/repo/about', { activate: false });

    expect(props.map(({ route }) => route)).toEqual(['/about', '/about']);
  });

  it('loads a namespace for the stored route, which is stripped already', async () => {
    const props: Loader.Props[] = [];
    const instance = new i18n(basePathConfig(props));

    await instance.loadTranslations('en', '/repo/article/7');
    props.length = 0;
    instance.invalidate('en', 'article');
    await instance.loadNamespace('article');

    expect(props.map(({ route, params }) => [route, params])).toEqual([['/article/7', { id: '7' }]]);
  });

  it('strips a route only once, so a hand-off keeps the route it carries', async () => {
    const seen: string[] = [];
    const config = (): Config.T => ({
      parser: valueParser,
      log,
      basePath: '/repo',
      loaders: [{ namespace: 'x', locale: 'en', routes: ['/repo/x'], loader: async ({ route }) => { seen.push(route); return { k: 'v' }; } }],
    });
    const server = new i18n(config());

    await server.loadTranslations('en', '/repo/repo/x');

    const envelope = server.snapshot({ records: true });
    const client = new i18n(config());

    client.hydrate(envelope);
    await client.loadTranslations('en', '/repo/repo/x');

    expect(envelope.route).toBe('/repo/x');
    expect(client.snapshot({ records: true }).route).toBe('/repo/x');
    expect(seen).toEqual(['/repo/x']);
  });

  it('keeps the stored route across a reconfiguration', async () => {
    const instance = new i18n(basePathConfig([]));

    await instance.loadTranslations('en', '/repo/about');
    await instance.loadConfig({ ...basePathConfig([]), basePath: '/other' });

    expect(instance.snapshot({ records: true }).route).toBe('/about');
  });

  it('puts back the stripped route when a route change is rejected', async () => {
    const redirect: unknown = { status: 307, location: '/login' };
    const instance = new i18n({
      parser: valueParser,
      log,
      basePath: '/repo',
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ a: 'A' }) },
        { namespace: 'private', locale: 'en', routes: ['/private'], loader: async () => { throw redirect; } },
      ],
    });

    await instance.loadTranslations('en', '/repo/about');
    await expect(instance.setRoute('/repo/private')).rejects.toBe(redirect);

    expect(instance.snapshot({ records: true }).route).toBe('/about');
  });

  it('holds a `cache: false` loader back for the prefixed route of the page a hand-off named', async () => {
    let calls = 0;
    const config = (): Config.T => ({
      parser: valueParser,
      log,
      basePath: '/repo',
      loaders: [{ namespace: 'q', locale: 'en', cache: false, routes: ['/about'], loader: async () => { calls += 1; return { a: 'A' }; } }],
    });
    const server = new i18n(config());

    await server.loadTranslations('en', '/repo/about');

    const client = new i18n(config());

    client.hydrate(server.snapshot({ records: true }));
    calls = 0;
    await client.loadTranslations('en', '/repo/about');

    expect(calls).toBe(0);
  });
});

describe('i18n extensions', () => {
  it('constructs the plain instance when no extensions are configured', () => {
    // Assignability doubles as the type-level assertion: without extensions
    // the construction-time type stays the instance type.
    const instance: I18n = new i18n({ parser, log });

    expect(instance).toBeInstanceOf(i18n);
  });
  it('pipes the instance through the extensions left to right', () => {
    const order: string[] = [];
    const instance = new i18n({
      parser,
      log,
      extensions: [
        (input: I18n) => { order.push('first'); return Object.assign(input, { first: true as const }); },
        (input: I18n & { first: true }) => { order.push('second'); return Object.assign(input, { second: true as const }); },
      ],
    });

    expect(order).toEqual(['first', 'second']);
    // Property accesses double as type-level assertions: the construction-time
    // type is the instance folded through the extension tuple.
    expect(instance.first).toBe(true);
    expect(instance.second).toBe(true);
    expect(instance).toBeInstanceOf(i18n);
  });
  it('an augmenting extension keeps the instance surface intact', () => {
    // Synchronous translations + `initLocale` activate the locale within the
    // constructor, so `t` resolves right after construction.
    const instance = new i18n({
      parser,
      log,
      initLocale: 'en',
      translations: { en: { 'common.key': 'value' } },
      extensions: [(input: I18n) => Object.assign(input, { flag: true as const })],
    });

    expect(instance.flag).toBe(true);
    // The no-op test parser returns the key, so `t` resolving proves the
    // reactive surface survived the pipe.
    expect(instance.t('common.key')).toBe('common.key');
  });
  it('a transforming extension replaces the constructed surface', () => {
    const instance = new i18n({
      parser,
      log,
      initLocale: 'en',
      translations: { en: { 'common.key': 'value' } },
      extensions: [(input: I18n) => ({ translate: input.t, instance: input })],
    });

    expect(instance).not.toBeInstanceOf(i18n);
    expect(instance.instance).toBeInstanceOf(i18n);

    // Bound fields survive being carried off the instance by a transform.
    const { translate } = instance;
    expect(translate('common.key')).toBe('common.key');
  });
  it('extensions receive an already configured instance', () => {
    let seenLocales: string[] = [];

    void new i18n({
      parser,
      log,
      loaders,
      extensions: [(input: I18n) => {
        seenLocales = input.locales;
        return input;
      }],
    });

    expect(seenLocales).toContain('en');
  });
  it('`loadConfig` ignores `extensions` — the pipe is construction-only', async () => {
    const calls = vi.fn();
    const instance = new i18n();

    await instance.loadConfig({
      parser,
      log,
      initLocale: 'en',
      translations: { en: { 'common.key': 'value' } },
      extensions: [(input: I18n) => { calls(); return input; }],
    });

    expect(calls).not.toHaveBeenCalled();
    expect(instance.t('common.key')).toBe('common.key');
  });
  it('a configured extension erases the constructed type parameters', () => {
    // `Config.T['extensions']` types every element `(input: any) => any`, so an
    // extension that annotates neither side collapses the construction: the
    // pipe reports what the extension's TYPE says, and that type says `any`.
    const erased = new i18n({ parser, log, initLocale: 'en', fallbackLocale: 'de', extensions: [(input) => input] });

    expectTypeOf(erased).toBeAny();

    // An extension annotated with the bare instance type hands the bare
    // instance back: the locale union the config spelled - and any schema - is
    // gone.
    const widened = new i18n({ parser, log, initLocale: 'en', fallbackLocale: 'de', extensions: [(input: I18n) => input] });

    expectTypeOf(widened).toEqualTypeOf<I18n>();
    expectTypeOf(widened.locale).toEqualTypeOf<Config.LocaleInput<string> | undefined>();
    expectTypeOf(widened.locale).not.toEqualTypeOf<'en' | 'de' | (string & {}) | undefined>();

    expect(widened).toBeInstanceOf(i18n);
  });
  it('an `Operator`-typed extension threads the constructed surface through the pipe', () => {
    interface WithFirst extends Extension.Operator {
      readonly output: this['input'] & { first: true };
    }
    interface WithSecond extends Extension.Operator {
      readonly output: this['input'] & { second: true };
    }

    const withFirst: Extension.Generic<WithFirst> = (input: I18n) => Object.assign(input, { first: true as const });
    const withSecond: Extension.Generic<WithSecond> = (input: I18n) => Object.assign(input, { second: true as const });

    type Schema = { 'common.key': { count: number } };

    const instance = new i18n({
      parser,
      log,
      initLocale: 'en',
      fallbackLocale: 'de',
      schema: {} as Schema,
      translations: { en: { 'common.key': 'value' } },
      extensions: [withFirst, withSecond],
    });

    // Both operators applied, in order, to the surface each was handed.
    expect(instance.first).toBe(true);
    expect(instance.second).toBe(true);
    expect(instance).toBeInstanceOf(i18n);

    // The instance the operators were folded over survives whole: the locale
    // union the config spelled and the schema that narrows `t` are both intact.
    expectTypeOf(instance.locale).toEqualTypeOf<'en' | 'de' | (string & {}) | undefined>();
    expect(instance.t('common.key', { count: 1 })).toBe('common.key');
    // @ts-expect-error the schema still closes the key set behind the pipe
    instance.t('common.missing');
  });
});

describe('i18n loading concurrency', () => {
  it('concurrent identical load triggers share one in-flight load', async () => {
    let calls = 0;
    const instance = new i18n({
      parser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => { calls += 1; return { greeting: 'Hello' }; } },
      ],
    });

    const first = instance.loadTranslations('en', '/');
    const second = instance.loadTranslations('en', '/');
    const third = instance.setLocale('en');

    // Duplicates must resolve with the load already in flight, not a new one.
    expect(second).toBe(first);
    expect(third).toBe(first);

    await first;

    expect(calls).toBe(1);
  });

  it('does not share a load in flight with a trigger from another route', async () => {
    const routes: string[] = [];
    const instance = new i18n({
      parser,
      loaders: [{ namespace: 'common', locale: 'en', loader: async ({ route }: Loader.Props) => { routes.push(route); return { at: route }; } }],
    });

    const first = instance.loadTranslations('en', '/a', { activate: false });
    const second = instance.loadTranslations('en', '/b', { activate: false });

    expect(second).not.toBe(first);

    await Promise.all([first, second]);

    expect(routes).toEqual(['/a', '/b']);
  });

  it.each([
    ['a warm load', 'before', { activate: false }],
    ['a warm load', 'after', { activate: false }],
    ['an activating load', 'before', {}],
    ['an activating load', 'after', {}],
  ])('settles a load whose loader awaits %s of another route %s its first `await`', async (_, when, options) => {
    const routes: string[] = [];
    const instance: I18n = new i18n({
      parser,
      loaders: [{
        namespace: 'common',
        locale: 'en',
        // A SvelteKit remote query that redirects awaits the navigation it
        // causes, whose load selects this loader again.
        loader: async ({ route }: Loader.Props) => {
          routes.push(route);

          if (when === 'after') await Promise.resolve();
          if (route === '/account') await instance.loadTranslations('en', '/account/login', options);

          return { at: route };
        },
      }],
    });

    const load = instance.loadTranslations('en', '/account');
    const outcome = await Promise.race([load.then(() => 'settled'), new Promise((resolve) => { setTimeout(resolve, 500, 'hangs'); })]);

    expect(outcome).toBe('settled');
    expect(routes).toEqual(['/account', '/account/login']);
    expect(instance.loading).toBe(false);
  });

  it('activates the most recently requested locale when loads resolve out of order', async () => {
    const gates: Record<string, () => void> = {};
    const blockUntilOpened = (locale: string) => new Promise<void>((resolve) => { gates[locale] = resolve; });

    const instance = new i18n({
      parser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => { await blockUntilOpened('en'); return { greeting: 'Hello' }; } },
        { namespace: 'common', locale: 'cs', loader: async () => { await blockUntilOpened('cs'); return { greeting: 'Ahoj' }; } },
      ],
    });

    await instance.setRoute('/');

    const first = instance.setLocale('en');
    const second = instance.setLocale('cs');

    // The superseded 'en' load resolves AFTER the current 'cs' one.
    gates.cs();
    await second;
    expect(instance.locale).toBe('cs');

    gates.en();
    await first;

    expect(instance.locale).toBe('cs');
  });

  it('never shows a locale a later request superseded, and switches the locale and its tables together', async () => {
    const gates: Record<string, () => void> = {};
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: ['en', 'cs', 'de'].map((locale) => ({
        namespace: 'common',
        locale,
        loader: async () => {
          if (locale !== 'en') await new Promise<void>((resolve) => { gates[locale] = resolve; });

          return { greeting: `Hello ${locale}` };
        },
      })),
    });

    await instance.loadTranslations('en', '/');

    // Every state an effect saw, each once: the tables the superseded switch
    // lands re-run it.
    const shown: string[] = [];
    const stop = effect(() => {
      const state = `${instance.locale}: ${instance.t('common.greeting')}`;

      if (state !== shown.at(-1)) shown.push(state);
    });
    const toCs = instance.setLocale('cs');
    const toDe = instance.setLocale('de');

    await vi.waitFor(() => expect(Object.keys(gates)).toEqual(['cs', 'de']));

    // The superseded switch settles first: it lands its tables, and shows nothing.
    gates.cs();
    await toCs;
    flushSync();
    expect(instance.locale).toBe('en');
    expect(instance.t('common.greeting')).toBe('Hello en');
    expect(instance.translations.cs).toEqual({ 'common.greeting': 'Hello cs' });

    gates.de();
    await toDe;
    flushSync();
    expect(instance.locale).toBe('de');
    expect(instance.t('common.greeting')).toBe('Hello de');
    stop();

    if (effectsRun) expect(shown).toEqual(['en: Hello en', 'de: Hello de']);
  });

  it('switches to a locale one of whose loaders fails soft, showing the rest', async () => {
    const errors: unknown[][] = [];
    const down = new Error('down');
    const extra = vi.fn(async () => { throw down; });
    const instance = new i18n({
      parser: valueParser,
      log: { level: 'error', logger: { error: (...args: unknown[]) => { errors.push(args); }, warn: () => {}, debug: () => {} } },
      loaders: [
        { namespace: 'common', locale: ['en', 'cs'], loader: async ({ locale }: Loader.Props) => ({ greeting: `Hello ${locale}` }) },
        { namespace: 'extra', locale: 'cs', loader: extra },
      ],
    });

    await instance.loadTranslations('en', '/');
    await instance.setLocale('cs');

    expect(instance.locale).toBe('cs');
    expect(instance.t('common.greeting')).toBe('Hello cs');
    expect(instance.t('extra.title')).toBe('extra.title');
    expect(extra).toHaveBeenCalledTimes(1);
    expect(errors.filter(([message]) => typeof message === 'string' && message.includes("Verify your 'cs' > 'extra' Loader"))).toEqual([["[i18n]: Failed to load translation. Verify your 'cs' > 'extra' Loader.", down]]);
  });

  it('an unknown requested locale does not block activation of a completed load', async () => {
    const gates: Record<string, () => void> = {};
    const instance = new i18n({
      parser,
      log,
      loaders: [
        {
          namespace: 'common',
          locale: 'en',
          loader: async () => {
            await new Promise<void>((resolve) => { gates.en = resolve; });
            return { greeting: 'Hello' };
          },
        },
      ],
    });

    const first = instance.loadTranslations('en', '/');
    // 'xx' matches no loader and no fallback, so it resolves to no known
    // locale — a request that supersedes nothing.
    const second = instance.setLocale('xx');

    gates.en();
    await Promise.all([first, second]);

    expect(instance.locale).toBe('en');
  });

  it('does not let a request for a locale nothing serves supersede the one before it', async () => {
    const gates: Record<string, () => void> = {};
    const blockUntilOpened = (locale: string) => new Promise<void>((resolve) => { gates[locale] = resolve; });
    const instance = new i18n({
      parser,
      log,
      loaders: [
        { namespace: 'common', locale: 'de', loader: async () => { await blockUntilOpened('de'); return { greeting: 'Hallo' }; } },
        { namespace: 'common', locale: 'fr', loader: async () => { await blockUntilOpened('fr'); return { greeting: 'Salut' }; } },
      ],
    });

    await instance.setRoute('/');
    const earlier = instance.setLocale('de');
    const later = instance.setLocale('fr');
    await instance.setLocale('xx');

    gates.fr();
    await later;
    gates.de();
    await earlier;

    expect(instance.locale).toBe('fr');
  });

  it('does not mark a loader as loaded because of a similarly named sibling key', async () => {
    // 'navbar' data must never satisfy the 'nav' loader — a failed 'nav' load
    // has to retry on the next navigation.
    let attempts = 0;
    const instance = new i18n({
      parser: valueParser,
      log: { level: 'error', logger: { error: () => {}, warn: () => {}, debug: () => {} } },
      loaders: [
        { namespace: 'navbar', locale: 'en', loader: async () => ({ title: 'Navbar' }) },
        {
          namespace: 'nav',
          locale: 'en',
          loader: async () => {
            attempts += 1;
            if (attempts === 1) throw new Error('nav boom');
            return { items: 'Items' };
          },
        },
      ],
    });

    await instance.loadTranslations('en', '/');
    await instance.loadTranslations('en', '/other');

    expect(attempts).toBe(2);
    expect(instance.t('nav.items')).toBe('Items');
  });
});

describe('i18n fetches shared per loader', () => {
  class Redirect {
    constructor(public status: number, public location: string) {}
  }

  const macrotask = () => new Promise((resolve) => { setTimeout(resolve); });

  const setup = (options: { cache?: false; error?: (message: string) => void } = {}) => {
    const calls: string[] = [];
    const common = held();
    const editor = held();
    const instance = new i18n({
      parser: valueParser,
      log: { level: 'error', logger: { error: options.error ?? (() => {}), warn: () => {}, debug: () => {} } },
      loaders: [
        { namespace: 'common', locale: 'en', loader: () => { calls.push('common'); return common.loader(); } },
        { namespace: 'editor', locale: 'en', routes: ['/edit'], ...(options.cache === false ? { cache: false as const } : {}), loader: () => { calls.push('editor'); return editor.loader(); } },
      ],
    });

    return { calls, common, editor, instance };
  };

  it('fetches a namespace once for a route load and `loadNamespace()` from that route', async () => {
    const { calls, common, editor, instance } = setup();

    const home = instance.loadTranslations('en', '/');
    common.calls[0].resolve({ ok: 'yes' });
    await home;

    const route = instance.setRoute('/edit');
    const namespace = instance.loadNamespace('editor');

    editor.calls.forEach(({ resolve }) => resolve({ title: 'Editor' }));
    await Promise.all([route, namespace]);

    expect(calls).toEqual(['common', 'editor']);
    expect(instance.translations.en).toEqual({ 'common.ok': 'yes', 'editor.title': 'Editor' });
  });

  it('fetches a namespace once for `loadNamespace()` and a route load after it', async () => {
    const { calls, common, editor, instance } = setup();

    const first = instance.loadTranslations('en', '/edit');
    common.calls[0].resolve({ ok: 'yes' });
    editor.calls[0].resolve({ title: 'Editor' });
    await first;
    instance.invalidate('en', 'editor');

    const namespace = instance.loadNamespace('editor');
    const route = instance.setRoute('/edit');

    editor.calls.slice(1).forEach(({ resolve }) => resolve({ title: 'Fresh' }));
    await Promise.all([route, namespace]);

    expect(calls).toEqual(['common', 'editor', 'editor']);
    expect(instance.translations.en).toEqual({ 'common.ok': 'yes', 'editor.title': 'Fresh' });
  });

  it('joins what a load severed in part still fetches, and fetches only the severed part', async () => {
    const { calls, common, editor, instance } = setup();

    const first = instance.loadTranslations('en', '/edit');
    instance.invalidate('en', 'editor');
    const second = instance.loadTranslations('en', '/edit');

    expect(calls).toEqual(['common', 'editor', 'editor']);

    common.calls[0].resolve({ ok: 'yes' });
    editor.calls[0].resolve({ title: 'Stale' });
    editor.calls[1].resolve({ title: 'Fresh' });
    await Promise.all([first, second]);

    expect(calls).toEqual(['common', 'editor', 'editor']);
    expect(instance.translations.en).toEqual({ 'common.ok': 'yes', 'editor.title': 'Fresh' });
    expect(instance.locale).toBe('en');
  });

  it('severs a shared fetch for every load waiting on it', async () => {
    const { calls, common, editor, instance } = setup();

    const home = instance.loadTranslations('en', '/');
    common.calls[0].resolve({ ok: 'yes' });
    await home;

    const route = instance.setRoute('/edit');
    const namespace = instance.loadNamespace('editor');

    instance.invalidate('en', 'editor');
    editor.calls[0].resolve({ title: 'Stale' });
    await namespace;

    expect(instance.translations.en).toEqual({ 'common.ok': 'yes' });

    await macrotask();
    editor.calls[1].resolve({ title: 'Fresh' });
    await route;

    expect(calls).toEqual(['common', 'editor', 'editor']);
    expect(instance.translations.en).toEqual({ 'common.ok': 'yes', 'editor.title': 'Fresh' });
  });

  it('raises `loading` once an activating trigger joins a warm fetch', async () => {
    const { common, editor, instance } = setup();

    const first = instance.loadTranslations('en', '/edit');
    common.calls[0].resolve({ ok: 'yes' });
    editor.calls[0].resolve({ title: 'Editor' });
    await first;
    instance.invalidate('en', 'editor');

    const warm = instance.loadNamespace('editor');

    expect(instance.loading).toBe(false);

    const route = instance.setRoute('/edit');

    expect(editor.loader).toHaveBeenCalledTimes(2);
    expect(instance.loading).toBe(true);

    editor.calls[1].resolve({ title: 'Fresh' });
    await Promise.all([warm, route]);

    expect(instance.loading).toBe(false);
  });

  it('neither recurses nor hangs when a loader starts a load of its own route before its first `await`', async () => {
    const calls: string[] = [];
    let nested: Promise<void> | undefined;
    const instance: I18n = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ ok: 'yes' }) },
        {
          namespace: 'editor',
          locale: 'en',
          routes: ['/edit'],
          loader: async () => {
            calls.push('editor');
            nested ??= instance.loadNamespace('editor', 'en');
            return { title: 'Editor' };
          },
        },
      ],
    });

    await instance.loadTranslations('en', '/edit');
    await nested;

    expect(calls).toEqual(['editor']);
    expect(instance.t('editor.title')).toBe('Editor');
  });

  it('shares no fetch that failed soft', async () => {
    const { calls, common, editor, instance } = setup();

    const first = instance.loadTranslations('en', '/edit');
    editor.calls[0].reject(new Error('unavailable'));
    await macrotask();

    const namespace = instance.loadNamespace('editor', 'en');
    editor.calls[1].resolve({ title: 'Editor' });
    await namespace;
    common.calls[0].resolve({ ok: 'yes' });
    await first;

    expect(calls).toEqual(['common', 'editor', 'editor']);
    expect(instance.translations.en).toEqual({ 'common.ok': 'yes', 'editor.title': 'Editor' });
  });

  it('shares the fetch of a loader that delivered until a load waiting on it has recorded it', async () => {
    const { calls, common, editor, instance } = setup();

    const first = instance.loadTranslations('en', '/edit');
    editor.calls[0].resolve({ title: 'Editor' });
    await macrotask();

    const namespace = instance.loadNamespace('editor', 'en');
    common.calls[0].resolve({ ok: 'yes' });
    await Promise.all([first, namespace]);

    expect(calls).toEqual(['common', 'editor']);
    expect(instance.translations.en).toEqual({ 'common.ok': 'yes', 'editor.title': 'Editor' });
  });

  it('keeps the fetch that took a severed one\'s place shared once the severed one settles', async () => {
    const { calls, common, editor, instance } = setup();

    const first = instance.loadTranslations('en', '/edit');

    instance.invalidate('en', 'editor');

    const namespace = instance.loadNamespace('editor', 'en');

    editor.calls[0].reject(new Error('unavailable'));
    await macrotask();

    const warm = instance.loadTranslations('en', '/edit', { activate: false });

    expect(calls).toEqual(['common', 'editor', 'editor']);

    editor.calls[1].resolve({ title: 'Editor' });
    common.calls[0].resolve({ ok: 'yes' });
    await Promise.all([first, namespace, warm]);

    expect(calls).toEqual(['common', 'editor', 'editor']);
    expect(instance.translations.en).toEqual({ 'common.ok': 'yes', 'editor.title': 'Editor' });
  });

  it('shares no fetch of a loader with `cache: false` that delivered', async () => {
    const { calls, common, editor, instance } = setup({ cache: false });

    const first = instance.loadTranslations('en', '/edit');
    editor.calls[0].resolve({ title: 'First' });
    await macrotask();

    const namespace = instance.loadNamespace('editor', 'en');
    editor.calls[1].resolve({ title: 'Second' });
    await namespace;
    common.calls[0].resolve({ ok: 'yes' });
    await first;

    expect(calls).toEqual(['common', 'editor', 'editor']);
  });

  it('reports the control flow of a shared fetch once', async () => {
    const errors: string[] = [];
    const { common, editor, instance } = setup({ error: (message) => errors.push(message) });
    const thrown = new Redirect(307, '/login');

    const home = instance.loadTranslations('en', '/');
    common.calls[0].resolve({ ok: 'yes' });
    await home;

    const route = instance.setRoute('/edit');
    const namespace = instance.loadNamespace('editor');

    editor.calls[0].reject(thrown);
    await expect(route).rejects.toBe(thrown);
    await expect(namespace).rejects.toBe(thrown);

    expect(editor.loader).toHaveBeenCalledTimes(1);
    expect(errors.filter((message) => message.includes('Rejecting the load'))).toHaveLength(1);
  });
});

describe('i18n loaders that throw', () => {
  // Shaped like SvelteKit's `Redirect` and `HttpError`, neither an `Error`.
  class Redirect {
    constructor(public status: number, public location: string) {}
  }

  class HttpError {
    constructor(public status: number, public body: { message: string }) {}
  }

  const common = { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) };

  const commonOf = (locale: string) => ({ namespace: 'common', locale, loader: async () => ({ a: locale }) });

  const throwing = (thrown: unknown) => ({ namespace: 'guarded', locale: 'en', loader: async () => { throw thrown; } });

  // A loader that throws `thrown` for the calls `when` picks, and returns what
  // `data` makes of the others.
  const throwingWhen = (when: (props: Loader.Props) => boolean, thrown: unknown, data = ({ params }: Loader.Props): Record<string, string> => ({ ...params })) => (
    vi.fn(async (props: Loader.Props) => {
      if (when(props)) throw thrown;

      return data(props);
    })
  );

  // A macrotask runs after every microtask queued before it — for a load
  // step no promise exposes: one that has not happened, or that another
  // settle depends on.
  const macrotask = () => new Promise((resolve) => { setTimeout(resolve); });

  const items = [/^\/item\/(?<id>\d+)$/];

  let logs: ReturnType<typeof captureLogs>;

  beforeEach(() => { logs = captureLogs(); });
  afterEach(() => { logs.restore(); });

  const reported = (thrown: unknown) => logs.captured.error.filter(({ error }) => error === thrown);

  it('rejects the load with a `redirect()`, keeping what the other loaders delivered without activating it', async () => {
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({ parser, loaders: [common, throwing(thrown)] });

    const load = instance.loadTranslations('en', '/');

    expect(instance.loading).toBe(true);
    await expect(load).rejects.toBe(thrown);

    expect(instance.locale).toBeUndefined();
    expect(instance.translations).toEqual({ en: { 'common.greeting': 'Hello' } });
    expect(instance.loading).toBe(false);
    expect(reported(thrown)).toHaveLength(1);
  });

  it.each([
    ['a `redirect()` of the lowest status', () => new Redirect(300, '/login')],
    ['a `redirect()` of the highest status', () => new Redirect(308, '/login')],
    ['an `error()` of the lowest client error status', () => new HttpError(400, { message: 'Bad Request' })],
    ['an `error()` below 500', () => new HttpError(403, { message: 'Forbidden' })],
    ['an `error()` of the highest client error status', () => new HttpError(499, { message: 'Client Closed Request' })],
  ])('rejects the load with %s', async (_, make) => {
    const thrown = make();
    const instance = new i18n({ parser, loaders: [throwing(thrown)] });

    await expect(instance.loadTranslations('en', '/')).rejects.toBe(thrown);
  });

  it('rejects the load with what a loader threw for the params its route captured', async () => {
    const thrown = new HttpError(404, { message: 'Not Found' });
    const item = throwingWhen(({ params }) => params.id === '1', thrown);
    const instance = new i18n({ parser, loaders: [{ namespace: 'item', locale: 'en', routes: items, loader: item }] });

    await expect(instance.loadTranslations('en', '/item/1')).rejects.toBe(thrown);

    expect(item).toHaveBeenCalledWith(expect.objectContaining({ params: { id: '1' } }));
  });

  it('names the loader whose control flow rejects the load', async () => {
    const thrown = new Redirect(307, '/login');
    const instance = new i18n();

    await expect(instance.loadConfig({ parser, initLocale: 'en', loaders: [throwing(thrown)] })).rejects.toBe(thrown);
    await expect(instance.loadTranslations('en', '/account')).rejects.toBe(thrown);

    expect(reported(thrown).map(({ message }) => message)).toEqual([
      '[i18n]: Rejecting the load of \'en\' locale with what the \'en\' > \'guarded\' loader threw.',
      '[i18n]: Rejecting the load of \'en\' locale and \'/account\' route with what the \'en\' > \'guarded\' loader threw.',
    ]);
  });

  it('rejects every trigger that joined the load with the same value', async () => {
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({ parser, loaders: [throwing(thrown)] });

    const first = instance.loadTranslations('en', '/');
    const joined = instance.setLocale('en');

    await expect(first).rejects.toBe(thrown);
    await expect(joined).rejects.toBe(thrown);
    expect(reported(thrown)).toHaveLength(1);
  });

  it('rejects `setRoute()` and `loadNamespace()` too', async () => {
    const thrown = new Redirect(303, '/');
    const instance = new i18n({ parser, loaders: [{ ...throwing(thrown), routes: ['/admin'] }] });

    await instance.loadTranslations('en', '/');

    await expect(instance.setRoute('/admin')).rejects.toBe(thrown);
    await expect(instance.loadNamespace('guarded', 'en')).rejects.toBe(thrown);
  });

  it('settles a rejected load only once every loader of it has', async () => {
    const greeting = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({ parser, loaders: [{ ...common, loader: greeting.loader }, throwing(thrown)] });

    let settled = false;
    const load = instance.loadTranslations('en', '/');
    load.catch(() => undefined).finally(() => { settled = true; });

    // A load that settled on the throw alone has settled by then.
    await macrotask();

    expect(settled).toBe(false);
    expect(instance.loading).toBe(true);
    // Still in flight, so a duplicate trigger joins it instead of fetching again.
    expect(instance.loadTranslations('en', '/')).toBe(load);

    greeting.calls[0].resolve({ greeting: 'Hello' });

    await expect(load).rejects.toBe(thrown);
    expect(greeting.loader).toHaveBeenCalledTimes(1);
    expect(instance.loading).toBe(false);
  });

  it('rejects with the first control flow in `loaders` order, whichever settles first', async () => {
    const first = held();
    const thrown = new Redirect(307, '/first');
    const instance = new i18n({
      parser,
      loaders: [{ namespace: 'first', locale: 'en', loader: first.loader }, { ...throwing(new Redirect(307, '/second')), namespace: 'second' }],
    });

    const load = instance.loadTranslations('en', '/');

    first.calls[0].reject(thrown);

    await expect(load).rejects.toBe(thrown);
  });

  it('rejects with the control flow of the locale asked for before the fallback locale\'s', async () => {
    const thrown = new Redirect(307, '/de');
    const instance = new i18n({
      parser,
      fallbackLocale: 'en',
      loaders: [throwing(new Redirect(307, '/en')), { ...throwing(thrown), locale: 'de' }],
    });

    await expect(instance.loadTranslations('de', '/')).rejects.toBe(thrown);
  });

  it('rejects with the first control flow of the fallback locale in `loaders` order', async () => {
    const thrown = new Redirect(307, '/first');
    const instance = new i18n({
      parser,
      fallbackLocale: 'en',
      loaders: [commonOf('de'), { ...throwing(thrown), namespace: 'first' }, { ...throwing(new Redirect(307, '/second')), namespace: 'second' }],
    });

    await expect(instance.loadTranslations('de', '/')).rejects.toBe(thrown);
  });

  it('rejects the load of any locale with what a loader of the fallback locale threw', async () => {
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      fallbackLocale: 'en',
      loaders: [
        commonOf('en'),
        commonOf('de'),
        { ...throwing(thrown), routes: ['/account'] },
      ],
    });

    await instance.loadTranslations('de', '/');

    await expect(instance.loadTranslations('de', '/account')).rejects.toBe(thrown);
    expect(instance.locale).toBe('de');
    expect(reported(thrown).map(({ message }) => message)).toEqual([
      '[i18n]: Rejecting the load of \'de\' locale and \'/account\' route with what the \'en\' > \'guarded\' loader threw.',
    ]);
  });

  it.each([
    ['spelled another way', 'EN'],
    ['the fallback locale serves', 'de'],
  ])('rejects the load of a locale %s', async (_, requested) => {
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({ parser, fallbackLocale: 'en', loaders: [throwing(thrown)] });

    await expect(instance.loadTranslations(requested, '/')).rejects.toBe(thrown);
  });

  it('fetches only the loader that threw again on the next trigger', async () => {
    let redirect = true;
    const greeting = vi.fn(common.loader);
    const instance = new i18n({
      parser,
      loaders: [
        { ...common, loader: greeting },
        { namespace: 'guarded', locale: 'en', loader: throwingWhen(() => redirect, new Redirect(307, '/login'), () => ({ title: 'Admin' })) },
      ],
    });

    await expect(instance.loadTranslations('en', '/')).rejects.toBeInstanceOf(Redirect);

    redirect = false;
    await instance.loadTranslations('en', '/');

    expect(greeting).toHaveBeenCalledTimes(1);
    expect(instance.locale).toBe('en');
    expect(instance.translations.en).toEqual({ 'common.greeting': 'Hello', 'guarded.title': 'Admin' });
  });

  it('discards control flow from a loader an invalidation severed, and fetches that loader again', async () => {
    const guarded = held();
    const instance = new i18n({ parser, loaders: [{ namespace: 'guarded', locale: 'en', loader: guarded.loader }] });

    const load = instance.loadTranslations('en', '/');
    instance.invalidate('en');
    guarded.calls[0].reject(new Redirect(307, '/login'));

    await vi.waitFor(() => expect(guarded.calls).toHaveLength(2));
    guarded.calls[1].resolve({ title: 'Admin' });
    await load;

    expect(instance.locale).toBe('en');
    expect(instance.translations.en).toEqual({ 'guarded.title': 'Admin' });
  });

  it('lets a call stand whose severed loader threw once the refetch lands', async () => {
    const guarded = held();
    const instance = new i18n({
      parser,
      loaders: [
        commonOf('de'),
        { namespace: 'guarded', locale: 'en', loader: guarded.loader },
        { ...throwing(new Redirect(307, '/login')), namespace: 'account', routes: ['/account'] },
      ],
    });

    await instance.loadTranslations('de', '/');
    const switched = instance.setLocale('en');
    instance.invalidate('en');
    guarded.calls[0].reject(new Redirect(307, '/login'));

    await vi.waitFor(() => expect(guarded.calls).toHaveLength(2));
    guarded.calls[1].resolve({ title: 'Admin' });
    await switched;

    await expect(instance.setRoute('/account')).rejects.toBeInstanceOf(Redirect);
    await instance.setRoute('/');

    expect(instance.locale).toBe('en');
  });

  it('rejects with a later loader\'s control flow when an invalidation severed the first', async () => {
    const first = held();
    const thrown = new Redirect(307, '/second');
    const instance = new i18n({
      parser,
      loaders: [{ namespace: 'first', locale: 'en', loader: first.loader }, { ...throwing(thrown), namespace: 'second' }],
    });

    const load = instance.loadTranslations('en', '/');
    instance.invalidate('en', 'first');
    first.calls[0].reject(new Redirect(307, '/first'));

    await expect(load).rejects.toBe(thrown);
  });

  it('rejects with a later loader\'s control flow when the route asks the first for other params', async () => {
    const item = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [{ namespace: 'item', locale: 'en', routes: items, loader: item.loader }, { ...throwing(thrown), routes: [/^\/item\//] }],
    });

    await instance.setLocale('en');
    const first = instance.setRoute('/item/1');
    const second = instance.setRoute('/item/2');
    item.calls[0].reject(new HttpError(404, { message: 'Not Found' }));
    item.calls[1].resolve({ id: '2' });

    await expect(first).rejects.toBe(thrown);
    await expect(second).rejects.toBe(thrown);
  });

  it.each([
    ['an `Error`', () => new TypeError('Failed to fetch')],
    // What a remote `query` throws on the client when the server failed.
    ['a server error', () => new HttpError(500, { message: 'Internal Error' })],
    ['a string', () => 'nope'],
    ['a plain object', () => ({ code: 'ENOENT', message: 'Not found' })],
    ['an `Error` carrying a client error status and a body', () => Object.assign(new Error('Not Found'), { status: 404, body: { message: 'Not Found' } })],
    // What a vm context or an iframe throws does not inherit this realm's `Error`.
    ['an `Error` of another realm carrying a redirect status and a location', () => Object.assign(Object.setPrototypeOf(new Error('Moved'), null), { status: 307, location: '/login' })],
    ['an abort', () => new DOMException('aborted', 'AbortError')],
    ['an abort carrying a client error status and a body', () => Object.assign(new DOMException('aborted', 'AbortError'), { status: 404, body: { message: 'Not Found' } })],
    ['an `Error` whose class replaces its tag, carrying a redirect status and a location', () => {
      class ApiError extends Error {
        get [Symbol.toStringTag]() { return 'ApiError'; }
      }

      return Object.assign(new ApiError('Moved'), { status: 307, location: '/login' });
    }],
    ['a `Response`', () => new Response(null, { status: 404 })],
    ['a redirect status without a `location`', () => ({ status: 307 })],
    ['a redirect status with a `location` that is not a string', () => ({ status: 307, location: new URL('http://localhost/login') })],
    ['a status below the redirect range', () => ({ status: 299, location: '/login', body: {} })],
    ['a status above the redirect range', () => ({ status: 309, location: '/login', body: {} })],
    ['a status below the client error range', () => ({ status: 399, body: { message: 'Not Found' } })],
    ['a success status', () => ({ status: 200, location: '/login', body: {} })],
    ['a client error status without a `body`', () => ({ status: 404 })],
    ['a client error status with a `body` that is not an object', () => ({ status: 404, body: 'Not Found' })],
    ['a client error status with a `null` body', () => ({ status: 404, body: null })],
    ['a status that is not a number', () => ({ status: '307', location: '/login' })],
    ['a redirect status that is not an integer', () => ({ status: 307.5, location: '/login' })],
    ['a client error status that is not an integer', () => ({ status: 404.5, body: { message: 'Not Found' } })],
    ['a status that is `NaN`', () => ({ status: Number.NaN, location: '/login', body: { message: 'Not Found' } })],
    ['an inherited `status`', () => Object.assign(Object.create({ status: 307 }), { location: '/login' })],
    ['an inherited `location`', () => Object.assign(Object.create({ location: '/login' }), { status: 307 })],
    ['an inherited `body`', () => Object.assign(Object.create({ body: { message: 'Not Found' } }), { status: 404 })],
    ['a value whose `status` throws', () => Object.defineProperty({}, 'status', { enumerable: true, get: () => { throw new Error('getter'); } })],
    ['a revoked proxy', () => { const { proxy, revoke } = Proxy.revocable({}, {}); revoke(); return proxy; }],
  ])('takes %s for a failed fetch', async (_, make) => {
    const error = make();
    const instance = new i18n({ parser, loaders: [common, throwing(error)] });

    await instance.loadTranslations('en', '/');

    expect(instance.locale).toBe('en');
    expect(instance.translations.en).toEqual({ 'common.greeting': 'Hello' });
    expect(reported(error)).toHaveLength(1);
  });

  it('puts back the locale a rejected call replaced, so the next trigger loads the one asked for before', async () => {
    const de = throwingWhen(() => true, new HttpError(404, { message: 'Not Found' }));
    const instance = new i18n({
      parser,
      loaders: [
        commonOf('en'),
        { namespace: 'about', locale: 'en', routes: ['/about'], loader: async () => ({ b: 'en' }) },
        { namespace: 'common', locale: 'de', loader: de },
      ],
    });

    await instance.loadTranslations('en', '/');
    await expect(instance.setLocale('de')).rejects.toBeInstanceOf(HttpError);

    await instance.setRoute('/about');

    expect(de).toHaveBeenCalledTimes(1);
    expect(instance.locale).toBe('en');
    expect(instance.translations.en).toEqual({ 'common.a': 'en', 'about.b': 'en' });
  });

  it('puts back the route a rejected call replaced', async () => {
    const account = vi.fn(async () => ({ title: 'Účet' }));
    const instance = new i18n({
      parser,
      loaders: [
        commonOf('en'),
        commonOf('cs'),
        { ...throwing(new Redirect(307, '/login')), routes: ['/account'] },
        { namespace: 'guarded', locale: 'cs', routes: ['/account'], loader: account },
      ],
    });

    await instance.loadTranslations('en', '/');
    await expect(instance.setRoute('/account')).rejects.toBeInstanceOf(Redirect);

    await instance.setLocale('cs');

    expect(instance.locale).toBe('cs');
    expect(account).not.toHaveBeenCalled();
    expect(instance.snapshot({ records: true }).route).toBe('/');
  });

  it('puts back the locale and the route a rejected `loadTranslations()` asked for', async () => {
    const about = vi.fn(async () => ({ b: 'en' }));
    const instance = new i18n({
      parser,
      loaders: [
        commonOf('en'),
        { namespace: 'about', locale: 'en', routes: ['/about'], loader: about },
        commonOf('de'),
        { ...throwing(new Redirect(307, '/login')), locale: 'de', routes: ['/account'] },
      ],
    });

    await instance.loadTranslations('en', '/');
    await expect(instance.loadTranslations('de', '/account')).rejects.toBeInstanceOf(Redirect);

    expect(instance.snapshot({ records: true }).route).toBe('/');

    await instance.setRoute('/about');

    expect(about).toHaveBeenCalledTimes(1);
    expect(instance.locale).toBe('en');
  });

  it('puts back the params a rejected route change replaced, dropping what it fetched for its own', async () => {
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [
        { namespace: 'item', locale: 'en', routes: items, loader: async ({ params }: Loader.Props) => ({ id: params.id }) },
        { namespace: 'guard', locale: 'en', routes: items, loader: throwingWhen(({ params }) => params.id === '2', thrown, () => ({})) },
      ],
    });

    await instance.loadTranslations('en', '/item/1');
    await expect(instance.setRoute('/item/2')).rejects.toBe(thrown);

    expect(instance.translations.en).toEqual({ 'item.id': '1' });

    await instance.setRoute('/item/1');

    expect(instance.translations.en).toEqual({ 'item.id': '1' });
  });

  it('keeps a rejected first request, so the next trigger loads it', async () => {
    const instance = new i18n({
      parser,
      loaders: [
        commonOf('en'),
        { ...throwing(new Redirect(307, '/login')), routes: ['/account'] },
      ],
    });

    await expect(instance.loadTranslations('en', '/account')).rejects.toBeInstanceOf(Redirect);
    await instance.setRoute('/login');

    expect(instance.locale).toBe('en');
  });

  it('keeps the route of a rejected `initLocale` load, so a locale switch loads', async () => {
    const thrown = new HttpError(404, { message: 'Not Found' });
    const instance = new i18n();

    await expect(instance.loadConfig({ parser, initLocale: 'en', loaders: [{ ...throwing(thrown), namespace: 'common' }, commonOf('cs')] })).rejects.toBe(thrown);
    await instance.setLocale('cs');

    expect(instance.locale).toBe('cs');
  });

  describe('an undo that puts back a request whose data is missing', () => {
    const pages = [/^\/p\/(?<id>\d+)$/];

    const setup = (extra: Loader.LoaderModule[] = []) => {
      const common = held();
      const page = held();
      const gate = held();
      const instance = new i18n({
        parser: valueParser,
        loaders: [
          { namespace: 'common', locale: 'de', loader: common.loader },
          { namespace: 'page', locale: 'de', routes: pages, loader: page.loader },
          { namespace: 'gate', locale: 'de', routes: ['/p/2'], loader: gate.loader },
          ...extra,
        ],
      });

      return { common, page, gate, instance };
    };

    const macrotask = () => new Promise((resolve) => { setTimeout(resolve); });

    it('loads the params a severed call asked for once a later call for other params is undone', async () => {
      const { common, page, gate, instance } = setup();

      const home = instance.loadTranslations('de', '/');
      common.calls[0].resolve({ ok: 'ja' });
      await home;

      const first = instance.setRoute('/p/1');
      instance.invalidate('de', 'page');
      const second = instance.setRoute('/p/2');

      page.calls[0].resolve({ id: 'stale' });
      await first;
      page.calls[1].resolve({ id: '2' });
      gate.calls[0].reject(new Redirect(307, '/login'));
      await expect(second).rejects.toBeInstanceOf(Redirect);

      await vi.waitFor(() => expect(page.calls).toHaveLength(3));
      page.calls[2].resolve({ id: '1' });
      await vi.waitFor(() => expect(instance.loading).toBe(false));

      expect(page.loader).toHaveBeenLastCalledWith(expect.objectContaining({ params: { id: '1' } }));
      expect(instance.translations.de).toEqual({ 'common.ok': 'ja', 'page.id': '1' });
      expect(instance.locale).toBe('de');
    });

    it('loads what a load that stood down left out once an invalidation dropped it and the later call is undone', async () => {
      const { common, page, gate, instance } = setup();

      const home = instance.loadTranslations('de', '/');
      common.calls[0].resolve({ ok: 'ja' });
      await home;

      const first = instance.setRoute('/p/1');
      const second = instance.setRoute('/p/2');

      page.calls[0].resolve({ id: '1' });
      await first;
      instance.invalidate('de', 'common');
      page.calls[1].resolve({ id: '2' });
      gate.calls[0].reject(new Redirect(307, '/login'));
      await expect(second).rejects.toBeInstanceOf(Redirect);

      await vi.waitFor(() => expect(common.calls).toHaveLength(2));
      await vi.waitFor(() => expect(page.calls).toHaveLength(3));
      common.calls[1].resolve({ ok: 'wieder' });
      page.calls[2].resolve({ id: '1' });
      await vi.waitFor(() => expect(instance.loading).toBe(false));

      expect(page.loader).toHaveBeenLastCalledWith(expect.objectContaining({ params: { id: '1' } }));
      expect(instance.translations.de).toEqual({ 'common.ok': 'wieder', 'page.id': '1' });
    });

    it('loads a loader the later route left out, with the one it asked for other params', async () => {
      const only = held();
      const { common, page, gate, instance } = setup([{ namespace: 'only', locale: 'de', routes: ['/p/1'], loader: only.loader }]);

      const home = instance.loadTranslations('de', '/');
      common.calls[0].resolve({ ok: 'ja' });
      await home;

      const first = instance.setRoute('/p/1');
      instance.invalidate('de', 'only');
      const second = instance.setRoute('/p/2');

      only.calls[0].resolve({ at: 'stale' });
      page.calls[0].resolve({ id: '1' });
      await first;
      page.calls[1].resolve({ id: '2' });
      gate.calls[0].reject(new Redirect(307, '/login'));
      await expect(second).rejects.toBeInstanceOf(Redirect);

      await vi.waitFor(() => expect(only.calls).toHaveLength(2));
      await vi.waitFor(() => expect(page.calls).toHaveLength(3));
      only.calls[1].resolve({ at: 'fresh' });
      page.calls[2].resolve({ id: '1' });
      await vi.waitFor(() => expect(instance.loading).toBe(false));

      expect(page.loader).toHaveBeenLastCalledWith(expect.objectContaining({ params: { id: '1' } }));
      expect(instance.translations.de).toEqual({ 'common.ok': 'ja', 'page.id': '1', 'only.at': 'fresh' });
    });

    it('loads nothing again when the loader that loaded it last has `cache: false`', async () => {
      const live = vi.fn(async () => ({ at: 'live' }));
      const gate = held();
      const instance = new i18n({
        parser: valueParser,
        loaders: [
          { namespace: 'live', locale: 'de', routes: ['/a'], cache: false as const, loader: live },
          { namespace: 'gate', locale: 'de', routes: ['/b'], loader: gate.loader },
        ],
      });

      await instance.loadTranslations('de', '/a');
      const left = instance.setRoute('/b');
      gate.calls[0].reject(new Redirect(307, '/login'));
      await expect(left).rejects.toBeInstanceOf(Redirect);
      await macrotask();

      expect(live).toHaveBeenCalledTimes(1);
      expect(instance.loading).toBe(false);
    });

    it('loads it once when that load throws control flow too', async () => {
      const { common, page, gate, instance } = setup();

      const home = instance.loadTranslations('de', '/');
      common.calls[0].resolve({ ok: 'ja' });
      await home;

      const first = instance.setRoute('/p/1');
      instance.invalidate('de', 'page');
      const second = instance.setRoute('/p/2');

      page.calls[0].resolve({ id: 'stale' });
      await first;
      page.calls[1].resolve({ id: '2' });
      gate.calls[0].reject(new Redirect(307, '/login'));
      await expect(second).rejects.toBeInstanceOf(Redirect);

      await vi.waitFor(() => expect(page.calls).toHaveLength(3));
      page.calls[2].reject(new Redirect(307, '/login'));
      await vi.waitFor(() => expect(instance.loading).toBe(false));
      await macrotask();

      expect(page.calls).toHaveLength(3);
    });

    it('runs no loader again for the params the load of a call it undoes threw control flow for', async () => {
      const common = held();
      const page = held();
      const gate = held();
      const other = held();
      const instance = new i18n({
        parser: valueParser,
        loaders: [
          { namespace: 'common', locale: 'de', loader: common.loader },
          { namespace: 'page', locale: 'de', routes: ['/a'], loader: page.loader },
          { namespace: 'gate', locale: 'de', routes: ['/b'], loader: gate.loader },
          { namespace: 'other', locale: 'de', routes: ['/c'], loader: other.loader },
        ],
      });

      const home = instance.loadTranslations('de', '/');
      common.calls[0].resolve({ ok: 'ja' });
      await home;
      const a = instance.setRoute('/a');
      page.calls[0].resolve({ id: 'a' });
      await a;
      instance.invalidate('de', 'page');

      const b = instance.setRoute('/b');
      gate.calls[0].reject(new Redirect(307, '/login'));
      await expect(b).rejects.toBeInstanceOf(Redirect);
      await vi.waitFor(() => expect(page.calls).toHaveLength(2));

      const c = instance.setRoute('/c');
      page.calls[1].reject(new Redirect(307, '/login'));
      await macrotask();
      other.calls[0].reject(new Redirect(307, '/login'));
      await expect(c).rejects.toBeInstanceOf(Redirect);
      await macrotask();

      expect(page.calls).toHaveLength(2);
      expect(instance.loading).toBe(false);
    });

    it('loads what an invalidation severed from the failed load, though it threw control flow', async () => {
      const common = held();
      const gate = held();
      const instance = new i18n({
        parser: valueParser,
        loaders: [
          { namespace: 'common', locale: 'de', loader: common.loader },
          { namespace: 'gate', locale: 'de', routes: ['/b'], loader: gate.loader },
        ],
      });

      const home = instance.loadTranslations('de', '/a');
      common.calls[0].resolve({ ok: 'ja' });
      await home;
      instance.invalidate('de', 'common');

      const b = instance.setRoute('/b');
      instance.invalidate('de', 'common');
      common.calls[1].reject(new Redirect(307, '/login'));
      gate.calls[0].reject(new Redirect(307, '/login'));
      await expect(b).rejects.toBeInstanceOf(Redirect);

      await vi.waitFor(() => expect(common.calls).toHaveLength(3));
      common.calls[2].resolve({ ok: 'wieder' });
      await vi.waitFor(() => expect(instance.loading).toBe(false));

      expect(instance.translations.de).toEqual({ 'common.ok': 'wieder' });
    });

    it.each([
      ['a replaced config', async (instance: I18n, config: Config.T) => { await instance.loadConfig(config); }],
      ['an invalidation', (instance: I18n) => { instance.invalidate('de'); }],
    ])('activates a request put back whose load in flight %s severed', async (_, sever) => {
      const de = held();
      const gate = held();
      const config = {
        parser: valueParser,
        loaders: [
          commonOf('en'),
          { namespace: 'common', locale: 'de', loader: de.loader },
          { namespace: 'gate', locale: 'de', routes: ['/b'], loader: gate.loader },
        ],
      };
      const instance = new i18n(config);

      await instance.loadTranslations('en', '/');
      const switched = instance.setLocale('de');
      await sever(instance, config);
      const warm = instance.loadTranslations('de', '/', { activate: false });
      de.calls[1].resolve({ ok: 'ja' });
      await warm;

      const b = instance.setRoute('/b');
      gate.calls[0].reject(new Redirect(307, '/login'));
      await expect(b).rejects.toBeInstanceOf(Redirect);

      expect(instance.locale).toBe('de');

      de.calls[0].resolve({ ok: 'alt' });
      await switched;
      await macrotask();

      expect(instance.locale).toBe('de');
    });

    it('leaves the activation of a request put back to its activating load in flight', async () => {
      const de = held();
      const gate = held();
      const instance = new i18n({
        parser: valueParser,
        loaders: [
          commonOf('en'),
          { namespace: 'common', locale: 'de', loader: de.loader },
          { namespace: 'gate', locale: 'de', routes: ['/b'], loader: gate.loader },
        ],
      });

      await instance.loadTranslations('en', '/');
      const switched = instance.setLocale('de');
      const b = instance.setRoute('/b');

      de.calls[1].resolve({ ok: 'ja' });
      gate.calls[0].reject(new Redirect(307, '/login'));
      await expect(b).rejects.toBeInstanceOf(Redirect);

      expect(instance.locale).toBe('en');

      de.calls[0].reject(new Redirect(307, '/login'));
      await expect(switched).rejects.toBeInstanceOf(Redirect);

      expect(instance.locale).toBe('en');
    });
  });

  it('activates the route an undo puts back once a load of it settled while replaced', async () => {
    const item = held();
    const gate = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser: valueParser,
      loaders: [
        { namespace: 'item', locale: 'en', routes: [/^\/item\/(?<id>\d+)$/], loader: item.loader },
        { namespace: 'gate', locale: 'en', routes: ['/'], loader: gate.loader },
      ],
    });

    await instance.setLocale('en');
    const itemRoute = instance.setRoute('/item/1');
    const home = instance.setRoute('/');

    item.calls[0].resolve({ id: '1' });
    await itemRoute;
    gate.calls[0].reject(thrown);
    await expect(home).rejects.toBe(thrown);

    expect(instance.locale).toBe('en');
    expect(instance.translations.en).toEqual({ 'item.id': '1' });

    await instance.setRoute('/item/1');

    expect(item.loader).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['resolves', 'for params', /^\/a\/(?<id>\d+)$/, '/a/1'],
    ['rejects', 'for none', '/a', '/a'],
  ])('%s a call whose load %s a later route that does not select the loader that threw replaced', async (outcome, _, pattern, route) => {
    const gate = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser: valueParser,
      loaders: [commonOf('en'), { namespace: 'gate', locale: 'en', routes: [pattern], loader: gate.loader }],
    });

    await instance.loadTranslations('en', '/');
    const left = instance.setRoute(route);

    await instance.setRoute('/b');
    gate.calls[0].reject(thrown);

    if (outcome === 'resolves') await left;
    else await expect(left).rejects.toBe(thrown);

    expect(instance.locale).toBe('en');
  });

  it('activates the request an undo puts back while only a warm load of it is in flight', async () => {
    const de = held();
    const fr = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser: valueParser,
      loaders: [commonOf('en'), { namespace: 'common', locale: 'de', loader: de.loader }, { namespace: 'common', locale: 'fr', loader: fr.loader }],
    });

    await instance.loadTranslations('en', '/');
    const earlier = instance.setLocale('de');
    const later = instance.setLocale('fr');

    de.calls[0].resolve({ a: 'de' });
    await earlier;
    instance.invalidate('de');

    const warm = instance.loadNamespace('common', 'de');
    const other = instance.loadTranslations('de', '/x', { activate: false });

    de.calls[2].resolve({ a: 'de' });
    await other;
    fr.calls[0].reject(thrown);
    await expect(later).rejects.toBe(thrown);

    expect(instance.locale).toBe('de');

    de.calls[1].resolve({ a: 'de' });
    await warm;
  });

  it('puts back the request while no locale is active yet, and activates it with its data already there', async () => {
    const en = held();
    const cs = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n();

    const init = instance.loadConfig({
      parser,
      initLocale: 'en',
      loaders: [{ namespace: 'common', locale: 'en', loader: en.loader }, { namespace: 'common', locale: 'cs', loader: cs.loader }],
    });
    const switched = instance.setLocale('cs');

    en.calls[0].resolve({ a: 'en' });
    await init;
    cs.calls[0].reject(thrown);
    await expect(switched).rejects.toBe(thrown);

    expect(instance.locale).toBe('en');

    const next = instance.setRoute('/');

    expect(cs.loader).toHaveBeenCalledTimes(1);
    await next;
    expect(instance.locale).toBe('en');
  });

  it('puts back the request as it was asked for, which a `sanitizeLocales` that is not idempotent still matches', async () => {
    const thrown = new Redirect(307, '/login');
    const about = vi.fn(async () => ({ b: 'en' }));
    const instance = new i18n({
      parser,
      sanitizeLocales: (locale) => `${locale}-x`,
      loaders: [
        commonOf('en'),
        { namespace: 'about', locale: 'en', routes: ['/about'], loader: about },
        { ...throwing(thrown), namespace: 'common', locale: 'de' },
      ],
    });

    await instance.loadTranslations('en', '/');
    await expect(instance.setLocale('de')).rejects.toBe(thrown);

    await instance.setRoute('/about');

    expect(about).toHaveBeenCalledTimes(1);
    expect(instance.locale).toBe('en-x');
  });

  it.each([
    ['before', 'route'],
    ['after', 'locale'],
  ])('keeps a locale switch in flight when a route change rejects %s it settles', async (_, first) => {
    const cs = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [
        commonOf('en'),
        { namespace: 'common', locale: 'cs', loader: cs.loader },
        { ...throwing(thrown), locale: 'cs', routes: ['/account'] },
      ],
    });

    await instance.loadTranslations('en', '/');
    const switched = instance.setLocale('cs');
    const route = instance.setRoute('/account');

    const settleRoute = async () => {
      cs.calls[1].resolve({ a: 'cs' });
      await expect(route).rejects.toBe(thrown);
    };
    const settleLocale = async () => {
      cs.calls[0].resolve({ a: 'cs' });
      await switched;
    };

    if (first === 'route') {
      await settleRoute();
      await settleLocale();
    } else {
      await settleLocale();
      await settleRoute();
    }

    expect(instance.locale).toBe('cs');
    expect(instance.snapshot({ records: true }).route).toBe('/');
  });

  it('lets a later call for the same locale activate it once an earlier one rejects', async () => {
    const account = held();
    const about = held();
    const instance = new i18n({
      parser,
      loaders: [
        commonOf('de'),
        { namespace: 'account', locale: 'en', routes: ['/account'], loader: account.loader },
        { namespace: 'about', locale: 'en', routes: ['/about'], loader: about.loader },
      ],
    });

    await instance.loadTranslations('de', '/');
    const earlier = instance.loadTranslations('en', '/account');
    const later = instance.setRoute('/about');

    account.calls[0].reject(new Redirect(307, '/login'));
    await expect(earlier).rejects.toBeInstanceOf(Redirect);
    about.calls[0].resolve({ b: 'en' });
    await later;

    expect(instance.locale).toBe('en');
  });

  it('rejects a later call for the same locale with its own control flow once an earlier one rejects', async () => {
    const account = held();
    const about = held();
    const thrown = new HttpError(403, { message: 'Forbidden' });
    const instance = new i18n({
      parser,
      loaders: [
        commonOf('de'),
        { namespace: 'account', locale: 'en', routes: ['/account'], loader: account.loader },
        { namespace: 'about', locale: 'en', routes: ['/about'], loader: about.loader },
      ],
    });

    await instance.loadTranslations('de', '/');
    const earlier = instance.loadTranslations('en', '/account');
    const later = instance.setRoute('/about');

    account.calls[0].reject(new Redirect(307, '/login'));
    await expect(earlier).rejects.toBeInstanceOf(Redirect);
    about.calls[0].reject(thrown);

    await expect(later).rejects.toBe(thrown);
    expect(reported(thrown)).toHaveLength(1);
    expect(instance.locale).toBe('de');
  });

  it('puts back the request a rejected call replaced though a locale nothing serves was asked for since', async () => {
    const de = held();
    const about = vi.fn(async () => ({ b: 'en' }));
    const instance = new i18n({
      parser,
      loaders: [
        commonOf('en'),
        { namespace: 'about', locale: 'en', routes: ['/about'], loader: about },
        { namespace: 'common', locale: 'de', loader: de.loader },
      ],
    });

    await instance.loadTranslations('en', '/');
    const switched = instance.setLocale('de');
    await instance.setLocale('xx');
    de.calls[0].reject(new Redirect(307, '/login'));
    await expect(switched).rejects.toBeInstanceOf(Redirect);

    await instance.setRoute('/about');

    expect(about).toHaveBeenCalledTimes(1);
    expect(instance.locale).toBe('en');
  });

  it('puts back what every call that shared a rejected load asked for', async () => {
    const de = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [common, { namespace: 'common', locale: 'de', loader: de.loader }, { ...throwing(thrown), locale: 'de' }],
    });

    await instance.loadTranslations('en', '/');
    const first = instance.setLocale('de');
    const joined = instance.setRoute('/');

    expect(joined).toBe(first);

    de.calls[0].resolve({ a: 'de' });
    await expect(joined).rejects.toBe(thrown);

    await instance.setRoute('/');

    expect(instance.locale).toBe('en');
  });

  it.each(['de', 'fr'])('keeps a call that came between the calls a rejected load shares, the %s load settling first', async (settledFirst) => {
    const de = held();
    const fr = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [
        common,
        { namespace: 'common', locale: 'de', loader: de.loader },
        { ...throwing(thrown), locale: 'de' },
        { namespace: 'common', locale: 'fr', loader: fr.loader },
      ],
    });

    await instance.loadTranslations('en', '/');
    const first = instance.setLocale('de');
    const between = instance.setLocale('fr');
    const joined = instance.setLocale('de');

    expect(joined).toBe(first);

    const settleDe = async () => {
      de.calls[0].resolve({ a: 'de' });
      await expect(joined).rejects.toBe(thrown);
    };
    const settleFr = async () => {
      fr.calls[0].resolve({ a: 'fr' });
      await between;
    };

    if (settledFirst === 'de') {
      await settleDe();
      await settleFr();
    } else {
      await settleFr();
      await settleDe();
    }

    // Settled before the undo, the call between activates with it.
    expect(instance.locale).toBe('fr');

    await instance.setRoute('/');

    expect(fr.loader).toHaveBeenCalledTimes(1);
    expect(instance.locale).toBe('fr');
  });

  it.each(['earlier', 'later'])('activates what an earlier switch asked for once a later one is undone and a load of it settled, the %s settling first', async (first) => {
    const de = held();
    const fr = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [
        commonOf('en'),
        { namespace: 'common', locale: 'de', loader: de.loader },
        commonOf('fr'),
        { namespace: 'guarded', locale: 'fr', loader: fr.loader },
      ],
    });

    await instance.loadTranslations('en', '/');
    const earlier = instance.setLocale('de');
    const later = instance.setLocale('fr');

    const settleEarlier = async () => {
      de.calls[0].resolve({ a: 'de' });
      await earlier;
    };
    const settleLater = async () => {
      fr.calls[0].reject(thrown);
      await expect(later).rejects.toBe(thrown);
    };

    if (first === 'earlier') {
      await settleEarlier();
      await settleLater();
    } else {
      await settleLater();
      await settleEarlier();
    }

    // Its own load activates it while in flight; once settled, the undo does.
    expect(instance.locale).toBe('de');

    await instance.setRoute('/');

    expect(de.loader).toHaveBeenCalledTimes(1);
    expect(instance.locale).toBe('de');
  });

  it.each(['earlier', 'later'])('records no params but those an undo puts back, the %s settling first', async (first) => {
    const page = held();
    const thrown = new HttpError(404, { message: 'Not Found' });
    const instance = new i18n({
      parser: valueParser,
      loaders: [
        { namespace: 'page', locale: 'en', routes: items, loader: page.loader },
        { namespace: 'gate', locale: 'en', routes: items, loader: throwingWhen(({ params }) => params.id === '2', thrown, () => ({})) },
      ],
    });

    const initial = instance.loadTranslations('en', '/item/0');
    page.calls[0].resolve({ title: '0' });
    await initial;

    const earlier = instance.setRoute('/item/1');
    const later = instance.setRoute('/item/2');

    const settleEarlier = async () => {
      page.calls[1].resolve({ title: '1' });
      await earlier;
    };
    const settleLater = async () => {
      page.calls[2].resolve({ title: '2' });
      await expect(later).rejects.toBe(thrown);
    };

    if (first === 'earlier') {
      await settleEarlier();
      await settleLater();
    } else {
      await settleLater();
      await settleEarlier();
    }

    const envelope = instance.snapshot({ records: true });

    expect(envelope.route).toBe('/item/1');
    expect(envelope.records?.every(({ signature }) => signature === JSON.stringify([['id', '1']]))).toBe(true);

    const next = instance.setRoute('/item/1');
    page.calls[3]?.resolve({ title: '1' });
    await next;

    expect(instance.t('page.title')).toBe('1');
  });

  it.each([
    ['a first request', async (instance: I18n, _: Config.T, block: () => void) => {
      block();
      await expect(instance.loadTranslations('en', '/item/1')).rejects.toBeInstanceOf(Redirect);
    }],
    ['the `initLocale` load of a reconfiguration', async (instance: I18n, config: Config.T, block: () => void) => {
      await instance.loadTranslations('en', '/item/1');
      block();
      await expect(instance.loadConfig({ ...config, initLocale: 'en' })).rejects.toBeInstanceOf(Redirect);
    }],
  ])('keeps wanting the params of %s an undo leaves standing, so a warm load of others is discarded', async (_, fail) => {
    let blocked = false;
    const thrown: unknown = new Redirect(303, '/login');
    const config: Config.T = {
      parser: valueParser,
      loaders: [
        { namespace: 'page', locale: 'en', routes: items, loader: async ({ params }: Loader.Props) => ({ title: `Page ${params.id}` }) },
        {
          namespace: 'gate',
          locale: 'en',
          routes: items,
          loader: async ({ params }: Loader.Props) => {
            if (blocked && params.id === '1') throw thrown;
            return {};
          },
        },
      ],
    };
    const instance = new i18n(config);

    await fail(instance, config, () => { blocked = true; });
    await instance.loadTranslations('en', '/item/2', { activate: false });

    expect(instance.snapshot({ records: true }).route).toBe('/item/1');
    expect(instance.translations.en).toEqual({ 'page.title': 'Page 1' });
  });

  it('applies what was parked with the load, so a call it fails puts it back', async () => {
    const thrown: unknown = new HttpError(404, { message: 'Not found' });
    let blocked = true;
    const item = vi.fn(async ({ params }: Loader.Props) => ({ id: params.id }));
    const instance = new i18n({
      parser: valueParser,
      loaders: [
        { namespace: 'item', locale: 'en', routes: items, loader: item },
        {
          namespace: 'other',
          locale: 'en',
          routes: items,
          loader: async ({ params }: Loader.Props) => {
            if (blocked && params.id === '2') throw thrown;
            return { id: params.id };
          },
        },
      ],
    });

    await instance.loadTranslations('en', '/item/1');
    await expect(instance.loadTranslations('en', '/item/2', { activate: false })).rejects.toBe(thrown);
    await expect(instance.setRoute('/item/2')).rejects.toBe(thrown);

    expect(instance.snapshot({ records: true }).route).toBe('/item/1');
    expect(instance.translations.en).toEqual({ 'item.id': '1', 'other.id': '1' });

    blocked = false;
    await instance.setRoute('/item/2');

    expect(instance.translations.en).toEqual({ 'item.id': '2', 'other.id': '2' });
    expect(item).toHaveBeenCalledTimes(2);
  });
  it('keeps what a failed call counted on parked, over a warm load of other params meanwhile', async () => {
    const thrown: unknown = new HttpError(404, { message: 'Not found' });
    let holding = false;
    let fail: () => void = () => undefined;
    const item = vi.fn(async ({ params }: Loader.Props) => ({ id: params.id }));
    const instance = new i18n({
      parser: valueParser,
      loaders: [
        { namespace: 'item', locale: 'en', routes: items, loader: item },
        {
          namespace: 'other',
          locale: 'en',
          cache: false,
          routes: items,
          loader: async ({ params }: Loader.Props) => {
            if (holding) {
              await new Promise<void>((resolve) => { fail = resolve; });
              throw thrown;
            }

            return { id: params.id };
          },
        },
      ],
    });

    await instance.loadTranslations('en', '/item/1');
    await instance.loadTranslations('en', '/item/2', { activate: false });

    holding = true;
    const load = instance.setRoute('/item/2');
    holding = false;
    await instance.loadTranslations('en', '/item/3', { activate: false });
    fail();
    await expect(load).rejects.toBe(thrown);

    await instance.setRoute('/item/2');

    expect(instance.translations.en).toMatchObject({ 'item.id': '2' });
    expect(item.mock.calls.map(([{ params }]) => params.id)).toEqual(['1', '2', '3']);
  });

  it('records no params a warm load delivered for a call that is then undone', async () => {
    const gate = held();
    const page = vi.fn(async ({ params }: Loader.Props) => ({ title: `Page ${params.id}` }));
    const thrown = new Redirect(303, '/login');
    const instance = new i18n({
      parser: valueParser,
      loaders: [
        { namespace: 'page', locale: 'en', routes: items, loader: page },
        { namespace: 'gate', locale: 'en', routes: items, loader: gate.loader },
      ],
    });

    const initial = instance.loadTranslations('en', '/item/1');
    gate.calls[0].resolve({});
    await initial;

    const load = instance.setRoute('/item/2');
    await instance.loadNamespace('page');

    expect(instance.t('page.title')).toBe('Page 2');

    gate.calls[1].reject(thrown);
    await expect(load).rejects.toBe(thrown);

    const envelope = instance.snapshot({ records: true });

    expect(envelope.route).toBe('/item/1');
    expect(envelope.records?.every(({ signature }) => signature === JSON.stringify([['id', '1']]))).toBe(true);

    await instance.setRoute('/item/1');

    // `loadNamespace()` shared the route load's fetch of `page`.
    expect(page).toHaveBeenCalledTimes(3);
    expect(instance.t('page.title')).toBe('Page 1');
  });

  it.each(['earlier', 'later'])('puts back what two overlapping route changes asked for once both reject, the %s settling first', async (first) => {
    const admin = held();
    const users = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [
        commonOf('en'),
        { namespace: 'admin', locale: 'en', routes: [/^\/admin/], loader: admin.loader },
        { namespace: 'users', locale: 'en', routes: ['/admin/users'], loader: users.loader },
        commonOf('fr'),
        { ...throwing(thrown), locale: 'fr', routes: [/^\/admin/] },
      ],
    });

    await instance.loadTranslations('en', '/home');
    const earlier = instance.setRoute('/admin');
    const later = instance.setRoute('/admin/users');

    const settleEarlier = async () => {
      admin.calls[0].reject(thrown);
      await expect(earlier).rejects.toBe(thrown);
    };
    const settleLater = async () => {
      admin.calls[1].reject(thrown);
      users.calls[0].resolve({});
      await expect(later).rejects.toBe(thrown);
    };

    if (first === 'earlier') {
      await settleEarlier();
      await settleLater();
    } else {
      await settleLater();
      await settleEarlier();
    }

    expect(instance.snapshot({ records: true }).route).toBe('/home');

    await instance.setLocale('fr');

    expect(instance.locale).toBe('fr');
  });

  it.each([
    ['earlier', 'resolves'],
    ['later', 'rejects'],
  ])('puts back what two overlapping locale switches asked for once both fail, the %s settling first (the earlier %s)', async (first, outcome) => {
    const de = held();
    const fr = held();
    const thrown = new Redirect(307, '/login');
    const about = vi.fn(async () => ({ b: 'en' }));
    const instance = new i18n({
      parser,
      loaders: [
        commonOf('en'),
        { namespace: 'about', locale: 'en', routes: ['/about'], loader: about },
        { namespace: 'common', locale: 'de', loader: de.loader },
        { namespace: 'common', locale: 'fr', loader: fr.loader },
      ],
    });

    await instance.loadTranslations('en', '/');
    const earlier = instance.setLocale('de');
    const later = instance.setLocale('fr');

    // Settled while the later is in flight, the earlier resolves: another
    // locale was asked for. Once the later rejects, it has failed too.
    // Settled after the later was undone, it is the latest, and rejects.
    const settleEarlier = async () => {
      de.calls[0].reject(thrown);
      if (outcome === 'resolves') await expect(earlier).resolves.toBeUndefined();
      else await expect(earlier).rejects.toBe(thrown);
    };
    const settleLater = async () => {
      fr.calls[0].reject(thrown);
      await expect(later).rejects.toBe(thrown);
    };

    if (first === 'earlier') {
      await settleEarlier();
      await settleLater();
    } else {
      await settleLater();
      await settleEarlier();
    }

    await instance.setRoute('/about');

    expect(de.loader).toHaveBeenCalledTimes(1);
    expect(fr.loader).toHaveBeenCalledTimes(1);
    expect(about).toHaveBeenCalledTimes(1);
    expect(instance.locale).toBe('en');
  });

  it.each([
    ['earlier', 'resolves'],
    ['later', 'rejects'],
  ])('keeps what a sibling delivered for the params shown once two overlapping route changes fail, the %s settling first (the earlier %s)', async (first, outcome) => {
    const guard = held();
    const detail = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [
        { namespace: 'guard', locale: 'en', routes: items, loader: guard.loader },
        { namespace: 'detail', locale: 'en', routes: items, loader: detail.loader },
      ],
    });

    const initial = instance.loadTranslations('en', '/item/0');
    guard.calls[0].resolve({});
    detail.calls[0].resolve({ title: 'Item 0' });
    await initial;

    const earlier = instance.setRoute('/item/1');
    const later = instance.setRoute('/item/2');

    // Settled while the later is in flight, the earlier resolves: other params
    // were asked for. Once the later rejects, it has failed too. Settled after
    // the later was undone, it is the latest, and rejects.
    const settleEarlier = async () => {
      guard.calls[1].reject(thrown);
      detail.calls[1].resolve({ title: 'Item 1' });
      if (outcome === 'resolves') await expect(earlier).resolves.toBeUndefined();
      else await expect(earlier).rejects.toBe(thrown);
    };
    const settleLater = async () => {
      guard.calls[2].reject(thrown);
      detail.calls[2].resolve({ title: 'Item 2' });
      await expect(later).rejects.toBe(thrown);
    };

    if (first === 'earlier') {
      await settleEarlier();
      await settleLater();
    } else {
      await settleLater();
      await settleEarlier();
    }

    expect(instance.snapshot({ records: true }).route).toBe('/item/0');
    expect(instance.translations.en).toEqual({ 'detail.title': 'Item 0' });
  });

  it('resumes a severed call for its own route, apart from a later route change that rejects', async () => {
    const guarded = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [commonOf('de'), { namespace: 'guarded', locale: 'en', loader: guarded.loader }],
    });

    await instance.loadTranslations('de', '/');
    const first = instance.setLocale('en');
    instance.invalidate('en');
    const second = instance.setRoute('/other');

    guarded.calls[0].resolve({ title: 'stale' });
    guarded.calls[1].reject(thrown);

    await expect(second).rejects.toBe(thrown);
    expect(instance.snapshot({ records: true }).route).toBe('/');

    await vi.waitFor(() => expect(guarded.calls).toHaveLength(3));
    guarded.calls[2].resolve({ title: 'fresh' });
    await first;

    expect(instance.locale).toBe('en');

    await instance.setRoute('/');

    expect(guarded.loader).toHaveBeenCalledTimes(3);
  });

  it('puts back the params of a rejected call whose load resumed', async () => {
    const item = held();
    const thrown = new HttpError(404, { message: 'Not Found' });
    const instance = new i18n({ parser, loaders: [{ namespace: 'item', locale: 'en', routes: items, loader: item.loader }] });

    const initial = instance.loadTranslations('en', '/item/1');
    item.calls[0].resolve({ id: '1' });
    await initial;

    const load = instance.setRoute('/item/2');
    instance.invalidate('en');
    item.calls[1].resolve({ id: 'stale' });
    await vi.waitFor(() => expect(item.calls).toHaveLength(3));
    item.calls[2].reject(thrown);

    await expect(load).rejects.toBe(thrown);

    // The undo loads the params it put back, which the invalidation dropped.
    await vi.waitFor(() => expect(item.calls).toHaveLength(4));
    item.calls[3].resolve({ id: '1' });
    await vi.waitFor(() => expect(instance.loading).toBe(false));

    // Data for the params the route no longer asks for is discarded.
    const warm = instance.loadTranslations('en', '/item/2', { activate: false });
    item.calls[4].resolve({ id: '2' });
    await warm;

    expect(instance.translations.en).toEqual({ 'item.id': '1' });
    expect(item.loader).toHaveBeenCalledWith(expect.objectContaining({ params: { id: '1' } }));
  });

  it('forgets the params a rejected call asked a loader for when no call asked for any before, so a warm load parks others', async () => {
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [
        common,
        { namespace: 'item', locale: 'en', routes: items, loader: async ({ params }: Loader.Props) => ({ id: params.id }) },
        { ...throwing(thrown), routes: ['/item/2'] },
      ],
    });

    await instance.loadTranslations('en', '/');
    await expect(instance.setRoute('/item/2')).rejects.toBe(thrown);

    expect(instance.translations.en).toEqual({ 'common.greeting': 'Hello', 'item.id': '2' });

    await instance.loadTranslations('en', '/item/3', { activate: false });

    expect(instance.translations.en).toEqual({ 'common.greeting': 'Hello', 'item.id': '2' });

    void instance.setRoute('/item/3');

    expect(instance.translations.en).toEqual({ 'common.greeting': 'Hello', 'item.id': '3' });
  });

  it.each([
    ['earlier', 'resolves', 'rejects'],
    ['later', 'rejects', 'rejects'],
  ])('fails a replaced load\'s calls only while an undo puts its params back, the %s throwing first', async (first, earlierOutcome, laterOutcome) => {
    const gate = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [common, { namespace: 'gate', locale: 'en', routes: items, loader: gate.loader }],
    });

    await instance.loadTranslations('en', '/');
    const earlier = instance.setRoute('/item/1');
    const later = instance.setRoute('/item/2');

    const outcome = (promise: Promise<void>) => promise.then(() => 'resolves', () => 'rejects');
    const settled = { earlier: outcome(earlier), later: outcome(later) };

    const order = first === 'earlier' ? [0, 1] : [1, 0];
    gate.calls[order[0]].reject(thrown);
    await macrotask();
    gate.calls[order[1]].reject(thrown);

    // Throwing first, the earlier load serves params the later call replaced;
    // throwing second, it serves the params the later call's undo put back.
    expect(await settled.earlier).toBe(earlierOutcome);
    expect(await settled.later).toBe(laterOutcome);
    expect(instance.snapshot({ records: true }).route).toBe('/');
  });

  it('runs a loader with `cache: false` again on the trigger after a rejected call, though what it delivered then landed', async () => {
    const live = vi.fn(async () => ({ at: `${live.mock.calls.length}` }));
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser: valueParser,
      loaders: [
        { namespace: 'live', locale: 'en', cache: false, loader: live },
        { ...throwing(thrown), routes: ['/guarded'] },
      ],
    });

    await instance.loadTranslations('en', '/');
    await expect(instance.setRoute('/guarded')).rejects.toBe(thrown);

    expect(instance.t('live.at')).toBe('2');

    await instance.setRoute('/');

    expect(live).toHaveBeenCalledTimes(3);
    expect(instance.t('live.at')).toBe('3');
  });

  it.each(['after', 'before'])('shows what the request an undo puts back fetched of a loader the undone call asked for the same params, when it lands %s the undo', async (order) => {
    const live = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'live', locale: 'en', loader: live.loader }] });
    const opened = instance.loadTranslations('en', '/');

    live.calls[0].resolve({ at: 'old' });
    await opened;
    instance.invalidate();

    const restored = instance.setRoute('/a');
    const undone = instance.setRoute('/b');
    const outcome = restored.then(() => 'resolves', () => 'rejects');

    if (order === 'before') {
      live.calls[1].resolve({ at: 'new' });
      await macrotask();
    }

    live.calls[2].reject(thrown);
    await expect(undone).rejects.toBe(thrown);

    if (order === 'after') live.calls[1].resolve({ at: 'new' });

    expect(await outcome).toBe('resolves');
    expect(instance.snapshot({ records: true })).toMatchObject({ route: '/a', records: [{ id: '["en","live"]' }] });
    expect(instance.loading).toBe(false);
    expect(instance.t('live.at')).toBe('new');
  });

  it('shows what the request an undo puts back fetches of a loader with `cache: false`, over what the undone call\'s load delivered of it', async () => {
    const live = held();
    const guard = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'live', locale: 'en', cache: false, loader: live.loader },
        { namespace: 'guarded', locale: 'en', routes: ['/b'], loader: guard.loader },
      ],
    });
    const opened = instance.loadTranslations('en', '/');

    live.calls[0].resolve({ at: '/' });
    await opened;

    const restored = instance.setRoute('/a');
    const undone = instance.setRoute('/b');

    live.calls[2].resolve({ at: '/b' });
    guard.calls[0].reject(thrown);
    await expect(undone).rejects.toBe(thrown);

    live.calls[1].resolve({ at: '/a' });
    await restored;

    expect(instance.snapshot({ records: true }).route).toBe('/a');
    expect(instance.t('live.at')).toBe('/a');
  });

  it('shows what the request an undo puts back fetches of a loader with `cache: false`, when the undone call\'s load of it threw', async () => {
    const live = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'live', locale: 'en', cache: false, loader: live.loader }] });
    const opened = instance.loadTranslations('en', '/');

    live.calls[0].resolve({ at: '/' });
    await opened;

    const restored = instance.setRoute('/a');
    const undone = instance.setRoute('/b');

    live.calls[2].reject(thrown);
    await expect(undone).rejects.toBe(thrown);

    live.calls[1].resolve({ at: '/a' });
    await restored;

    expect(instance.snapshot({ records: true }).route).toBe('/a');
    expect(instance.t('live.at')).toBe('/a');
  });

  it('shows what the request an undo puts back fetched of a loader with `cache: false` before the undo, while its load is still in flight', async () => {
    const live = held();
    const slow = held();
    const guard = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'live', locale: 'en', cache: false, loader: live.loader },
        { namespace: 'slow', locale: 'en', routes: ['/a'], loader: slow.loader },
        { namespace: 'guarded', locale: 'en', routes: ['/b'], loader: guard.loader },
      ],
    });
    const opened = instance.loadTranslations('en', '/');

    live.calls[0].resolve({ at: '/' });
    await opened;

    const restored = instance.setRoute('/a');

    live.calls[1].resolve({ at: '/a' });
    await macrotask();

    const undone = instance.setRoute('/b');

    live.calls[2].resolve({ at: '/b' });
    guard.calls[0].reject(thrown);
    await expect(undone).rejects.toBe(thrown);

    slow.calls[0].resolve({ ok: 'yes' });
    await restored;

    expect(live.loader).toHaveBeenCalledTimes(3);
    expect(instance.snapshot({ records: true }).route).toBe('/a');
    expect(instance.t('live.at')).toBe('/a');
  });

  it('shows what the undone call\'s load delivered of a loader with `cache: false` once the load of the request the undo puts back has settled', async () => {
    const live = held();
    const guard = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'live', locale: 'en', cache: false, loader: live.loader },
        { namespace: 'guarded', locale: 'en', routes: ['/b'], loader: guard.loader },
      ],
    });
    const opened = instance.loadTranslations('en', '/');

    live.calls[0].resolve({ at: '/' });
    await opened;

    const restored = instance.setRoute('/a');
    const undone = instance.setRoute('/b');

    live.calls[2].resolve({ at: '/b' });
    live.calls[1].resolve({ at: '/a' });
    await restored;

    guard.calls[0].reject(thrown);
    await expect(undone).rejects.toBe(thrown);
    await macrotask();

    expect(live.loader).toHaveBeenCalledTimes(3);
    expect(instance.snapshot({ records: true }).route).toBe('/a');
    expect(instance.t('live.at')).toBe('/b');
  });

  it.each([
    ['fails soft', new Error('flaky')],
    ['throws control flow', new Redirect(307, '/login')],
  ])('fetches again for a trigger arriving after a load released, before it settled, when a loader %s', async (_, thrown) => {
    let armed = true;
    let arriving: Promise<void> | undefined;
    const flaky = throwingWhen(() => flaky.mock.calls.length === 1, thrown, () => ({ ok: 'yes' }));
    const instance: I18n = new i18n({
      parser,
      // Runs as the settle step applies what the load delivered — after the
      // load left the loads in flight, before its promise settles.
      preprocess: (translations) => {
        if (armed) {
          armed = false;
          queueMicrotask(() => { arriving = instance.loadTranslations('en', '/'); });
        }

        return translations;
      },
      loaders: [common, { namespace: 'flaky', locale: 'en', loader: flaky }],
    });

    await instance.loadTranslations('en', '/', { activate: false }).catch(() => undefined);
    await arriving;

    expect(flaky).toHaveBeenCalledTimes(2);
    expect(instance.locale).toBe('en');
  });

  it('keeps what a hand-off set while a rejected load was in flight', async () => {
    const guarded = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({ parser, loaders: [common, { namespace: 'guarded', locale: 'en', routes: ['/account'], loader: guarded.loader }] });

    await instance.loadTranslations('en', '/');
    const load = instance.setRoute('/account');
    instance.hydrate({ translations: {}, locale: 'en', route: '/other' });
    guarded.calls[0].reject(thrown);

    await expect(load).rejects.toBe(thrown);
    expect(instance.snapshot({ records: true }).route).toBe('/other');
  });

  it('drops what a rejected load fetched once a later route asks that loader for other params', async () => {
    const item = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [{ namespace: 'item', locale: 'en', routes: items, loader: item.loader }, { ...throwing(thrown), routes: ['/item/2'] }],
    });

    await instance.setLocale('en');
    const first = instance.setRoute('/item/2');
    const second = instance.setRoute('/item/3');

    item.calls[1].resolve({ id: '3' });
    await second;
    item.calls[0].resolve({ id: '2' });

    await expect(first).rejects.toBe(thrown);
    expect(instance.translations.en).toEqual({ 'item.id': '3' });
    expect(instance.locale).toBe('en');
  });

  it('resolves a load superseded by a request for another locale, discarding its control flow', async () => {
    const thrown = new HttpError(403, { message: 'Forbidden' });
    const fr = held();
    const instance = new i18n({
      parser,
      loaders: [
        commonOf('en'),
        { namespace: 'common', locale: 'fr', loader: fr.loader },
        commonOf('de'),
      ],
    });

    await instance.loadTranslations('en', '/');
    const switched = instance.setLocale('fr');
    await instance.setLocale('de');
    fr.calls[0].reject(thrown);

    await switched;

    expect(instance.locale).toBe('de');
    expect(reported(thrown)).toHaveLength(0);
  });

  it.each([
    ['control flow', () => new HttpError(404, { message: 'Not Found' }), 0],
    ['a failure', () => new TypeError('Failed to fetch'), 1],
  ])('leaves the activation to the load of the params the route asks for, whatever the replaced one threw: %s', async (_, make, reports) => {
    const item = held();
    const thrown = make();
    const instance = new i18n({ parser, loaders: [{ namespace: 'item', locale: 'en', routes: items, loader: item.loader }] });

    const first = instance.loadTranslations('en', '/item/1');
    const second = instance.setRoute('/item/2');

    item.calls[0].reject(thrown);
    await first;

    expect(instance.locale).toBeUndefined();
    expect(reported(thrown)).toHaveLength(reports);

    item.calls[1].resolve({ id: '2' });
    await second;

    expect(instance.locale).toBe('en');
    expect(instance.translations.en).toEqual({ 'item.id': '2' });
  });

  it('rejects a warm load while another locale is requested', async () => {
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({ parser, loaders: [commonOf('de'), throwing(thrown)] });

    await instance.loadTranslations('de', '/');

    await expect(instance.loadTranslations('en', '/', { activate: false })).rejects.toBe(thrown);
    expect(instance.locale).toBe('de');
  });

  it('rejects a warm load of params the route does not ask for', async () => {
    const thrown = new HttpError(404, { message: 'Not Found' });
    const instance = new i18n({
      parser,
      loaders: [{
        namespace: 'item',
        locale: 'en',
        routes: items,
        loader: throwingWhen(({ params }) => params.id === '2', thrown),
      }],
    });

    await instance.loadTranslations('en', '/item/1');

    await expect(instance.loadTranslations('en', '/item/2', { activate: false })).rejects.toBe(thrown);
    expect(instance.translations.en).toEqual({ 'item.id': '1' });
  });

  it('keeps what a rejected warm load fetched for a loader no activating trigger asked for', async () => {
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [common, commonOf('de'), { ...throwing(thrown), locale: 'de' }],
    });

    await instance.loadTranslations('en', '/');

    await expect(instance.loadTranslations('de', '/', { activate: false })).rejects.toBe(thrown);
    expect(instance.translations.de).toEqual({ 'common.a': 'de' });
    expect(instance.locale).toBe('en');
  });

  it('leaves the request alone when a warm load rejects', async () => {
    const de = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [common, { namespace: 'common', locale: 'de', loader: de.loader }, { ...throwing(thrown), routes: ['/account'] }],
    });

    await instance.loadTranslations('en', '/');
    const switched = instance.setLocale('de');

    await expect(instance.loadNamespace('guarded', 'en')).rejects.toBe(thrown);
    de.calls[0].resolve({ a: 'de' });
    await switched;

    expect(instance.locale).toBe('de');
  });

  it.each([
    ['`loadTranslations()` with `activate: false`', (instance: I18n) => instance.loadTranslations('en', '/about', { activate: false })],
    ['`loadNamespace()`', (instance: I18n) => instance.loadNamespace('about', 'en')],
  ])('keeps a warm call out of the calls a failed one is undone behind: %s', async (_, warm) => {
    const de = held();
    const about = vi.fn(async () => ({ b: 'en' }));
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [commonOf('en'), { namespace: 'about', locale: 'en', routes: ['/about'], loader: about }, { namespace: 'common', locale: 'de', loader: de.loader }],
    });

    await instance.loadTranslations('en', '/');
    const switched = instance.setLocale('de');
    await warm(instance);
    de.calls[0].reject(thrown);
    await expect(switched).rejects.toBe(thrown);

    await instance.setRoute('/about');

    expect(de.loader).toHaveBeenCalledTimes(1);
    expect(about).toHaveBeenCalledTimes(1);
    expect(instance.locale).toBe('en');
  });

  it('rejects a warm load, and undoes the activating call that joined it', async () => {
    const de = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({ parser, loaders: [common, { namespace: 'common', locale: 'de', loader: de.loader }] });

    await instance.loadTranslations('en', '/');
    const warm = instance.loadTranslations('de', '/', { activate: false });
    const joined = instance.setLocale('de');

    expect(joined).toBe(warm);
    expect(instance.loading).toBe(true);

    de.calls[0].reject(thrown);

    await expect(joined).rejects.toBe(thrown);
    expect(instance.loading).toBe(false);
    expect(instance.locale).toBe('en');

    await instance.setRoute('/');

    expect(de.loader).toHaveBeenCalledTimes(1);
  });

  it('resolves a warm load an activating trigger joined once another locale is asked for', async () => {
    const de = held();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      loaders: [common, { namespace: 'common', locale: 'de', loader: de.loader }, commonOf('fr')],
    });

    await instance.loadTranslations('en', '/');
    const warm = instance.loadTranslations('de', '/', { activate: false });
    void instance.setLocale('de');
    await instance.setLocale('fr');

    de.calls[0].reject(thrown);

    await warm;
    expect(instance.locale).toBe('fr');
    expect(reported(thrown)).toHaveLength(0);
  });

  it('rejects with the control flow when applying what the other loaders delivered throws, and reports both', async () => {
    const thrown = new Redirect(307, '/login');
    const failure = new Error('preprocess boom');
    const de = vi.fn(async () => ({ a: 'de' }));
    let fail = false;
    const instance = new i18n({
      parser,
      preprocess: (input) => { if (fail) throw failure; return input; },
      loaders: [common, { namespace: 'common', locale: 'de', loader: de }, { ...throwing(thrown), locale: 'de' }],
    });

    await instance.loadTranslations('en', '/');
    fail = true;

    await expect(instance.setLocale('de')).rejects.toBe(thrown);
    expect(reported(failure).map(({ message }) => message)).toEqual(['[i18n]: Failed to load translations for \'de\' locale and \'/\' route.']);
    expect(reported(thrown)).toHaveLength(1);

    fail = false;
    await instance.setRoute('/');

    expect(de).toHaveBeenCalledTimes(1);
    expect(instance.locale).toBe('en');
  });

  it('records no loader whose data a custom `preprocess` failed on while another loader threw control flow', async () => {
    const thrown = new Redirect(303, '/login');
    const a = vi.fn(async () => ({ x: 'X' }));
    let fail = true;
    const instance = new i18n({
      parser,
      preprocess: (input) => { if (fail) throw new Error('preprocess boom'); return input; },
      loaders: [{ namespace: 'a', locale: 'en', loader: a }, { ...throwing(thrown), routes: ['/admin'] }],
    });

    await expect(instance.loadTranslations('en', '/admin')).rejects.toBe(thrown);
    expect(instance.rawTranslations).toEqual({});

    fail = false;
    await instance.setRoute('/');

    expect(a).toHaveBeenCalledTimes(2);
    expect(instance.translations.en).toEqual({ a: { x: 'X' } });
    expect(instance.locale).toBe('en');
  });

  it('names no route when a load without one fails', async () => {
    const failure = new Error('preprocess boom');
    const instance = new i18n();

    await expect(instance.loadConfig({ parser, initLocale: 'en', preprocess: () => { throw failure; }, loaders: [commonOf('en')] })).rejects.toBe(failure);
    expect(reported(failure).map(({ message }) => message)).toEqual(['[i18n]: Failed to load translations for \'en\' locale.']);
  });

  it('reports discarded control flow at the `debug` level, and no undo for a first request, which stands', async () => {
    const debug = vi.fn();
    const first = held();
    const severed = new Redirect(307, '/first');
    const outranked = new Redirect(307, '/third');
    const instance = new i18n({
      parser,
      log: { level: 'debug', logger: { debug, error: () => {}, warn: () => {} } },
      loaders: [
        { namespace: 'first', locale: 'en', loader: first.loader },
        { ...throwing(new Redirect(307, '/second')), namespace: 'second' },
        { ...throwing(outranked), namespace: 'third' },
      ],
    });

    const load = instance.loadTranslations('en', '/');
    instance.invalidate('en', 'first');
    first.calls[0].reject(severed);

    await expect(load).rejects.toBeInstanceOf(Redirect);
    expect(debug).toHaveBeenCalledWith('[i18n]: Discarding what the \'en\' > \'first\' loader threw: an invalidation or destroy() severed it.', severed);
    expect(debug).toHaveBeenCalledWith('[i18n]: Discarding what the \'en\' > \'third\' loader threw: the load rejects with what the \'en\' > \'second\' loader threw.', outranked);
    expect(debug).not.toHaveBeenCalledWith(expect.stringContaining('Undoing'));
  });

  it('reports what an undo puts back at the `debug` level', async () => {
    const debug = vi.fn();
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({
      parser,
      log: { level: 'debug', logger: { debug, error: () => {}, warn: () => {} } },
      loaders: [commonOf('de'), { ...throwing(thrown), locale: 'de', routes: ['/admin'] }, { ...throwing(thrown), locale: 'en' }],
    });

    await instance.loadTranslations('de', '/');
    await expect(instance.setRoute('/admin')).rejects.toBe(thrown);
    await expect(instance.setLocale('en')).rejects.toBe(thrown);

    expect(debug.mock.calls.map(([message]) => message).filter((message) => `${message}`.includes('Undoing'))).toEqual([
      '[i18n]: Undoing the failed calls: the request is back to \'de\' locale on \'/\' route.',
      '[i18n]: Undoing the failed calls: the request is back to \'de\' locale on \'/\' route.',
    ]);
  });

  it('reports why a replaced load discards its control flow at the `debug` level', async () => {
    const debug = vi.fn();
    const fr = held();
    const item = held();
    const toLocale = new Redirect(307, '/fr');
    const toParams = new HttpError(404, { message: 'Not Found' });
    const instance = new i18n({
      parser,
      log: { level: 'debug', logger: { debug, error: () => {}, warn: () => {} } },
      loaders: [commonOf('en'), { namespace: 'common', locale: 'fr', loader: fr.loader }, { namespace: 'item', locale: 'en', routes: items, loader: item.loader }],
    });

    await instance.loadTranslations('en', '/');
    const switched = instance.setLocale('fr');
    await instance.setLocale('en');
    fr.calls[0].reject(toLocale);
    await switched;

    const replaced = instance.setRoute('/item/1');
    const current = instance.setRoute('/item/2');
    item.calls[0].reject(toParams);
    await replaced;
    item.calls[1].resolve({ id: '2' });
    await current;

    expect(debug).toHaveBeenCalledWith('[i18n]: Discarding what the \'fr\' > \'common\' loader threw: another locale was asked for.', toLocale);
    expect(debug).toHaveBeenCalledWith('[i18n]: Discarding what the \'en\' > \'item\' loader threw: other params were asked for.', toParams);
  });

  it('only reports the control flow of a load that assigning `locale` started', async () => {
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({ parser, loaders: [commonOf('en'), { ...throwing(thrown), locale: 'de' }] });

    await instance.loadTranslations('en', '/');
    instance.locale = 'de';

    await vi.waitFor(() => expect(reported(thrown)).toHaveLength(1));
    expect(instance.locale).toBe('en');
  });

  it('reports a rejection of the `initLocale` load once', async () => {
    const thrown = new Redirect(307, '/login');
    const instance = new i18n({ parser, initLocale: 'en', loaders: [throwing(thrown)] });

    await expect(instance.loadTranslations('en')).rejects.toBe(thrown);

    expect(reported(thrown)).toHaveLength(1);
  });

  it('rejects `loadConfig()` with a rejection of its `initLocale` load, reported once', async () => {
    const thrown = new Redirect(307, '/login');
    const instance = new i18n();

    await expect(instance.loadConfig({ parser, initLocale: 'en', loaders: [throwing(thrown)] })).rejects.toBe(thrown);

    expect(reported(thrown)).toHaveLength(1);
  });

  describe.skipIf(!effectsRun)('called from an effect', () => {
    it.each([
      ['assigns `locale`', (instance: I18n) => { instance.locale = 'fr'; }],
      ['calls `setLocale()`', (instance: I18n) => { void instance.setLocale('fr'); }],
      ['calls `loadTranslations()`', (instance: I18n) => { void instance.loadTranslations('fr', '/'); }],
      ['calls `setRoute()`', (instance: I18n) => { void instance.setRoute('/admin'); }],
    ])('runs once when it %s and a loader throws control flow', async (_, call) => {
      const thrown: unknown = new HttpError(404, { message: 'Not Found' });
      // Paced by a macrotask, so running again would show in the count
      // rather than starve the timers.
      const guard = vi.fn(async () => { await macrotask(); throw thrown; });
      const instance = new i18n({
        parser,
        loaders: [
          commonOf('en'),
          commonOf('fr'),
          { namespace: 'guarded', locale: 'fr', loader: guard },
          { namespace: 'guarded', locale: 'en', routes: ['/admin'], loader: guard },
        ],
      });

      await instance.loadTranslations('en', '/');
      const stop = effect(() => call(instance));

      await vi.waitFor(() => expect(reported(thrown)).toHaveLength(1));
      await macrotask();
      await macrotask();
      stop();

      expect(guard).toHaveBeenCalledTimes(1);
      expect(instance.locale).toBe('en');
      expect(instance.snapshot({ records: true }).route).toBe('/');
    });

    it('does not run again to put back its route after a later `setRoute()`', async () => {
      const instance = new i18n({ parser, loaders: [common] });

      const stop = effect(() => { void instance.loadTranslations('en', '/'); });
      await instance.setRoute('/other');
      flushSync();
      stop();

      expect(instance.snapshot({ records: true }).route).toBe('/other');
    });

    it('runs once when it calls `loadNamespace()` for a loader with `cache: false`', async () => {
      const panel = vi.fn(async () => { await macrotask(); return { title: 'Panel' }; });
      const instance = new i18n({ parser, loaders: [common, { namespace: 'panel', locale: 'en', cache: false, loader: panel }] });

      await instance.loadTranslations('en', '/');
      panel.mockClear();
      const stop = effect(() => { void instance.loadNamespace('panel'); });

      await vi.waitFor(() => expect(instance.rawTranslations.en).toHaveProperty('panel'));
      await macrotask();
      await macrotask();
      stop();

      expect(panel).toHaveBeenCalledTimes(1);
    });

    it('loads a namespace again for the locale it passes once the locale switches', async () => {
      const panel = vi.fn(async ({ locale }: Loader.Props) => ({ title: `Panel ${locale}` }));
      const instance = new i18n({
        parser,
        loaders: [
          commonOf('en'),
          commonOf('cs'),
          { namespace: 'panel', locale: ['en', 'cs'], routes: ['/panel'], loader: panel },
        ],
      });

      await instance.loadTranslations('en', '/');
      const stop = effect(() => { void instance.loadNamespace('panel', instance.locale); });

      await vi.waitFor(() => expect(instance.rawTranslations.en).toHaveProperty('panel'));
      await instance.setLocale('cs');
      flushSync();
      await vi.waitFor(() => expect(instance.rawTranslations.cs).toHaveProperty('panel'));
      stop();

      expect(panel).toHaveBeenCalledTimes(2);
    });

    it('runs once when it calls `loadConfig()` with translations', () => {
      const instance = new i18n({ parser });
      let runs = 0;

      const stop = effect(() => {
        runs += 1;
        void instance.loadConfig({ parser, translations: { en: { seed: 'Seed' } } });
      });
      stop();

      expect(runs).toBe(1);
      expect(instance.rawTranslations.en).toEqual({ seed: 'Seed' });
    });

    it('runs once when it calls `addTranslations()`', () => {
      const instance = new i18n({ parser });
      let runs = 0;

      const stop = effect(() => {
        runs += 1;
        instance.addTranslations({ en: { seed: 'Seed' } });
      });
      stop();

      expect(runs).toBe(1);
      expect(instance.rawTranslations.en).toEqual({ seed: 'Seed' });
    });

    it('runs once when it calls `hydrate()`', () => {
      const instance = new i18n({ parser, loaders: [common] });
      let runs = 0;

      const stop = effect(() => {
        runs += 1;
        instance.hydrate({ translations: { en: { common: { greeting: 'Hello' } } }, locale: 'en', route: '/' });
      });
      stop();

      expect(runs).toBe(1);
      expect(instance.locale).toBe('en');
      expect(instance.rawTranslations.en).toEqual({ common: { greeting: 'Hello' } });
    });
  });

  it('rejects a load resumed after an invalidation as any other, reported once', async () => {
    const thrown = new Redirect(307, '/login');
    const guarded = held();
    const instance = new i18n({
      parser,
      loaders: [commonOf('de'), { namespace: 'guarded', locale: 'en', loader: guarded.loader }],
    });

    await instance.loadTranslations('de', '/');
    const load = instance.setLocale('en');
    const joined = instance.setRoute('/');

    expect(joined).toBe(load);

    instance.invalidate('en');
    guarded.calls[0].resolve({ title: 'stale' });

    await vi.waitFor(() => expect(guarded.calls).toHaveLength(2));
    guarded.calls[1].reject(thrown);

    await expect(load).rejects.toBe(thrown);
    expect(reported(thrown)).toHaveLength(1);

    const next = instance.setRoute('/');

    expect(guarded.loader).toHaveBeenCalledTimes(2);
    await next;
    expect(instance.locale).toBe('de');
  });

  describe('a call whose data a custom `preprocess` fails on', () => {
    const failure = new Error('preprocess boom');
    const item = (locale: string, bad = '') => ({
      namespace: 'item', locale, routes: items,
      loader: vi.fn(async ({ params }: Loader.Props) => ({ title: params.id === bad ? 'bad' : `${locale} ${params.id}` })),
    });
    const config = (...loaders: Array<ReturnType<typeof item> | Loader.LoaderModule>) => ({
      parser,
      preprocess: (input: any) => {
        if (JSON.stringify(input).includes('"bad"')) throw failure;

        return toDotNotation(input) ?? {};
      },
      loaders,
    });

    // `en` shows item 1, after which `cs` is active on it and `en`'s item 2
    // is parked, so a call for it has nothing left to fetch.
    const parkedBad = async () => {
      const cs = item('cs');
      const en = item('en', '2');
      const instance = new i18n(config(cs, en));

      await instance.loadTranslations('en', '/item/1');
      await instance.loadTranslations('cs', '/item/1');
      await instance.loadTranslations('en', '/item/2', { activate: false });

      return { instance, cs, en };
    };

    it('rejects, and never throws, when what it applies at once fails, reporting it once', async () => {
      const { instance } = await parkedBad();
      let load: Promise<void> | undefined;

      expect(() => { load = instance.loadTranslations('en', '/item/2'); }).not.toThrow();
      await expect(load).rejects.toBe(failure);
      expect(reported(failure).map(({ message }) => message)).toEqual(['[i18n]: Failed to load translations for \'en\' locale and \'/item/2\' route.']);
      expect(instance.locale).toBe('cs');
    });

    it('throws nothing out of an assignment of `locale` whose data fails at once', async () => {
      const { instance } = await parkedBad();

      await instance.setRoute('/item/2');
      expect(() => { instance.locale = 'en'; }).not.toThrow();
      await vi.waitFor(() => expect(reported(failure)).toHaveLength(1));
      expect(instance.locale).toBe('cs');
    });

    it.each([
      ['what it applies at once', async () => {
        const { instance, cs } = await parkedBad();

        return { instance, cs, load: instance.loadTranslations('en', '/item/2') };
      }],
      ['what its load fetched', async () => {
        const cs = item('cs');
        const instance = new i18n(config(cs, item('en', '2')));

        await instance.loadTranslations('cs', '/item/1');

        return { instance, cs, load: instance.loadTranslations('en', '/item/2') };
      }],
    ])('puts back the locale it replaced when %s fails, while its route stands, and loads that locale there', async (_, start) => {
      const { instance, cs, load } = await start();

      await expect(load).rejects.toBe(failure);
      await vi.waitFor(() => expect(instance.loading).toBe(false));
      expect(instance.translations.cs).toEqual({ 'item.title': 'cs 2' });
      expect(cs.loader).toHaveBeenLastCalledWith(expect.objectContaining({ params: { id: '2' } }));
      expect(instance.locale).toBe('cs');
    });

    it('rejects with the control flow when an undo puts back a request whose parked data fails to apply', async () => {
      const thrown = new Redirect(307, '/login');
      const gates: Array<(data: { title: string }) => void> = [];
      const de = {
        namespace: 'item', locale: 'de', routes: items,
        loader: async ({ params }: Loader.Props) => (params.id === '1' ? { title: 'de 1' } : new Promise<{ title: string }>((resolve) => { gates.push(resolve); })),
      };
      const fr = held();
      const instance = new i18n(config(de, { namespace: 'common', locale: 'fr', loader: fr.loader }));

      await instance.loadTranslations('de', '/item/1');

      const route = instance.setRoute('/item/2');
      const locale = instance.setLocale('fr');

      gates[0]({ title: 'bad' });
      await route;
      fr.calls[0].reject(thrown);

      await expect(locale).rejects.toBe(thrown);
      expect(reported(failure)).toHaveLength(1);
      expect(instance.locale).toBe('de');
      expect(instance.translations.de).toEqual({ 'item.title': 'de 1' });
    });

    it('activates nothing when an undo puts back a locale whose parked data fails to apply', async () => {
      const thrown = new Redirect(307, '/login');
      const gates: Array<(data: { title: string }) => void> = [];
      const de = {
        namespace: 'item', locale: 'de', routes: items,
        loader: async ({ params }: Loader.Props) => (params.id === '1' ? { title: 'de 1' } : new Promise<{ title: string }>((resolve) => { gates.push(resolve); })),
      };
      const fr = held();
      const instance = new i18n(config(item('cs'), de, { namespace: 'common', locale: 'fr', loader: fr.loader }));

      await instance.loadTranslations('de', '/item/1');
      await instance.loadTranslations('cs', '/item/1');

      const switched = instance.loadTranslations('de', '/item/2');
      const locale = instance.setLocale('fr');

      gates[0]({ title: 'bad' });
      await switched;
      fr.calls[0].reject(thrown);

      await expect(locale).rejects.toBe(thrown);
      expect(reported(failure)).toHaveLength(1);
      expect(instance.locale).toBe('cs');
    });

    it.each([
      ['whose control flow rejects it', '/login', [/^\/login$/]],
      ['whose control flow it discarded', '/login/1', [/^\/login\/(?<id>\d+)$/]],
    ])('keeps its route when an earlier failed call %s is undone with it', async (_, login, routes) => {
      const thrown = new Redirect(307, '/login');
      const gates: Array<(data: { title: string }) => void> = [];
      const en = {
        namespace: 'item', locale: 'en', routes: items,
        loader: async ({ params }: Loader.Props) => (params.id === '1' ? { title: 'en 1' } : new Promise<{ title: string }>((resolve) => { gates.push(resolve); })),
      };
      const guard = held();
      const cs = item('cs');
      const instance = new i18n(config(en, { namespace: 'guard', locale: 'en', routes, loader: guard.loader }, cs));

      await instance.loadTranslations('en', '/item/1');

      const guarded = instance.setRoute(login);
      const route = instance.setRoute('/item/2');

      guard.calls[0].reject(thrown);
      await guarded.catch(() => undefined);
      gates[0]({ title: 'bad' });
      await expect(route).rejects.toBe(failure);

      await instance.setLocale('cs');
      expect(cs.loader).toHaveBeenCalledOnce();
      expect(cs.loader).toHaveBeenCalledWith(expect.objectContaining({ params: { id: '2' } }));
      expect(instance.translations.cs).toEqual({ 'item.title': 'cs 2' });
    });

    it('keeps its route, and loads nothing again, when a later call\'s control flow undoes it', async () => {
      const thrown = new Redirect(307, '/login');
      const gates: Array<(data: { title: string }) => void> = [];
      const en = {
        namespace: 'item', locale: 'en', routes: [/^\/item\/(?<id>\d+)$/, /^\/alt\/(?<id>\d+)$/],
        loader: vi.fn(async ({ params }: Loader.Props) => (params.id === '1' ? { title: 'en 1' } : new Promise<{ title: string }>((resolve) => { gates.push(resolve); }))),
      };
      const guard = held();
      const cs = item('cs');
      const instance = new i18n(config(en, { namespace: 'guard', locale: 'en', routes: [/^\/alt\/\d+$/], loader: guard.loader }, cs));

      await instance.loadTranslations('en', '/item/1');

      const route = instance.setRoute('/item/2');
      const guarded = instance.setRoute('/alt/2');

      gates.forEach((resolve) => { resolve({ title: 'bad' }); });
      await expect(route).rejects.toBe(failure);
      guard.calls[0].reject(thrown);
      await expect(guarded).rejects.toBe(thrown);
      await vi.waitFor(() => expect(instance.loading).toBe(false));
      expect(en.loader.mock.calls.filter(([{ route: called }]) => called === '/item/2')).toHaveLength(1);

      await instance.setLocale('cs');
      expect(cs.loader).toHaveBeenCalledOnce();
      expect(cs.loader).toHaveBeenCalledWith(expect.objectContaining({ params: { id: '2' } }));
    });

    it('keeps its route when a call before it fails with control flow', async () => {
      const thrown = new Redirect(307, '/login');
      const gate = held();
      const cs = {
        namespace: 'item', locale: 'cs', routes: items,
        loader: async ({ params }: Loader.Props) => (params.id === '1' ? gate.loader() : { title: 'bad' }),
      };
      const de = item('de');
      const instance = new i18n(config(item('en'), cs, de));

      await instance.loadTranslations('en', '/item/1');

      const locale = instance.setLocale('cs');
      const route = instance.setRoute('/item/2');

      await expect(route).rejects.toBe(failure);
      gate.calls[0].reject(thrown);
      await locale.catch(() => undefined);
      await vi.waitFor(() => expect(instance.loading).toBe(false));
      expect(instance.locale).toBe('en');

      await instance.setLocale('de');
      expect(de.loader).toHaveBeenCalledOnce();
      expect(de.loader).toHaveBeenCalledWith(expect.objectContaining({ params: { id: '2' } }));
    });

    it('fetches again what another load failed to apply from what both claimed', async () => {
      let fetched = 0;
      const en = {
        namespace: 'item', locale: 'en', routes: [/^\/item\/(?<id>\d+)$/, /^\/alt\/(?<id>\d+)$/],
        loader: async ({ params }: Loader.Props) => {
          if (params.id !== '2') return { title: `en ${params.id}` };

          fetched += 1;

          return { title: fetched === 1 ? 'bad' : 'en 2' };
        },
      };
      const onItem = held();
      const onAlt = held();
      const instance = new i18n(config(
        en,
        { namespace: 'onItem', locale: 'en', routes: [/^\/item\/\d+$/], cache: false, loader: onItem.loader },
        { namespace: 'onAlt', locale: 'en', routes: [/^\/alt\/\d+$/], cache: false, loader: onAlt.loader },
      ));

      const opened = instance.loadTranslations('en', '/alt/1');

      onAlt.calls[0].resolve({ text: 'alt' });
      await opened;

      const warm = instance.loadTranslations('en', '/item/2', { activate: false });

      onItem.calls[0].resolve({ text: 'item' });
      await warm;

      const route = instance.setRoute('/item/2');
      const other = instance.setRoute('/alt/2');

      onItem.calls[1].resolve({ text: 'item' });
      await expect(route).rejects.toBe(failure);
      onAlt.calls[1].resolve({ text: 'alt' });
      await other;

      expect(fetched).toBe(2);
      expect(instance.translations.en['item.title']).toBe('en 2');
    });

    it('keeps parked what it did not apply when a sibling\'s data fails', async () => {
      const en = item('en');
      const sibling = held();
      const instance = new i18n(config(en, { namespace: 'sibling', locale: 'en', routes: [/^\/item\/2$/], cache: false, loader: sibling.loader }));

      await instance.loadTranslations('en', '/item/1');

      const route = instance.setRoute('/item/2');

      await instance.setRoute('/item/3');
      sibling.calls[0].resolve({ text: 'bad' });
      await expect(route).rejects.toBe(failure);

      const again = instance.setRoute('/item/2');

      sibling.calls[1].resolve({ text: 'fine' });
      await again;

      expect(en.loader.mock.calls.filter(([{ params }]) => params.id === '2')).toHaveLength(1);
    });

    it('fetches nothing when the route shown is asked for again', async () => {
      const en = item('en', '2');
      const instance = new i18n(config(en));

      await instance.loadTranslations('en', '/item/1');
      await expect(instance.setRoute('/item/2')).rejects.toBe(failure);
      await instance.setRoute('/item/1');

      expect(en.loader).toHaveBeenCalledTimes(2);
      expect(instance.translations.en).toEqual({ 'item.title': 'en 1' });
    });

    it('fetches nothing again when an undo goes back to an earlier call whose data failed to apply', async () => {
      const held = (locale: string, bad = '', instant = '') => {
        const gates: Array<() => void> = [];
        const loader = vi.fn(({ params }: Loader.Props) => new Promise<{ title: string }>((resolve) => {
          const data = { title: params.id === bad ? 'bad' : `${locale} ${params.id}` };

          if (params.id === instant) resolve(data);
          else gates.push(() => { resolve(data); });
        }));

        return { descriptor: { namespace: 'item', locale, routes: items, loader }, loader, gates };
      };
      const en = held('en', '2', '1');
      const de = held('de');
      const instance = new i18n({ ...config(en.descriptor, de.descriptor), fallbackLocale: 'en' });

      await instance.loadTranslations('en', '/item/1');

      const route = instance.setRoute('/item/2');
      const locale = instance.setLocale('de');

      en.gates[0]();
      await expect(route).rejects.toBe(failure);
      de.gates.forEach((open) => { open(); });
      await expect(locale).rejects.toBe(failure);
      await new Promise((resolve) => { setTimeout(resolve); });
      en.gates.slice(1).forEach((open) => { open(); });
      await vi.waitFor(() => expect(instance.loading).toBe(false));

      const back = instance.setRoute('/item/1');

      en.gates.slice(2).forEach((open) => { open(); });
      await back;

      expect(en.loader.mock.calls.map(([{ params }]) => params.id)).toEqual(['1', '2']);
      expect(instance.locale).toBe('en');
      expect(instance.translations.en).toEqual({ 'item.title': 'en 1' });
    });

    it('loads the locale an undo of `setLocale()` puts back when its data was invalidated meanwhile', async () => {
      let open = () => {};
      const en = item('en');
      const de = { ...item('de'), loader: vi.fn(() => new Promise<{ title: string }>((resolve) => { open = () => { resolve({ title: 'bad' }); }; })) };
      const instance = new i18n(config(en, de));

      await instance.loadTranslations('en', '/item/1');

      const locale = instance.setLocale('de');

      await vi.waitFor(() => expect(de.loader).toHaveBeenCalledTimes(1));
      instance.invalidate('en');
      open();
      await expect(locale).rejects.toBe(failure);
      await vi.waitFor(() => expect(instance.loading).toBe(false));

      expect(en.loader).toHaveBeenCalledTimes(2);
      expect(instance.locale).toBe('en');
      expect(instance.translations.en).toEqual({ 'item.title': 'en 1' });
    });

    it('fetches nothing again when an undo puts back the request that failed, spelled otherwise', async () => {
      const en = {
        namespace: 'item', locale: 'en', routes: items,
        loader: vi.fn(async ({ params }: Loader.Props) => ({ title: en.loader.mock.calls.length > 1 ? 'bad' : `en ${params.id}` })),
      };
      const instance = new i18n(config(en));

      await instance.loadTranslations('EN', '/item/1');
      instance.invalidate('en');
      await expect(instance.setLocale('en')).rejects.toBe(failure);
      await vi.waitFor(() => expect(instance.loading).toBe(false));
      await new Promise((resolve) => { setTimeout(resolve); });

      expect(en.loader).toHaveBeenCalledTimes(2);
      expect(instance.locale).toBe('en');
      expect(instance.translations.en).toEqual({ 'item.title': 'en 1' });
    });

    it('loads the request an undo puts back on the route that stands when no call asked for it there', async () => {
      const gates: Array<() => void> = [];
      const gated = () => new Promise<{ title: string }>((resolve) => { gates.push(() => { resolve({ title: 'bad' }); }); });
      const enB = vi.fn(async () => ({ title: 'en b' }));
      const instance = new i18n(config(
        { namespace: 'common', locale: 'en', loader: async () => ({ hi: 'en' }) },
        { namespace: 'common', locale: 'de', loader: async () => ({ hi: 'de' }) },
        { namespace: 'x', locale: 'en', routes: [/^\/x$/], loader: gated },
        { namespace: 'b', locale: 'de', routes: [/^\/b$/], loader: gated },
        { namespace: 'b', locale: 'en', routes: [/^\/b$/], loader: enB },
      ));

      await instance.loadTranslations('en', '/a');

      const route = instance.setRoute('/x');
      const locale = instance.loadTranslations('de', '/b');

      await vi.waitFor(() => expect(gates).toHaveLength(2));
      gates[0]();
      await expect(route).rejects.toBe(failure);
      gates[1]();
      await expect(locale).rejects.toBe(failure);
      await vi.waitFor(() => expect(instance.loading).toBe(false));
      await new Promise((resolve) => { setTimeout(resolve); });

      expect(enB).toHaveBeenCalledTimes(1);
      expect(instance.locale).toBe('en');
      expect(instance.translations.en).toEqual({ 'common.hi': 'en', 'b.title': 'en b' });
    });

    it('wants the params of the route that stands when an undo goes back to a call whose control flow was discarded', async () => {
      const guard = held();
      const cs = held();
      let twos = 0;
      const en = {
        namespace: 'item', locale: 'en', routes: items,
        loader: vi.fn(async ({ params }: Loader.Props) => {
          if (params.id !== '2') return { title: `en ${params.id}` };

          twos += 1;

          return twos === 1 ? guard.loader() : { title: 'en 2' };
        }),
      };
      const instance = new i18n(config(en, { namespace: 'item', locale: 'cs', routes: items, loader: cs.loader }));

      await instance.loadTranslations('en', '/item/1');

      const route = instance.setRoute('/item/2');
      const locale = instance.setLocale('cs');

      await vi.waitFor(() => expect(guard.calls).toHaveLength(1));
      guard.calls[0].reject(new Redirect(307, '/login'));
      await route;
      await vi.waitFor(() => expect(cs.calls).toHaveLength(1));
      cs.calls[0].resolve({ title: 'bad' });
      await expect(locale).rejects.toBe(failure);
      await vi.waitFor(() => expect(instance.loading).toBe(false));
      await instance.loadTranslations('en', '/item/2', { activate: false });

      expect(instance.locale).toBe('en');
      expect(instance.translations.en).toEqual({ 'item.title': 'en 2' });
      expect(en.loader).toHaveBeenCalledTimes(3);
    });

    it('wants the params of the route that stands once its data failed to apply', async () => {
      let twos = 0;
      const en = {
        namespace: 'item', locale: 'en', routes: items,
        loader: vi.fn(async ({ params }: Loader.Props) => {
          if (params.id === '2') twos += 1;

          return { title: params.id === '2' && twos === 1 ? 'bad' : `en ${params.id}` };
        }),
      };
      const instance = new i18n(config(en));

      await instance.loadTranslations('en', '/item/1');
      await expect(instance.setRoute('/item/2')).rejects.toBe(failure);
      await vi.waitFor(() => expect(instance.loading).toBe(false));
      await instance.loadTranslations('en', '/item/2', { activate: false });

      expect(instance.translations.en).toEqual({ 'item.title': 'en 2' });
    });

    it('keeps what a load in flight that claimed none of it delivers when parked data fails to apply', async () => {
      const three = held();
      const en = {
        namespace: 'item', locale: 'en', routes: items,
        loader: vi.fn(async ({ params }: Loader.Props) => (params.id === '3' ? three.loader() : { title: params.id === '2' ? 'bad' : `en ${params.id}` })),
      };
      const instance = new i18n(config(item('cs'), en));

      await instance.loadTranslations('en', '/item/1');
      await instance.loadTranslations('cs', '/item/1');
      await instance.loadTranslations('en', '/item/2', { activate: false });

      const warm = instance.loadTranslations('en', '/item/3', { activate: false });

      await expect(instance.loadTranslations('en', '/item/2')).rejects.toBe(failure);
      await vi.waitFor(() => expect(three.calls).toHaveLength(1));
      three.calls[0].resolve({ title: 'en 3' });
      await warm;
      await vi.waitFor(() => expect(instance.loading).toBe(false));
      await instance.loadTranslations('en', '/item/3');

      expect(en.loader.mock.calls.filter(([{ params }]) => params.id === '3')).toHaveLength(1);
      expect(instance.translations.en).toEqual({ 'item.title': 'en 3' });
    });

    it('keeps parked the data of other params when what it applies fails', async () => {
      const en = item('en', '2');
      const instance = new i18n(config(en));

      await instance.loadTranslations('en', '/item/1');
      await instance.loadTranslations('en', '/item/3', { activate: false });
      await expect(instance.setRoute('/item/2')).rejects.toBe(failure);
      await vi.waitFor(() => expect(instance.loading).toBe(false));
      await instance.setRoute('/item/3');

      expect(en.loader.mock.calls.filter(([{ params }]) => params.id === '3')).toHaveLength(1);
      expect(instance.translations.en).toEqual({ 'item.title': 'en 3' });
    });

    it('fetches again, at the next trigger, the parked data that failed to apply', async () => {
      const { instance, en } = await parkedBad();

      await expect(instance.loadTranslations('en', '/item/2')).rejects.toBe(failure);
      expect(en.loader).toHaveBeenCalledTimes(2);
      await expect(instance.loadTranslations('en', '/item/2')).rejects.toBe(failure);
      expect(en.loader).toHaveBeenCalledTimes(3);
      expect(en.loader).toHaveBeenLastCalledWith(expect.objectContaining({ params: { id: '2' } }));
    });

    it('reports once a `setRoute()` whose parked data fails to apply', async () => {
      const instance = new i18n(config(item('cs'), item('en', '2')));

      await instance.loadTranslations('cs', '/item/1');
      await instance.loadTranslations('en', '/item/1');
      await instance.loadTranslations('en', '/item/2', { activate: false });
      await expect(instance.setRoute('/item/2')).rejects.toBe(failure);
      await vi.waitFor(() => expect(instance.loading).toBe(false));

      expect(reported(failure)).toHaveLength(1);
      expect(instance.locale).toBe('en');
    });
  });

  describe('a `required` loader', () => {
    const failing = (thrown: unknown, extra: { required?: boolean; locale?: string; routes?: string[] } = {}) => ({ ...throwing(thrown), required: true, ...extra });

    const requiredFailure = (cause: unknown, locale = 'en', namespace = 'guarded') => expect.objectContaining({
      name: 'RequiredLoaderError',
      message: `[i18n]: The required '${locale}' > '${namespace}' loader failed.`,
      locale,
      namespace,
      cause,
    });

    it('rejects the load with an error naming the loader, with what it threw as the cause, keeping what the other loaders delivered', async () => {
      const cause = new Error('offline');
      const instance = new i18n({ parser, loaders: [common, failing(cause)] });

      const load = instance.loadTranslations('en', '/account');
      const failure: unknown = await load.then(() => undefined, (reason: unknown) => reason);

      expect(failure).toBeInstanceOf(Error);
      expect(failure).toEqual(requiredFailure(cause));
      expect((failure as Loader.RequiredError).cause).toBe(cause);
      expect(instance.locale).toBeUndefined();
      expect(instance.translations).toEqual({ en: { 'common.greeting': 'Hello' } });
      expect(instance.loading).toBe(false);
      expect(logs.captured.error).toEqual([{
        message: '[i18n]: Rejecting the load of \'en\' locale and \'/account\' route with what the \'en\' > \'guarded\' loader threw.',
        error: failure,
      }]);
    });

    it.each([
      ['a string', 'offline'],
      ['nothing', undefined],
      ['an `error()` of 500', new HttpError(500, { message: 'Internal Error' })],
      ['a `Response`', { status: 404, statusText: 'Not Found' }],
    ])('rejects the load when it throws %s', async (_, cause) => {
      const instance = new i18n({ parser, loaders: [failing(cause)] });

      await expect(instance.loadTranslations('en', '/')).rejects.toEqual(requiredFailure(cause));
    });

    it('rejects the load with its `redirect()` or `error()` below 500 as thrown', async () => {
      const redirect = new Redirect(307, '/login');
      const forbidden = new HttpError(403, { message: 'Forbidden' });

      await expect(new i18n({ parser, loaders: [failing(redirect)] }).loadTranslations('en', '/')).rejects.toBe(redirect);
      await expect(new i18n({ parser, loaders: [failing(forbidden)] }).loadTranslations('en', '/')).rejects.toBe(forbidden);
    });

    it('leaves a loader that states `false`, or nothing, failing soft beside it', async () => {
      const cause = new Error('offline');
      const instance = new i18n({
        parser,
        loaders: [common, failing(cause, { required: false }), { ...throwing(cause), namespace: 'plain' }],
      });

      await instance.loadTranslations('en', '/');

      expect(instance.locale).toBe('en');
      expect(reported(cause).map(({ message }) => message)).toEqual([
        '[i18n]: Failed to load translation. Verify your \'en\' > \'guarded\' Loader.',
        '[i18n]: Failed to load translation. Verify your \'en\' > \'plain\' Loader.',
      ]);
    });

    it('takes an answer of nothing for an answer', async () => {
      const instance = new i18n({ parser, loaders: [{ namespace: 'guarded', locale: 'en', required: true, loader: async () => undefined as any }] });

      await instance.loadTranslations('en', '/');

      expect(instance.locale).toBe('en');
    });

    it('undoes the call it fails, and runs alone on the next trigger', async () => {
      let offline = true;
      const cause = new Error('offline');
      const greeting = vi.fn(commonOf('cs').loader);
      const guarded = throwingWhen(() => offline, cause, () => ({ title: 'Účet' }));
      const instance = new i18n({
        parser,
        loaders: [commonOf('en'), { ...commonOf('cs'), loader: greeting }, { namespace: 'guarded', locale: 'cs', required: true, loader: guarded }],
      });

      await instance.loadTranslations('en', '/');
      await expect(instance.loadTranslations('cs', '/account')).rejects.toEqual(requiredFailure(cause, 'cs'));

      expect(instance.locale).toBe('en');
      expect(instance.snapshot({ records: true }).route).toBe('/');
      expect(instance.translations.cs).toEqual({ 'common.a': 'cs' });

      // A failure never runs again by itself.
      await macrotask();
      expect(guarded).toHaveBeenCalledTimes(1);

      offline = false;
      await instance.setLocale('cs');

      expect(greeting).toHaveBeenCalledTimes(1);
      expect(guarded).toHaveBeenCalledTimes(2);
      expect(instance.locale).toBe('cs');
      expect(instance.translations.cs).toEqual({ 'common.a': 'cs', 'guarded.title': 'Účet' });
    });

    it('rejects every trigger that joined the load with the same error, reported once', async () => {
      const instance = new i18n({ parser, loaders: [failing(new Error('offline'))] });

      const first = instance.loadTranslations('en', '/');
      const joined = instance.setLocale('en');
      const failure: unknown = await first.then(() => undefined, (reason: unknown) => reason);

      await expect(joined).rejects.toBe(failure);
      expect(reported(failure)).toHaveLength(1);
    });

    it('rejects the load of a locale it is a fallback of, after the requested locale\'s own', async () => {
      const cause = new Error('offline');
      const own = new Error('own');
      const fallback = { namespace: 'guarded', locale: 'en', required: true, loader: async () => { throw cause; } };

      const instance = new i18n({ parser, fallbackLocale: 'en', loaders: [commonOf('cs'), fallback] });

      await expect(instance.loadTranslations('cs', '/')).rejects.toEqual(requiredFailure(cause));
      expect(instance.locale).toBeUndefined();

      const both = new i18n({ parser, fallbackLocale: 'en', loaders: [fallback, { ...fallback, locale: 'cs', loader: async () => { throw own; } }] });

      await expect(both.loadTranslations('cs', '/')).rejects.toEqual(requiredFailure(own, 'cs'));
    });

    it('rejects a warm load, a `loadNamespace()` and a `preload()`, none of which moves the locale', async () => {
      const cause = new Error('offline');
      const instance = new i18n({ parser, loaders: [commonOf('en'), failing(cause, { locale: 'cs', routes: ['/account'] })] });

      await instance.loadTranslations('en', '/');

      await expect(instance.loadTranslations('cs', '/account', { activate: false })).rejects.toEqual(requiredFailure(cause, 'cs'));
      await expect(instance.loadNamespace('guarded', 'cs')).rejects.toEqual(requiredFailure(cause, 'cs'));
      await expect(instance.preload('cs', '/account')).rejects.toEqual(requiredFailure(cause, 'cs'));

      expect(instance.locale).toBe('en');
      expect(instance.snapshot({ records: true }).route).toBe('/');
    });

    it('rejects the call that follows a preload it failed, and runs again on the next trigger', async () => {
      let offline = true;
      const cause = new Error('offline');
      const guarded = throwingWhen(() => offline, cause, () => ({ title: 'Account' }));
      const instance = new i18n({ parser, loaders: [common, { namespace: 'guarded', locale: 'en', routes: ['/account'], required: true, loader: guarded }] });

      await instance.loadTranslations('en', '/');
      await expect(instance.preload('en', '/account')).rejects.toEqual(requiredFailure(cause));
      await expect(instance.setRoute('/account')).rejects.toEqual(requiredFailure(cause));

      offline = false;
      await instance.setRoute('/account');

      expect(guarded).toHaveBeenCalledTimes(3);
      expect(instance.translations.en).toEqual({ 'common.greeting': 'Hello', 'guarded.title': 'Account' });
    });

    it('rejects every trigger while it fails under `cache: false`, and delivers on the one it answers', async () => {
      let offline = false;
      const cause = new Error('offline');
      const guarded = throwingWhen(() => offline, cause, () => ({ title: 'Account' }));
      const instance = new i18n({ parser, loaders: [common, { namespace: 'guarded', locale: 'en', cache: false, required: true, loader: guarded }] });

      await instance.loadTranslations('en', '/');

      offline = true;
      await expect(instance.setRoute('/a')).rejects.toEqual(requiredFailure(cause));
      await expect(instance.setRoute('/b')).rejects.toEqual(requiredFailure(cause));

      // What it delivered before stays shown, and the route the calls replaced is back.
      expect(instance.translations.en).toEqual({ 'common.greeting': 'Hello', 'guarded.title': 'Account' });
      expect(instance.snapshot({ records: true }).route).toBe('/');

      offline = false;
      await instance.setRoute('/b');

      expect(guarded).toHaveBeenCalledTimes(4);
      expect(instance.snapshot({ records: true }).route).toBe('/b');
    });

    it('is `required` under `cache: false` of the config too', async () => {
      const cause = new Error('offline');
      const instance = new i18n({ parser, cache: false, loaders: [failing(cause)] });

      await expect(instance.loadTranslations('en', '/')).rejects.toEqual(requiredFailure(cause));
    });

    it('discards what it threw once an invalidation severed it, and rejects with what its refetch throws', async () => {
      const guarded = held();
      const first = new Error('stale');
      const second = new Error('offline');
      const instance = new i18n({ parser, loaders: [common, { namespace: 'guarded', locale: 'en', required: true, loader: guarded.loader }] });

      const load = instance.loadTranslations('en', '/');

      instance.invalidate('en');
      guarded.calls[0].reject(first);
      await vi.waitFor(() => expect(guarded.calls).toHaveLength(2));
      guarded.calls[1].reject(second);

      await expect(load).rejects.toEqual(requiredFailure(second));
      expect(instance.locale).toBeUndefined();
      expect(logs.captured.error.map(({ error }) => (error as Loader.RequiredError).cause)).toEqual([second]);
    });

    it('activates once the refetch of a severed one delivers', async () => {
      const guarded = held();
      const instance = new i18n({ parser, loaders: [{ namespace: 'guarded', locale: 'en', required: true, loader: guarded.loader }] });

      const load = instance.loadTranslations('en', '/');

      instance.invalidate('en');
      guarded.calls[0].reject(new Error('stale'));
      await vi.waitFor(() => expect(guarded.calls).toHaveLength(2));
      guarded.calls[1].resolve({ title: 'Account' });
      await load;

      expect(instance.locale).toBe('en');
      expect(logs.captured.error).toEqual([]);
    });

    it('resolves a call a later locale replaced without the failure', async () => {
      const guarded = held();
      const instance = new i18n({ parser, loaders: [commonOf('cs'), { namespace: 'guarded', locale: 'en', required: true, loader: guarded.loader }] });

      const replaced = instance.loadTranslations('en', '/');
      const later = instance.loadTranslations('cs', '/');

      guarded.calls[0].reject(new Error('offline'));

      await expect(replaced).resolves.toBeUndefined();
      await later;
      expect(instance.locale).toBe('cs');
    });

    it('is held back by the hand-off of what it delivered, under the id it has without `required`', async () => {
      const guarded = vi.fn(async () => ({ title: 'Account' }));
      const config = { parser, loaders: [{ namespace: 'guarded', locale: 'en', required: true, loader: guarded }] };
      const server = new i18n(config);

      await server.loadTranslations('en', '/');

      const envelope = server.snapshot({ records: true });
      const client = new i18n(config);

      client.hydrate(devalue.parse(devalue.stringify(envelope)) as Snapshot.Envelope);
      await client.loadTranslations('en', '/');

      expect(envelope.records).toEqual([{ id: resolveLoaders([{ namespace: 'guarded', locale: 'en', loader: guarded }])[0].id }]);
      expect(guarded).toHaveBeenCalledTimes(1);
      expect(client.locale).toBe('en');
    });
  });
});

describe('i18n warm loads', () => {
  const gated = () => {
    const gates: Record<string, () => void> = {};
    const calls: Record<string, number> = {};
    const routes: Record<string, string[]> = {};

    const loader = (locale: string) => ({
      namespace: 'common',
      locale,
      loader: async ({ route }: Loader.Props) => {
        calls[locale] = (calls[locale] ?? 0) + 1;
        routes[locale] = [...(routes[locale] ?? []), route];
        await new Promise<void>((resolve) => { gates[locale] = resolve; });
        return { greeting: `Hello ${locale}` };
      },
    });

    return { gates, calls, routes, loader };
  };

  const open = async (gates: Record<string, () => void>, locale: string) => {
    await vi.waitFor(() => expect(gates[locale]).toBeDefined());
    gates[locale]();
  };

  it('fills the tables without touching the locale or the route', async () => {
    const { gates, routes, loader } = gated();
    const instance = new i18n({ parser, log, loaders: [loader('en'), loader('de')] });

    const hot = instance.loadTranslations('en', '/home');
    await open(gates, 'en');
    await hot;

    const warm = instance.loadTranslations('de', '/about', { activate: false });
    await open(gates, 'de');
    await warm;

    expect(instance.translations.de).toEqual({ 'common.greeting': 'Hello de' });
    expect(instance.locale).toBe('en');

    // The route stayed '/home': a hot trigger for another locale loads on it.
    instance.invalidate('de');
    const next = instance.setLocale('de');
    await open(gates, 'de');
    await next;

    expect(routes.de).toEqual(['/about', '/home']);
  });

  it('does not raise `loading`', async () => {
    const { gates, loader } = gated();
    const instance = new i18n({ parser, log, loaders: [loader('de')] });

    const warm = instance.loadTranslations('de', '/about', { activate: false });

    expect(instance.loading).toBe(false);

    await open(gates, 'de');
    await warm;

    expect(instance.loading).toBe(false);
  });

  it('an activating trigger joining an in-flight warm load raises `loading` and activates on settle', async () => {
    const { gates, calls, loader } = gated();
    const instance = new i18n({ parser, log, loaders: [loader('de')] });

    const warm = instance.loadTranslations('de', '/about', { activate: false });
    const hot = instance.loadTranslations('de', '/about');

    expect(hot).toBe(warm);
    expect(instance.loading).toBe(true);

    await open(gates, 'de');
    await hot;

    expect(calls.de).toBe(1);
    expect(instance.locale).toBe('de');
    expect(instance.loading).toBe(false);
  });

  it('an activating trigger after a settled warm load activates without fetching again', async () => {
    const { gates, calls, loader } = gated();
    const instance = new i18n({ parser, log, loaders: [loader('de')] });

    const warm = instance.loadTranslations('de', '/about', { activate: false });
    await open(gates, 'de');
    await warm;

    expect(instance.locale).toBeUndefined();

    const hot = instance.loadTranslations('de', '/about');

    expect(instance.loading).toBe(false);
    expect(instance.locale).toBe('de');

    await hot;

    expect(calls.de).toBe(1);
  });

  it('a warm load for the active locale disturbs nothing', async () => {
    const { gates, calls, loader } = gated();
    const instance = new i18n({ parser, log, loaders: [loader('en')] });

    const hot = instance.loadTranslations('en', '/home');
    await open(gates, 'en');
    await hot;

    await instance.loadTranslations('en', '/about', { activate: false });

    expect(calls.en).toBe(1);
    expect(instance.locale).toBe('en');
    expect(instance.loading).toBe(false);
  });

  it.each([
    ['without a `fallbackLocale`', undefined],
    ['with a `fallbackLocale`', 'de'],
  ])('a warm load on a fresh instance leaves `locale` undefined %s', async (_, fallbackLocale) => {
    const { gates, loader } = gated();
    const instance = new i18n({ parser, log, fallbackLocale, loaders: [loader('de')] });

    const warm = instance.loadTranslations('de', '/about', { activate: false });
    await open(gates, 'de');
    await warm;

    expect(instance.translations.de).toEqual({ 'common.greeting': 'Hello de' });
    expect(instance.locale).toBeUndefined();
    expect(instance.initialized).toBe(false);
  });

  it('`invalidate()` severs a warm load', async () => {
    const { gates, calls, loader } = gated();
    const instance = new i18n({ parser, log, loaders: [loader('de')] });

    const warm = instance.loadTranslations('de', '/about', { activate: false });
    await vi.waitFor(() => expect(gates.de).toBeDefined());

    instance.invalidate('de');
    gates.de();
    await warm;

    expect(instance.translations.de).toBeUndefined();

    delete gates.de;
    const hot = instance.loadTranslations('de', '/about');
    await open(gates, 'de');
    await hot;

    expect(calls.de).toBe(2);
    expect(instance.locale).toBe('de');
  });

  it('does not become the requested locale', async () => {
    const { gates, loader } = gated();
    const instance = new i18n({ parser, log, loaders: [loader('en'), loader('de')] });

    const hot = instance.loadTranslations('en', '/home');
    const warm = instance.loadTranslations('de', '/home', { activate: false });
    await open(gates, 'de');
    await open(gates, 'en');
    await Promise.all([hot, warm]);

    expect(instance.locale).toBe('en');

    await instance.setRoute('/other');

    expect(instance.locale).toBe('en');
  });

  it('a warm trigger joining an in-flight warm load stays warm', async () => {
    const { gates, calls, loader } = gated();
    const instance = new i18n({ parser, log, loaders: [loader('de')] });

    const first = instance.loadTranslations('de', '/about', { activate: false });
    const second = instance.loadTranslations('de', '/about', { activate: false });

    expect(second).toBe(first);
    expect(instance.loading).toBe(false);

    await open(gates, 'de');
    await second;

    expect(calls.de).toBe(1);
    expect(instance.locale).toBeUndefined();
    expect(instance.initialized).toBe(false);
  });

  it('a warm trigger joining an in-flight activating load does not demote it', async () => {
    const { gates, calls, loader } = gated();
    const instance = new i18n({ parser, log, loaders: [loader('de')] });

    const hot = instance.loadTranslations('de', '/about');
    const warm = instance.loadTranslations('de', '/about', { activate: false });

    expect(warm).toBe(hot);
    expect(instance.loading).toBe(true);

    await open(gates, 'de');
    await hot;

    expect(calls.de).toBe(1);
    expect(instance.locale).toBe('de');
    expect(instance.loading).toBe(false);
  });

  it('a warm load with nothing to fetch does not activate', async () => {
    const loader = vi.fn(async () => ({ greeting: 'Hallo' }));
    const instance = new i18n({ parser, log, loaders: [{ namespace: 'common', locale: 'de', loader }] });

    instance.hydrate({ translations: { de: { common: { greeting: 'Hallo' } } } });
    await instance.loadTranslations('de', '/', { activate: false });

    expect(loader).not.toHaveBeenCalled();
    expect(instance.locale).toBeUndefined();
    expect(instance.initialized).toBe(false);
  });

  it('an activating trigger arriving right after a warm load applied its data activates', async () => {
    const { gates, loader } = gated();
    let hot: Promise<void> | undefined;

    const instance: I18n = new i18n({
      parser,
      log,
      loaders: [loader('de')],
      // Runs while the warm load applies its data, so the queued trigger lands
      // after the data is in but before the load has settled.
      preprocess: (input) => {
        queueMicrotask(() => { hot ??= instance.loadTranslations('de', '/about'); });
        return input;
      },
    });

    const warm = instance.loadTranslations('de', '/about', { activate: false });
    await open(gates, 'de');
    await warm;
    await hot;

    expect(hot).toBeDefined();
    expect(instance.locale).toBe('de');
    expect(instance.loading).toBe(false);
  });

  it('a warm load does not expire an activating load in flight', async () => {
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);

    try {
      let release: (() => void) | undefined;
      const instance = new i18n({
        parser,
        log,
        cache: 1000,
        loaders: [
          { namespace: 'common', locale: 'de', loader: async () => ({ greeting: 'Hallo' }) },
          { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
          {
            namespace: 'about',
            locale: 'en',
            routes: ['/about'],
            loader: () => new Promise<any>((resolve) => { release = () => resolve({ title: 'About' }); }),
          },
        ],
      });

      await instance.loadTranslations('de', '/about');
      await instance.loadTranslations('en', '/home', { activate: false });

      now = 500;
      const hot = instance.setLocale('en');

      // Past the window of the warm-loaded 'en' data.
      now = 1500;
      await instance.loadTranslations('en', '/home', { activate: false });

      await vi.waitFor(() => expect(release).toBeDefined());
      release?.();
      await hot;

      expect(instance.locale).toBe('en');
    } finally {
      clock.mockRestore();
    }
  });

  it('lets `l` translate in a locale it filled, and in a locale captured before a switch', async () => {
    const calls: string[] = [];
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [['en', 'Hello'], ['cs', 'Ahoj'], ['de', 'Hallo']].map(([locale, greeting]) => ({
        namespace: 'common',
        locale,
        loader: async () => { calls.push(locale); return { greeting }; },
      })),
    });

    await instance.loadTranslations('en', '/');
    await instance.loadTranslations('cs', '/', { activate: false });

    expect(instance.locale).toBe('en');
    expect(instance.t('common.greeting')).toBe('Hello');
    expect(instance.l('cs', 'common.greeting')).toBe('Ahoj');

    // `l` loads nothing: a locale not loaded reads as a missing key.
    expect(instance.l('de', 'common.greeting')).toBe('common.greeting');
    expect(calls).toEqual(['en', 'cs']);

    // Captured before the work awaits anything, as a background job does.
    const captured = instance.locale;

    if (!captured) throw new Error('no locale is active');

    await instance.setLocale('cs');
    expect(instance.t('common.greeting')).toBe('Ahoj');
    expect(instance.l(captured, 'common.greeting')).toBe('Hello');
    expect(calls).toEqual(['en', 'cs']);

    // A locale other than the active one keeps the params it holds until an
    // activating trigger for it on a route that asks for the others applies them.
    const item = vi.fn(async ({ locale, params }: Loader.Props) => ({ id: `${locale} ${params.id}` }));
    const withParams = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'item', locale: ['en', 'cs'], routes: [/^\/item\/(?<id>\d+)$/], loader: item }] });

    await withParams.loadTranslations('en', '/item/1');
    await withParams.loadTranslations('cs', '/item/1', { activate: false });
    await withParams.loadTranslations('cs', '/item/2', { activate: false });
    expect(withParams.l('cs', 'item.id')).toBe('cs 1');

    await withParams.setRoute('/item/2');
    expect(withParams.t('item.id')).toBe('en 2');
    expect(withParams.l('cs', 'item.id')).toBe('cs 1');

    await withParams.setLocale('cs');
    expect(withParams.t('item.id')).toBe('cs 2');
    expect(item).toHaveBeenCalledTimes(4);

    // A fallback locale of the active one rides its triggers.
    const fallback = new i18n({ parser: valueParser, log, fallbackLocale: 'en', loaders: [{ namespace: 'item', locale: ['en', 'cs'], routes: [/^\/item\/(?<id>\d+)$/], loader: item }] });

    await fallback.loadTranslations('cs', '/item/2');
    expect(fallback.l('en', 'item.id')).toBe('en 2');

    await fallback.setRoute('/item/3');
    expect(fallback.t('item.id')).toBe('cs 3');
    expect(fallback.l('en', 'item.id')).toBe('en 3');
  });
});

describe('i18n loadNamespace', () => {
  type Calls = Record<string, number>;

  const loaders = (calls: Calls, editor: () => Promise<any> = async () => ({ title: 'Editor' })) => [
    { namespace: 'common', locale: 'en', loader: async () => { calls.common = (calls.common ?? 0) + 1; return { greeting: 'Hello' }; } },
    { namespace: 'home', locale: 'en', routes: ['/'], loader: async () => { calls.home = (calls.home ?? 0) + 1; return { title: 'Home' }; } },
    { namespace: 'editor', locale: 'en', routes: ['/editor'], loader: () => { calls.editor = (calls.editor ?? 0) + 1; return editor(); } },
    { namespace: 'editor', locale: 'cs', routes: ['/editor'], loader: async () => { calls.editorCs = (calls.editorCs ?? 0) + 1; return { title: 'Editor CS' }; } },
  ];

  it('loads a namespace outside every route its loader declares, and keeps it across routes', async () => {
    const calls: Calls = {};
    const instance = new i18n({ parser: valueParser, log, loaders: loaders(calls) });

    await instance.loadTranslations('en', '/');
    await instance.loadNamespace('editor');

    expect(instance.t('editor.title')).toBe('Editor');

    await instance.setRoute('/about');

    expect(instance.t('editor.title')).toBe('Editor');
    expect(calls).toEqual({ common: 1, home: 1, editor: 1 });
  });

  it('fetches once for concurrent calls from one route, and once for each other route', async () => {
    const calls: Calls = {};
    const { loader, calls: settles } = held();
    const instance = new i18n({ parser: valueParser, log, loaders: loaders(calls, loader) });

    await instance.loadTranslations('en', '/');

    const first = instance.loadNamespace('editor');
    const joined = instance.loadNamespace('editor');

    expect(joined).toBe(first);

    await instance.setRoute('/about');

    const second = instance.loadNamespace('editor');

    settles.forEach(({ resolve }) => resolve({ title: 'Editor' }));
    await Promise.all([first, second]);

    expect(calls.editor).toBe(2);
    expect(instance.t('editor.title')).toBe('Editor');
  });

  it('fetches nothing once the namespace is loaded', async () => {
    const calls: Calls = {};
    const instance = new i18n({ parser: valueParser, log, loaders: loaders(calls) });

    await instance.loadTranslations('en', '/');
    await instance.loadNamespace('editor');
    await instance.loadNamespace('editor');
    await instance.loadTranslations('en', '/editor');

    expect(calls.editor).toBe(1);
  });

  it('neither activates what it loads nor raises `loading`', async () => {
    const { loader, calls: settles } = held();
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [...loaders({}), { namespace: 'common', locale: 'cs', loader }],
    });

    await instance.loadTranslations('en', '/');

    const pending = instance.loadNamespace('common', 'cs');

    expect(instance.loading).toBe(false);

    settles[0]?.resolve({ greeting: 'Ahoj' });
    await pending;

    expect(instance.locale).toBe('en');
    expect(instance.l('cs', 'common.greeting')).toBe('Ahoj');
  });

  it('loads the fallback locale\'s part of the namespace too', async () => {
    const calls: Calls = {};
    const instance = new i18n({ parser: valueParser, log, fallbackLocale: 'cs', loaders: loaders(calls) });

    await instance.loadTranslations('en', '/');
    await instance.loadNamespace('editor');

    expect(calls).toMatchObject({ editor: 1, editorCs: 1 });
    expect(instance.l('cs', 'editor.title')).toBe('Editor CS');
  });

  it('does not join a route load in flight that selected other loaders', async () => {
    const calls: Calls = {};
    const { loader, calls: settles } = held();
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [{ namespace: 'common', locale: 'en', loader }, ...loaders(calls).slice(1)],
    });

    const route = instance.loadTranslations('en', '/');

    await instance.loadNamespace('editor', 'en');

    expect(calls.editor).toBe(1);
    expect(instance.l('en', 'editor.title')).toBe('Editor');

    settles.forEach(({ resolve }) => resolve({ greeting: 'Hello' }));
    await route;
  });

  it('hands a parameterized loader the params of the current route, and none off its routes', async () => {
    const received: Loader.Params[] = [];
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
        {
          namespace: 'article',
          locale: 'en',
          routes: [/^\/article\/(?<articleId>\d+)/],
          loader: async ({ params }: Loader.Props) => { received.push(params); return { title: `Article ${params.articleId}` }; },
        },
      ],
    });

    await instance.loadTranslations('en', '/');
    await instance.loadNamespace('article');
    await instance.setRoute('/article/5');

    expect(received).toEqual([{}, { articleId: '5' }]);

    await instance.loadNamespace('article');

    expect(received).toHaveLength(2);

    await instance.setRoute('/');
    await instance.loadNamespace('article');
    await instance.loadNamespace('article');

    expect(received).toHaveLength(2);
    expect(instance.t('article.title')).toBe('Article 5');
  });

  it('refetches once `cache` expired and an activating trigger evaluated it', async () => {
    const calls: Calls = {};
    const instance = new i18n({ parser: valueParser, log, cache: 0, loaders: loaders(calls) });

    await instance.loadTranslations('en', '/');
    await instance.loadNamespace('editor');
    await instance.loadNamespace('editor');

    expect(calls.editor).toBe(1);

    await instance.setRoute('/');
    await instance.loadNamespace('editor');

    expect(calls.editor).toBe(2);
  });

  it('is severed by `invalidate()` like any other load', async () => {
    const calls: Calls = {};
    const { loader, calls: settles } = held();
    const instance = new i18n({ parser: valueParser, log, loaders: loaders(calls, loader) });

    await instance.loadTranslations('en', '/');

    const pending = instance.loadNamespace('editor');

    instance.invalidate('en');
    settles[0]?.resolve({ title: 'Stale' });
    await pending;

    expect(instance.t('editor.title')).toBe('editor.title');

    const again = instance.loadNamespace('editor');

    settles[1]?.resolve({ title: 'Fresh' });
    await again;

    expect(calls.editor).toBe(2);
    expect(instance.t('editor.title')).toBe('Fresh');
  });

  it('fails soft like any other load, and the next call retries', async () => {
    let fail = true;
    const calls: Calls = {};
    const instance = new i18n({
      parser: valueParser,
      log: { level: 'error', logger: { error: () => {}, warn: () => {}, debug: () => {} } },
      loaders: loaders(calls, async () => {
        if (fail) throw new Error('down');

        return { title: 'Editor' };
      }),
    });

    await instance.loadTranslations('en', '/');
    await instance.loadNamespace('editor');

    expect(instance.t('editor.title')).toBe('editor.title');

    fail = false;
    await instance.loadNamespace('editor');

    expect(calls.editor).toBe(2);
    expect(instance.t('editor.title')).toBe('Editor');
  });

  it('reaches the snapshot, with its record', async () => {
    const instance = new i18n({ parser: valueParser, log, loaders: loaders({}) });

    await instance.loadTranslations('en', '/');
    await instance.loadNamespace('editor');

    const envelope = instance.snapshot({ records: true });

    expect(envelope.translations.en).toHaveProperty('editor', { title: 'Editor' });
    expect(envelope.records).toContainEqual({ id: resolveLoaders(loaders({}))[2].id });
    expect(instance.snapshot().en).toHaveProperty('editor');
  });

  it('does nothing without a locale, and after `destroy()`', async () => {
    const calls: Calls = {};
    const instance = new i18n({ parser: valueParser, log, loaders: loaders(calls) });

    await instance.loadNamespace('editor');

    expect(calls).toEqual({});

    await instance.loadTranslations('en', '/');
    instance.destroy();
    await instance.loadNamespace('editor');

    expect(calls.editor).toBeUndefined();
  });

  it('does not hand a route trigger the control flow of a namespace load that selected other loaders', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const redirect: unknown = { status: 303, location: '/login' };
    let runs = 0;
    const instance = new i18n({
      parser,
      log,
      loaders: [
        { locale: 'en', namespace: 'x', routes: ['/a'], loader: async () => { runs += 1; if (runs > 1) await gate; return { a: 'A' }; } },
        { locale: 'en', namespace: 'x', routes: ['/other'], loader: async () => { await gate; throw redirect; } },
        { locale: 'en', namespace: 'y', routes: ['/a'], loader: async () => ({ d: 'D' }) },
      ],
    });

    await instance.loadTranslations('en', '/a');
    instance.invalidate('en', 'x');

    const warm = instance.loadNamespace('x');
    const navigation = instance.setRoute('/a');

    release();

    await expect(warm).rejects.toMatchObject({ status: 303 });
    await expect(navigation).resolves.toBeUndefined();
    expect(instance.locale).toBe('en');
  });
});

describe('i18n cache and invalidation', () => {
  const counterLoader = (locale: string, calls: Record<string, number>) => ({
    namespace: 'common',
    locale,
    loader: async () => {
      calls[locale] = (calls[locale] ?? 0) + 1;
      return { greeting: `Hello ${locale}` };
    },
  });

  describe('a refetch for the same params', () => {
    const source = () => {
      let data: Record<string, string> = { kept: 'Kept', dropped: 'Dropped' };

      return {
        set: (next: Record<string, string>) => { data = next; },
        loader: async () => data,
      };
    };

    it('drops a key its source no longer returns once it lands, keeping seeds and siblings', async () => {
      const live = source();
      const instance = new i18n({
        parser: valueParser,
        log,
        fallbackLocale: 'cs',
        translations: { en: { common: { seeded: 'Seeded' } } },
        loaders: [
          { namespace: 'common', locale: 'en', loader: live.loader },
          { namespace: 'common', locale: 'en', loader: async () => ({ sibling: 'Sibling' }) },
          { namespace: 'common', locale: 'cs', loader: async () => ({ dropped: 'Vypuštěno' }) },
        ],
      });

      await instance.loadTranslations('en');

      live.set({ kept: 'Kept 2' });
      instance.invalidate('en');

      expect(instance.t('common.dropped')).toBe('Dropped');

      await instance.loadTranslations('en');

      expect(instance.rawTranslations.en).toEqual({ common: { seeded: 'Seeded', kept: 'Kept 2', sibling: 'Sibling' } });
      expect(instance.translations.en).toEqual({ 'common.seeded': 'Seeded', 'common.kept': 'Kept 2', 'common.sibling': 'Sibling' });

      await instance.loadTranslations('cs', undefined, { activate: false });
      await instance.loadTranslations('en');

      expect(instance.t('common.dropped')).toBe('Vypuštěno');
    });

    it('drops it after the `cache` window expired', async () => {
      vi.useFakeTimers();
      try {
        const live = source();
        const instance = new i18n({ parser, log, cache: 1000, loaders: [{ namespace: 'common', locale: 'en', loader: live.loader }] });

        await instance.loadTranslations('en');

        live.set({ kept: 'Kept 2' });
        vi.advanceTimersByTime(1000);
        await instance.loadTranslations('en');

        expect(instance.translations.en).toEqual({ 'common.kept': 'Kept 2' });
      } finally {
        vi.useRealTimers();
      }
    });

    it('lets the data delivered last win over a sibling declared later', async () => {
      let value = 'A';
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [
          { namespace: 'ns', locale: 'en', routes: ['/'], loader: async () => ({ x: value }) },
          { namespace: 'ns', locale: 'en', routes: ['/b'], loader: async () => ({ x: 'B' }) },
        ],
      });

      await instance.loadTranslations('en', '/');
      await instance.setRoute('/b');

      expect(instance.t('ns.x')).toBe('B');

      value = 'A2';
      instance.invalidate('en');
      await instance.setRoute('/');

      expect(instance.t('ns.x')).toBe('A2');
    });

    it.each([
      ['fetched', false],
      ['preloaded', true],
    ])('lets the loader declared later win within one load when its data was %s', async (_, preloaded) => {
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [
          { namespace: 'ns', locale: 'en', routes: ['/c/2'], loader: async () => ({ x: 'A' }) },
          { namespace: 'ns', locale: 'en', routes: [/^\/(b|c)\/(?<id>\d+)$/], loader: async ({ params }) => ({ x: `B${params?.id}` }) },
        ],
      });

      await instance.loadTranslations('en', '/b/1');

      if (preloaded) await instance.loadTranslations('en', '/b/2', { activate: false });

      await instance.setRoute('/c/2');

      expect(instance.t('ns.x')).toBe('B2');
    });

    it.each([
      ['after `invalidate()`', undefined],
      ['of a loader with `cache: false`', false as const],
    ])('keeps what the server seeded into a handed-off namespace %s', async (_, cache) => {
      let data: Record<string, string> = { a: 'A' };
      const config = () => ({
        parser: valueParser,
        log,
        loaders: [{ id: 'common', namespace: 'common', locale: 'en', cache, loader: async () => data }],
      });

      const server = new i18n(config());

      server.addTranslations({ en: { common: { seeded: 'Seeded' } } });
      await server.loadTranslations('en', '/');

      const client = new i18n(config());

      client.hydrate(server.snapshot({ records: true }));

      data = { a: 'A2' };
      client.invalidate('en');
      await client.setRoute('/other');

      expect(client.rawTranslations.en).toEqual({ common: { seeded: 'Seeded', a: 'A2' } });
    });
  });

  it('loaded translations never expire by default', async () => {
    vi.useFakeTimers();
    try {
      const calls: Record<string, number> = {};
      const instance = new i18n({ parser, log, loaders: [counterLoader('en', calls)] });

      await instance.loadTranslations('en', '/');
      vi.advanceTimersByTime(365 * 24 * 60 * 60 * 1000);
      await instance.loadTranslations('en', '/');

      expect(calls.en).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a finite `cache` expires translations exactly after the window elapses', async () => {
    vi.useFakeTimers();
    try {
      const calls: Record<string, number> = {};
      const instance = new i18n({ parser, log, cache: 1000, loaders: [counterLoader('en', calls)] });

      await instance.loadTranslations('en', '/');
      expect(calls.en).toBe(1);

      vi.advanceTimersByTime(999);
      await instance.loadTranslations('en', '/');
      expect(calls.en).toBe(1);

      vi.advanceTimersByTime(1);
      await instance.loadTranslations('en', '/');
      expect(calls.en).toBe(2);

      // The refetch opens a NEW freshness window measured from its own data —
      // the original load's stamp must be gone, or the next trigger would
      // treat the fresh data as already expired.
      vi.advanceTimersByTime(999);
      await instance.loadTranslations('en', '/');
      expect(calls.en).toBe(2);

      vi.advanceTimersByTime(1);
      await instance.loadTranslations('en', '/');
      expect(calls.en).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('`cache: 0` treats translations as always stale', async () => {
    // Fake timers pin `Date.now()`, proving the refetch is not a side effect
    // of time passing between the two calls.
    vi.useFakeTimers();
    try {
      const calls: Record<string, number> = {};
      const instance = new i18n({ parser, log, cache: 0, loaders: [counterLoader('en', calls)] });

      await instance.loadTranslations('en', '/');
      await instance.loadTranslations('en', '/');

      expect(calls.en).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('each locale expires independently', async () => {
    vi.useFakeTimers();
    try {
      const calls: Record<string, number> = {};
      const instance = new i18n({
        parser,
        log,
        cache: 1000,
        loaders: [counterLoader('en', calls), counterLoader('cs', calls)],
      });

      await instance.loadTranslations('en', '/');
      vi.advanceTimersByTime(600);
      await instance.loadTranslations('cs', '/');
      vi.advanceTimersByTime(500);

      // 1100ms after the 'en' load, 500ms after the 'cs' one.
      await instance.loadTranslations('en', '/');
      await instance.loadTranslations('cs', '/');

      expect(calls.en).toBe(2);
      expect(calls.cs).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('`invalidate` keeps translations and triggers no load, but the next load refetches', async () => {
    const calls: Record<string, number> = {};
    const instance = new i18n({ parser: valueParser, log, loaders: [counterLoader('en', calls)] });

    await instance.loadTranslations('en', '/');
    expect(calls.en).toBe(1);

    // Sanitized like every other locale input — 'EN' must hit the 'en' entry.
    instance.invalidate('EN');

    // No load was triggered and the loaded data is still served.
    expect(instance.loading).toBe(false);
    expect(instance.t('common.greeting')).toBe('Hello en');

    await instance.loadTranslations('en', '/');
    expect(calls.en).toBe(2);
  });

  it('`invalidate` without a locale marks every locale stale', async () => {
    const calls: Record<string, number> = {};
    const instance = new i18n({ parser, log, loaders: [counterLoader('en', calls), counterLoader('cs', calls)] });

    await instance.loadTranslations('en', '/');
    await instance.loadTranslations('cs', '/');

    instance.invalidate();

    await instance.loadTranslations('en', '/');
    await instance.loadTranslations('cs', '/');

    expect(calls.en).toBe(2);
    expect(calls.cs).toBe(2);
  });

  it('`invalidate` with an empty locale is a no-op instead of clearing every locale', async () => {
    const calls: Record<string, number> = {};
    const instance = new i18n({ parser, log, loaders: [counterLoader('en', calls), counterLoader('cs', calls)] });

    await instance.loadTranslations('en', '/');
    await instance.loadTranslations('cs', '/');

    // Falsy locale inputs no-op everywhere else (`setLocale('')`,
    // `loadTranslations('')`) — '' must not select the clear-all branch.
    instance.invalidate('');

    await instance.loadTranslations('en', '/');
    await instance.loadTranslations('cs', '/');

    expect(calls.en).toBe(1);
    expect(calls.cs).toBe(1);
  });

  it('`invalidate` severs an in-flight load, and its trigger fetches again before it activates', async () => {
    let calls = 0;
    const resolvers: Array<(value: any) => void> = [];
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: () => new Promise<any>((resolve) => { calls += 1; resolvers.push(resolve); }) },
      ],
    });

    const pending = instance.loadTranslations('en', '/');
    expect(calls).toBe(1);

    instance.invalidate('en');

    resolvers[0]?.({ greeting: 'stale', old: 'stale' });
    await vi.waitFor(() => expect(calls).toBe(2));

    // The severed load's data is discarded — it predates the invalidation —
    // and the trigger is still loading.
    expect(instance.rawTranslations).toEqual({});
    expect(instance.locale).toBeUndefined();
    expect(instance.loading).toBe(true);

    resolvers[1]?.({ greeting: 'fresh' });
    await pending;

    expect(instance.t('common.greeting')).toBe('fresh');
    expect(instance.t('common.old')).toBe('common.old');
    expect(instance.locale).toBe('en');
    expect(instance.loading).toBe(false);
  });

  it('stands a severed load down once a later trigger asks one of its loaders for other params', async () => {
    const calls: string[] = [];
    const instance = new i18n({
      parser: valueParser,
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => { calls.push('common'); return { a: 'common' }; } },
        {
          namespace: 'article',
          locale: 'en',
          routes: [/^\/article\/(?<id>\d+)$/],
          loader: async ({ params }: Loader.Props) => { calls.push(`article@${params.id}`); return { id: params.id }; },
        },
      ],
    });

    const stale = instance.loadTranslations('en', '/article/1');
    instance.invalidate('en');
    const current = instance.loadTranslations('en', '/article/2');

    await Promise.all([stale, current]);

    expect(calls).toEqual(['common', 'article@1', 'common', 'article@2']);
    expect(instance.t('article.id')).toBe('2');
    expect(instance.loading).toBe(false);
  });

  it('resumes a trigger that joined a resumed load once that load is severed again', async () => {
    const { loader, calls } = held();
    const instance = new i18n({ parser: valueParser, loaders: [{ namespace: 'common', locale: 'en', loader }] });

    const first = instance.loadTranslations('en', '/');
    instance.invalidate('en');
    calls[0].resolve({ at: 'stale' });
    await vi.waitFor(() => expect(calls).toHaveLength(2));

    const joined = instance.loadTranslations('en', '/');
    instance.invalidate('en');
    calls[1].resolve({ at: 'stale again' });
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    calls[2].resolve({ at: 'fresh' });

    await Promise.all([first, joined]);

    expect(instance.t('common.at')).toBe('fresh');
    expect(instance.locale).toBe('en');
  });

  describe('a severed load whose route a later call left', () => {
    class Redirect {
      constructor(public status: number, public location: string) {}
    }

    const macrotask = () => new Promise((resolve) => { setTimeout(resolve); });

    // Loaders of `common` (no routes), `a` and `b`, each call held by label.
    const routed = (thrown?: unknown) => {
      const log: string[] = [];
      const settles = new Map<string, { resolve: (data: unknown) => void; reject: (reason: unknown) => void }>();
      const loader = (namespace: string) => ({ route }: Loader.Props) => new Promise<any>((resolve, reject) => {
        const label = `${namespace}@${route}`;

        log.push(label);
        settles.set(label, { resolve, reject });
      });
      const instance = new i18n({
        parser: valueParser,
        loaders: [
          { namespace: 'common', locale: 'en', loader: loader('common') },
          { namespace: 'a', locale: 'en', routes: ['/a'], loader: loader('a') },
          { namespace: 'b', locale: 'en', routes: ['/b'], loader: loader('b') },
        ],
      });
      const settle = (...labels: string[]) => labels.forEach((label) => {
        const settling = settles.get(label);

        if (thrown !== undefined && label === 'b@/b') settling?.reject(thrown);
        else settling?.resolve({ at: label });
      });

      return { instance, log, settle };
    };

    it('stands a resumed call down that joined a later call\'s load once another route replaced both', async () => {
      const a = held();
      const instance = new i18n({
        parser: valueParser,
        loaders: [
          { namespace: 'a', locale: 'en', routes: ['/a'], loader: a.loader },
          { namespace: 'b', locale: 'en', routes: ['/b'], loader: async () => ({ at: 'b' }) },
        ],
      });

      await instance.loadTranslations('en', '/');
      const first = instance.setRoute('/a');
      instance.invalidate('en');
      const second = instance.setRoute('/a');

      a.calls[0].resolve({ at: '1' });
      await macrotask();
      instance.invalidate('en');
      const third = instance.setRoute('/b');
      a.calls[1].resolve({ at: '2' });
      await third;

      const outcome = await Promise.race([
        Promise.all([first, second]).then(() => 'settled'),
        macrotask().then(macrotask).then(() => 'pending'),
      ]);

      expect(outcome).toBe('settled');
      expect(instance.loading).toBe(false);
    });

    it.each(['/a', '/b'])('stands down, the %s load settling first', async (first) => {
      const { instance, log, settle } = routed();

      await instance.setLocale('en');
      const left = instance.setRoute('/a');
      instance.invalidate('en');
      const current = instance.setRoute('/b');

      const settleA = () => settle('common@/a', 'a@/a');
      const settleB = () => settle('common@/b', 'b@/b');

      if (first === '/a') settleA(); else settleB();
      await macrotask();
      if (first === '/a') settleB(); else settleA();

      await Promise.all([left, current]);

      expect(log).toEqual(['common@/a', 'a@/a', 'common@/b', 'b@/b']);
      expect(instance.t('a.at')).toBe('a.at');
      expect(instance.t('b.at')).toBe('b@/b');
      expect(instance.loading).toBe(false);
    });

    it('resumes once the later call is undone, putting its route back', async () => {
      const thrown = new Redirect(307, '/login');
      const { instance, log, settle } = routed(thrown);

      await instance.setLocale('en');
      const left = instance.setRoute('/a');
      instance.invalidate('en');
      const current = instance.setRoute('/b');

      settle('common@/a', 'a@/a');
      await macrotask();
      settle('common@/b', 'b@/b');

      await expect(current).rejects.toBe(thrown);
      await vi.waitFor(() => expect(log).toHaveLength(5));
      settle('a@/a');
      await left;

      // What `common` delivered for '/b' landed and is recorded: only `a` is fetched again.
      expect(log.at(-1)).toBe('a@/a');
      expect(instance.t('a.at')).toBe('a@/a');
      expect(instance.locale).toBe('en');
    });

    it.each([
      ['no params', undefined, '/'],
      ['params', [/^\/p\/(?<id>\w+)$/], '/p/1'],
    ])('loads the request back once a later call for another locale is undone, its loader capturing %s', async (_, routes, route) => {
      const en = held();
      const guarded = held();
      const thrown = new Redirect(307, '/login');
      const instance = new i18n({
        parser,
        loaders: [
          { namespace: 'common', locale: 'de', loader: async () => ({ a: 'de' }) },
          { namespace: 'common', locale: 'en', ...(routes ? { routes } : {}), loader: en.loader },
          { namespace: 'common', locale: 'fr', loader: async () => ({ a: 'fr' }) },
          { namespace: 'guarded', locale: 'fr', loader: guarded.loader },
        ],
      });

      await instance.loadTranslations('de', route);
      const first = instance.setLocale('en');
      instance.invalidate('en');
      const second = instance.setLocale('fr');

      en.calls[0].resolve({ a: 'stale' });
      await macrotask();
      guarded.calls[0].reject(thrown);

      await expect(second).rejects.toBe(thrown);
      await vi.waitFor(() => expect(en.calls).toHaveLength(2));
      en.calls[1].resolve({ a: 'en' });
      await first;

      await vi.waitFor(() => expect(instance.locale).toBe('en'));
    });

    it('does not resume a call whose other loader threw control flow once an undo puts its locale back', async () => {
      const common = held();
      const x = held();
      const en = held();
      const thrown = new Redirect(303, '/login');
      const instance = new i18n({
        parser: valueParser,
        loaders: [
          { namespace: 'common', locale: 'de', loader: common.loader },
          { namespace: 'x', locale: 'de', loader: x.loader },
          { namespace: 'common', locale: 'en', loader: en.loader },
        ],
      });

      const first = instance.loadTranslations('de', '/');
      const second = instance.setLocale('en');
      instance.invalidate('de', 'x');

      common.calls[0].reject(thrown);
      x.calls[0].resolve({ k: 'x' });
      await macrotask();

      en.calls[0].reject(thrown);
      await expect(second).rejects.toBe(thrown);
      await macrotask();

      expect(x.loader).toHaveBeenCalledTimes(1);
      await first;
      expect(instance.locale).toBeUndefined();
      expect(instance.translations).toEqual({});
      expect(instance.loading).toBe(false);
    });
  });

  it('a severed trigger joins the load a later trigger started instead of fetching again', async () => {
    let calls = 0;
    const resolvers: Array<(value: any) => void> = [];
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: () => new Promise<any>((resolve) => { calls += 1; resolvers.push(resolve); }) },
      ],
    });

    const stale = instance.loadTranslations('en', '/');
    instance.invalidate('en');

    const fresh = instance.loadTranslations('en', '/');

    resolvers[0]?.({ greeting: 'stale' });
    resolvers[1]?.({ greeting: 'fresh' });
    await stale;
    await fresh;

    expect(calls).toBe(2);
    expect(instance.t('common.greeting')).toBe('fresh');
    expect(instance.locale).toBe('en');
  });

  it('a severed trigger activates at once when a warm load delivered its part first', async () => {
    let calls = 0;
    const resolvers: Array<(value: any) => void> = [];
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: () => new Promise<any>((resolve) => { calls += 1; resolvers.push(resolve); }) },
      ],
    });

    const stale = instance.loadTranslations('en', '/');
    instance.invalidate('en');

    const warm = instance.loadTranslations('en', '/', { activate: false });

    resolvers[1]?.({ greeting: 'fresh' });
    await warm;

    expect(instance.locale).toBeUndefined();

    resolvers[0]?.({ greeting: 'stale' });
    await stale;

    expect(calls).toBe(2);
    expect(instance.t('common.greeting')).toBe('fresh');
    expect(instance.locale).toBe('en');
  });

  it('a severed trigger makes the warm load it joins activate', async () => {
    let calls = 0;
    const resolvers: Array<(value: any) => void> = [];
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: () => new Promise<any>((resolve) => { calls += 1; resolvers.push(resolve); }) },
        { namespace: 'nav', locale: 'en', loader: async () => ({ home: 'Home' }) },
      ],
    });

    const stale = instance.loadTranslations('en', '/');
    instance.invalidate('en', 'common');

    const warm = instance.loadTranslations('en', '/', { activate: false });

    // The part the invalidation left lands once the severed load settles.
    resolvers[0]?.({ greeting: 'stale' });
    await vi.waitFor(() => expect(instance.translations.en).toEqual({ 'nav.home': 'Home' }));

    expect(instance.locale).toBeUndefined();

    resolvers[1]?.({ greeting: 'fresh' });
    await stale;
    await warm;

    expect(calls).toBe(2);
    expect(instance.t('common.greeting')).toBe('fresh');
    expect(instance.locale).toBe('en');
  });

  it('a severed trigger superseded by another locale fetches nothing again', async () => {
    const calls: Record<string, number> = {};
    const resolvers: Array<(value: any) => void> = [];
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: () => new Promise<any>((resolve) => { calls.en = (calls.en ?? 0) + 1; resolvers.push(resolve); }) },
        counterLoader('cs', calls),
      ],
    });

    const stale = instance.loadTranslations('en', '/');
    instance.invalidate('en');

    await instance.setLocale('cs');

    resolvers[0]?.({ greeting: 'stale' });
    await stale;

    expect(calls).toEqual({ en: 1, cs: 1 });
    expect(instance.locale).toBe('cs');
  });

  it('a severed trigger whose params a later trigger no longer wants fetches nothing again', async () => {
    const received: Loader.Params[] = [];
    const resolvers: Array<(value: any) => void> = [];
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        {
          namespace: 'article',
          locale: 'en',
          routes: [/^\/article\/(?<articleId>\d+)/],
          loader: ({ params }: Loader.Props) => new Promise<any>((resolve) => { received.push(params); resolvers.push(resolve); }),
        },
      ],
    });

    const stale = instance.loadTranslations('en', '/article/1');
    instance.invalidate('en');

    const current = instance.loadTranslations('en', '/article/2');

    resolvers[0]?.({ title: 'Article 1' });
    await stale;

    resolvers[1]?.({ title: 'Article 2' });
    await current;

    expect(received).toEqual([{ articleId: '1' }, { articleId: '2' }]);
    expect(instance.t('article.title')).toBe('Article 2');
  });

  it('a reconfiguration leaves a severed trigger to the next one', async () => {
    let calls = 0;
    const resolvers: Array<(value: any) => void> = [];
    const loaders = [
      { namespace: 'common', locale: 'en', loader: () => new Promise<any>((resolve) => { calls += 1; resolvers.push(resolve); }) },
    ];
    const instance = new i18n({ parser: valueParser, log, loaders });

    const stale = instance.loadTranslations('en', '/');

    await instance.loadConfig({ parser: valueParser, log, loaders });

    resolvers[0]?.({ greeting: 'stale' });
    await stale;

    expect(calls).toBe(1);
    expect(instance.locale).toBeUndefined();
    expect(instance.rawTranslations).toEqual({});
  });

  it('a load trigger after a mid-flight `invalidate` refetches instead of joining the severed load', async () => {
    let calls = 0;
    const resolvers: Array<(value: any) => void> = [];
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: () => new Promise<any>((resolve) => { calls += 1; resolvers.push(resolve); }) },
      ],
    });

    const stale = instance.loadTranslations('en', '/');
    instance.invalidate('en');

    const fresh = instance.loadTranslations('en', '/');

    // The post-invalidation trigger must start a NEW load, not join the
    // severed one.
    expect(fresh).not.toBe(stale);
    expect(calls).toBe(2);

    resolvers[1]?.({ greeting: 'fresh' });
    await fresh;
    resolvers[0]?.({ greeting: 'stale' });
    await stale;

    // The stale settle must neither overwrite the fresh data nor resurrect
    // the bookkeeping the invalidation dropped.
    expect(instance.t('common.greeting')).toBe('fresh');

    await instance.loadTranslations('en', '/');
    expect(calls).toBe(2);
  });

  it('a load trigger with nothing to fetch activates at once instead of waiting for a severed load', async () => {
    const resolvers: Array<(value: any) => void> = [];
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: () => new Promise<any>((resolve) => { resolvers.push(resolve); }) },
      ],
    });

    const stale = instance.loadTranslations('en', '/');
    instance.invalidate('en');
    // A hand-off while a load is in flight is unsupported, and warns; it is the
    // one way to record the namespace before its severed load settles.
    instance.hydrate({ translations: { en: { common: { greeting: 'supplied' } } } });

    void instance.loadTranslations('en', '/');

    expect(instance.locale).toBe('en');

    resolvers[0]?.({ greeting: 'stale' });
    await stale;

    expect(instance.t('common.greeting')).toBe('supplied');
  });

  it('a reconfiguration with nothing to fetch activates without waiting for the load it replaced', async () => {
    const resolvers: Array<(value: any) => void> = [];
    const loaders = [
      { namespace: 'common', locale: 'en', loader: () => new Promise<any>((resolve) => { resolvers.push(resolve); }) },
    ];
    const instance = new i18n({ parser: valueParser, log, initLocale: 'en', loaders });

    const reconfigured = instance.loadConfig({
      parser: valueParser,
      log,
      initLocale: 'en',
      translations: { en: { common: { greeting: 'new' } } },
    });

    await vi.waitFor(() => expect(instance.locale).toBe('en'));

    resolvers[0]?.({ greeting: 'old' });
    await reconfigured;

    expect(resolvers).toHaveLength(1);
    expect(instance.t('common.greeting')).toBe('new');
  });

  it('`invalidate` severs the loaders of a locale that ride in the load of another one', async () => {
    const calls: Record<string, number> = {};
    const resolvers: Array<(value: any) => void> = [];
    const instance = new i18n({
      parser: valueParser,
      log,
      fallbackLocale: 'de',
      loaders: [
        counterLoader('en', calls),
        { namespace: 'common', locale: 'de', loader: () => new Promise<any>((resolve) => { calls.de = (calls.de ?? 0) + 1; resolvers.push(resolve); }) },
      ],
    });

    const pending = instance.loadTranslations('en', '/');
    instance.invalidate('de');

    resolvers[0]?.({ greeting: 'stale' });
    await vi.waitFor(() => expect(calls.de).toBe(2));

    // The fallback locale's part predates the invalidation; the rest lands,
    // and the locale waits for the part fetched again.
    expect(instance.translations.de).toBeUndefined();
    expect(instance.translations.en).toEqual({ 'common.greeting': 'Hello en' });
    expect(instance.locale).toBeUndefined();

    resolvers[1]?.({ greeting: 'fresh' });
    await pending;

    expect(calls).toEqual({ en: 1, de: 2 });
    expect(instance.translations.de).toEqual({ 'common.greeting': 'fresh' });
    expect(instance.locale).toBe('en');
  });

  it('severs the load of a loader that invalidates before its first `await`, and fetches it again', async () => {
    let calls = 0;
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [{
        namespace: 'common',
        locale: 'en',
        loader: async () => {
          calls += 1;
          const stale = calls === 1;
          if (stale) instance.invalidate('en');
          return { greeting: stale ? 'stale' : 'fresh' };
        },
      }],
    });

    await instance.loadTranslations('en', '/');

    expect(calls).toBe(2);
    expect(instance.translations.en).toEqual({ 'common.greeting': 'fresh' });
    expect(instance.locale).toBe('en');
  });

  it.each(['before', 'after'])('fetches a loader that invalidates what it loads %s its first `await` once more, then leaves it to the next trigger', async (when) => {
    let calls = 0;
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [{
        namespace: 'common',
        locale: 'en',
        loader: async () => {
          calls += 1;
          if (when === 'after') await Promise.resolve();
          // Bounded, so a loop would show in the count rather than hang.
          if (calls < 10) instance.invalidate('en');
          return { greeting: `${calls}` };
        },
      }],
    });

    await instance.loadTranslations('en', '/');

    expect(calls).toBe(2);
    expect(instance.locale).toBeUndefined();
    expect(instance.loading).toBe(false);
    expect(instance.translations).toEqual({});
  });

  describe('of one namespace', () => {
    type Calls = Record<string, number>;

    const counted = (calls: Calls, namespace: string, locale: string) => ({
      namespace,
      locale,
      loader: async () => {
        const name = `${namespace}.${locale}`;

        calls[name] = (calls[name] ?? 0) + 1;

        return { title: `${name} ${calls[name]}` };
      },
    });

    type Resolvers = Record<string, Array<(value: any) => void>>;

    const deferred = (calls: Calls, resolvers: Resolvers, namespace: string) => ({
      namespace,
      locale: 'en',
      loader: () => new Promise<any>((resolve) => {
        const name = `${namespace}.en`;

        calls[name] = (calls[name] ?? 0) + 1;
        (resolvers[name] ??= []).push(resolve);
      }),
    });

    // Resolves the `round`th call of every deferred loader.
    const release = (resolvers: Resolvers, round: number, title: string) => {
      Object.values(resolvers).forEach((queue) => queue[round]?.({ title }));
    };

    it('refetches only that namespace of that locale, and keeps it displayed meanwhile', async () => {
      const calls: Calls = {};
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [counted(calls, 'common', 'en'), counted(calls, 'editor', 'en'), counted(calls, 'editor', 'cs')],
      });

      await instance.loadTranslations('cs', '/');
      await instance.loadTranslations('en', '/');

      instance.invalidate('en', 'editor');

      expect(instance.t('editor.title')).toBe('editor.en 1');

      await instance.loadTranslations('cs', '/');
      await instance.loadTranslations('en', '/');

      expect(calls).toEqual({ 'common.en': 1, 'editor.en': 2, 'editor.cs': 1 });
      expect(instance.t('editor.title')).toBe('editor.en 2');
    });

    it('covers every locale when no locale is named', async () => {
      const calls: Calls = {};
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [counted(calls, 'common', 'en'), counted(calls, 'editor', 'en'), counted(calls, 'editor', 'cs')],
      });

      instance.hydrate({ translations: { cs: { editor: { seeded: 'Seeded' } } } });

      await instance.loadTranslations('cs', '/');
      await instance.loadTranslations('en', '/');

      expect(calls).toEqual({ 'common.en': 1, 'editor.en': 1 });

      instance.invalidate(undefined, 'editor');

      await instance.loadTranslations('cs', '/');
      await instance.loadTranslations('en', '/');

      expect(calls).toEqual({ 'common.en': 1, 'editor.en': 2, 'editor.cs': 1 });
    });

    it('drops the namespace record of a plain hand-off', async () => {
      const calls: Calls = {};
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [counted(calls, 'common', 'en'), counted(calls, 'editor', 'en')],
      });

      instance.hydrate({ translations: { en: { editor: { seeded: 'Seeded' }, common: { seeded: 'Seeded' } } } });

      await instance.loadTranslations('en', '/');

      expect(calls).toEqual({});

      instance.invalidate('en', 'editor');
      await instance.loadTranslations('en', '/');

      expect(calls).toEqual({ 'editor.en': 1 });
    });

    it('severs only the loaders of that namespace, lets the rest of the load land, and fetches them again', async () => {
      const calls: Calls = {};
      const resolvers: Array<(value: any) => void> = [];
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [
          counted(calls, 'common', 'en'),
          { namespace: 'editor', locale: 'en', loader: () => new Promise<any>((resolve) => { calls['editor.en'] = (calls['editor.en'] ?? 0) + 1; resolvers.push(resolve); }) },
        ],
      });

      const pending = instance.loadTranslations('en', '/');
      instance.invalidate('en', 'editor');

      resolvers[0]?.({ title: 'stale' });
      await vi.waitFor(() => expect(calls['editor.en']).toBe(2));

      expect(instance.translations.en).toEqual({ 'common.title': 'common.en 1' });
      expect(instance.locale).toBeUndefined();

      resolvers[1]?.({ title: 'fresh' });
      await pending;

      expect(calls).toEqual({ 'common.en': 1, 'editor.en': 2 });
      expect(instance.t('editor.title')).toBe('fresh');
      expect(instance.locale).toBe('en');
    });

    it('leaves the rest of the load it severed within reach of a later invalidation', async () => {
      const calls: Calls = {};
      const resolvers: Resolvers = {};
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [deferred(calls, resolvers, 'common'), deferred(calls, resolvers, 'editor')],
      });

      const pending = instance.loadTranslations('en', '/');
      instance.invalidate('en', 'editor');
      instance.invalidate('en', 'common');

      release(resolvers, 0, 'stale');
      await vi.waitFor(() => expect(calls).toEqual({ 'common.en': 2, 'editor.en': 2 }));

      expect(instance.rawTranslations).toEqual({});

      release(resolvers, 1, 'fresh');
      await pending;

      expect(instance.translations.en).toEqual({ 'common.title': 'fresh', 'editor.title': 'fresh' });
      expect(instance.locale).toBe('en');
    });

    it('leaves the rest of the load it severed within reach of `destroy()`', async () => {
      const calls: Calls = {};
      const resolvers: Resolvers = {};
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [deferred(calls, resolvers, 'common'), deferred(calls, resolvers, 'editor')],
      });

      const pending = instance.loadTranslations('en', '/');
      instance.invalidate('en', 'editor');
      instance.destroy();

      release(resolvers, 0, 'late');
      await pending;

      expect(calls).toEqual({ 'common.en': 1, 'editor.en': 1 });
      expect(instance.rawTranslations).toEqual({});
    });

    it('leaves the rest of the load it severed within reach of a reconfiguration', async () => {
      const calls: Calls = {};
      const resolvers: Resolvers = {};
      const loaders = [deferred(calls, resolvers, 'common'), deferred(calls, resolvers, 'editor')];
      const instance = new i18n({ parser: valueParser, log, loaders });

      const pending = instance.loadTranslations('en', '/');
      instance.invalidate('en', 'editor');
      await instance.loadConfig({ parser: valueParser, log, loaders });

      release(resolvers, 0, 'stale');
      await pending;

      expect(calls).toEqual({ 'common.en': 1, 'editor.en': 1 });
      expect(instance.rawTranslations).toEqual({});
    });

    it('keeps a trigger from joining a load in flight that leaves the invalidated namespace out', async () => {
      const calls: Calls = {};
      const resolvers: Resolvers = {};
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [deferred(calls, resolvers, 'common'), deferred(calls, resolvers, 'editor')],
      });

      const loaded = instance.loadTranslations('en', '/');
      release(resolvers, 0, 'first');
      await loaded;

      instance.invalidate('en', 'common');
      const commonOnly = instance.loadTranslations('en', '/');

      instance.invalidate('en', 'editor');
      const both = instance.loadTranslations('en', '/');

      expect(both).not.toBe(commonOnly);
      expect(calls['editor.en']).toBe(2);

      release(resolvers, 1, 'second');
      release(resolvers, 2, 'second');
      await commonOnly;
      await both;

      expect(instance.translations.en).toEqual({ 'common.title': 'second', 'editor.title': 'second' });
    });

    it('retries a loader that failed rather than join the load fetching a severed part again', async () => {
      const calls: Calls = {};
      const resolvers: Resolvers = {};
      let failing = true;
      const instance = new i18n({
        parser: valueParser,
        log: { level: 'error', logger: { error: () => {}, warn: () => {}, debug: () => {} } },
        loaders: [
          {
            namespace: 'common',
            locale: 'en',
            loader: async () => {
              calls['common.en'] = (calls['common.en'] ?? 0) + 1;

              if (failing) throw new Error('down');

              return { title: 'recovered' };
            },
          },
          deferred(calls, resolvers, 'editor'),
        ],
      });

      const first = instance.loadTranslations('en', '/');
      instance.invalidate('en', 'editor');

      release(resolvers, 0, 'stale');
      await vi.waitFor(() => expect(calls['editor.en']).toBe(2));

      failing = false;
      const second = instance.loadTranslations('en', '/');

      release(resolvers, 1, 'fresh');
      release(resolvers, 2, 'fresh');
      await first;
      await second;

      expect(calls['common.en']).toBe(2);
      expect(instance.translations.en).toEqual({ 'common.title': 'recovered', 'editor.title': 'fresh' });
    });

    it('leaves the locale to expire at its original stamp', async () => {
      vi.useFakeTimers();
      try {
        const calls: Calls = {};
        const instance = new i18n({
          parser: valueParser,
          log,
          cache: 1000,
          loaders: [counted(calls, 'common', 'en'), counted(calls, 'editor', 'en')],
        });

        await instance.loadTranslations('en', '/');

        vi.advanceTimersByTime(600);
        instance.invalidate('en', 'editor');
        await instance.loadTranslations('en', '/');

        expect(calls).toEqual({ 'common.en': 1, 'editor.en': 2 });

        vi.advanceTimersByTime(500);
        await instance.loadTranslations('en', '/');

        expect(calls).toEqual({ 'common.en': 2, 'editor.en': 3 });
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('`loadConfig` marks previous loads stale so a reconfiguration refetches', async () => {
    const calls: Record<string, number> = {};
    const instance = new i18n({ parser, log, loaders: [counterLoader('en', calls)] });

    await instance.loadTranslations('en', '/');
    expect(calls.en).toBe(1);

    let reconfiguredCalls = 0;
    await instance.loadConfig({
      parser,
      log,
      loaders: [{ namespace: 'common', locale: 'en', loader: async () => { reconfiguredCalls += 1; return { greeting: 'Hi' }; } }],
    });
    await instance.loadTranslations('en', '/');

    expect(reconfiguredCalls).toBe(1);
  });

  it('`loadConfig` during an in-flight load discards it and fetches through the new loaders', async () => {
    const resolvers: Array<(value: any) => void> = [];
    let oldCalls = 0;
    let newCalls = 0;

    const instance = new i18n({
      parser: valueParser,
      log,
      initLocale: 'en',
      loaders: [
        { namespace: 'common', locale: 'en', loader: () => new Promise<any>((resolve) => { oldCalls += 1; resolvers.push(resolve); }) },
      ],
    });
    expect(oldCalls).toBe(1);

    const reconfigured = instance.loadConfig({
      parser: valueParser,
      log,
      initLocale: 'en',
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => { newCalls += 1; return { greeting: 'new' }; } },
      ],
    });

    resolvers[0]?.({ greeting: 'old' });
    await reconfigured;

    // The reconfiguration must fetch through the NEW loaders, not adopt the
    // old-config load that was still in flight.
    expect(newCalls).toBe(1);
    expect(instance.t('common.greeting')).toBe('new');

    await instance.loadTranslations('en');
    expect(newCalls).toBe(1);
  });
});

describe('i18n loaders with `cache: false`', () => {
  type Calls = Record<string, number>;

  const setup = (calls: Calls, source = { version: 1 }) => [
    { namespace: 'common', locale: 'en', loader: async () => { calls.common = (calls.common ?? 0) + 1; return { greeting: 'Hello' }; } },
    { namespace: 'about', locale: 'en', routes: ['/about'], loader: async () => { calls.about = (calls.about ?? 0) + 1; return { title: 'About' }; } },
    {
      namespace: 'live',
      locale: 'en',
      cache: false as const,
      loader: async () => { calls.live = (calls.live ?? 0) + 1; return { title: `v${source.version}` }; },
    },
  ];

  it('runs on every trigger that selects it, and its data is applied each time', async () => {
    const calls: Calls = {};
    const source = { version: 1 };
    const instance = new i18n({ parser: valueParser, log, loaders: setup(calls, source) });

    await instance.loadTranslations('en', '/');

    source.version = 2;
    await instance.loadTranslations('en', '/');
    await instance.loadNamespace('live');

    expect(calls).toEqual({ common: 1, live: 3 });
    expect(instance.t('live.title')).toBe('v2');
  });

  it('drops a key its source no longer returns', async () => {
    let data: Record<string, string> = { kept: 'Kept', dropped: 'Dropped' };
    const instance = new i18n({ parser, log, loaders: [{ namespace: 'live', locale: 'en', cache: false as const, loader: async () => data }] });

    await instance.loadTranslations('en', '/');

    data = { kept: 'Kept 2' };
    await instance.loadTranslations('en', '/');

    expect(instance.translations.en).toEqual({ 'live.kept': 'Kept 2' });
  });

  it('joins a load in flight like any other loader', async () => {
    const calls: Calls = {};
    const instance = new i18n({ parser: valueParser, log, loaders: setup(calls) });

    const first = instance.loadTranslations('en', '/');
    const second = instance.loadTranslations('en', '/');

    expect(second).toBe(first);

    await second;

    expect(calls.live).toBe(1);
  });

  it('starts no `cache` window', async () => {
    vi.useFakeTimers();
    try {
      const calls: Calls = {};
      const instance = new i18n({ parser: valueParser, log, cache: 1000, loaders: setup(calls).filter(({ namespace }) => namespace !== 'common') });

      await instance.loadTranslations('en', '/');

      vi.advanceTimersByTime(900);
      await instance.setRoute('/about');

      // The window starts with the first data a caching loader delivered.
      vi.advanceTimersByTime(600);
      await instance.setRoute('/about');

      expect(calls).toEqual({ live: 3, about: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['with records', (server: I18n) => server.snapshot({ records: true })],
    ['without records', (server: I18n) => ({ translations: server.snapshot(), locale: 'en', route: '/' })],
  ])('starts no `cache` window from a hand-off %s either', async (_, envelopeOf) => {
    vi.useFakeTimers();
    try {
      const loaders = (calls: Calls) => setup(calls).filter(({ namespace }) => namespace !== 'common');
      const server = new i18n({ parser: valueParser, log, loaders: loaders({}) });

      await server.loadTranslations('en', '/');

      const calls: Calls = {};
      const client = new i18n({ parser: valueParser, log, cache: 1000, loaders: loaders(calls) });

      client.hydrate(envelopeOf(server));
      await client.loadTranslations('en', '/');

      vi.advanceTimersByTime(900);
      await client.setRoute('/about');

      vi.advanceTimersByTime(600);
      await client.setRoute('/about');

      expect(calls).toEqual({ live: 2, about: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves the `cache` window to a caching loader it shares a namespace with after a hand-off', async () => {
    vi.useFakeTimers();
    try {
      const loaders = (calls: Calls) => [
        { namespace: 'page', locale: 'en', cache: false as const, loader: async () => { calls.live = (calls.live ?? 0) + 1; return { live: 'L' }; } },
        { namespace: 'page', locale: 'en', routes: ['/'], loader: async () => { calls.cached = (calls.cached ?? 0) + 1; return { cached: 'C' }; } },
      ];
      const server = new i18n({ parser: valueParser, log, loaders: loaders({}) });

      await server.loadTranslations('en', '/');

      const calls: Calls = {};
      const client = new i18n({ parser: valueParser, log, cache: 1000, loaders: loaders(calls) });

      client.hydrate(server.snapshot({ records: true }));
      await client.loadTranslations('en', '/');

      expect(calls).toEqual({});

      vi.advanceTimersByTime(1000);
      await client.loadTranslations('en', '/');

      expect(calls).toEqual({ cached: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('lands what it delivers while the `cache` window of its locale elapses', async () => {
    vi.useFakeTimers();
    try {
      const calls: Calls = {};
      const resolvers: Array<(value: any) => void> = [];
      const [common] = setup(calls);
      const instance = new i18n({
        parser: valueParser,
        log,
        cache: 1000,
        loaders: [
          common,
          { namespace: 'editor', locale: 'en', cache: false as const, routes: ['/editor'], loader: () => new Promise<any>((resolve) => { resolvers.push(resolve); }) },
        ],
      });

      await instance.loadTranslations('en', '/');
      vi.advanceTimersByTime(1500);

      const warm = instance.loadNamespace('editor');
      await instance.setRoute('/');

      resolvers[0]?.({ title: 'Editor' });
      await warm;

      expect(calls).toEqual({ common: 2 });
      expect(instance.t('editor.title')).toBe('Editor');
    } finally {
      vi.useRealTimers();
    }
  });

  it('is severed by `invalidate()` like any other loader', async () => {
    let calls = 0;
    const resolvers: Array<(value: any) => void> = [];
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'live', locale: 'en', cache: false as const, loader: () => new Promise<any>((resolve) => { calls += 1; resolvers.push(resolve); }) },
      ],
    });

    const pending = instance.loadTranslations('en', '/');
    instance.invalidate('en', 'live');

    resolvers[0]?.({ title: 'stale' });
    await vi.waitFor(() => expect(calls).toBe(2));

    expect(instance.rawTranslations).toEqual({});

    resolvers[1]?.({ title: 'fresh' });
    await pending;

    expect(instance.t('live.title')).toBe('fresh');
  });

  describe('with route params', () => {
    const article = (received: Loader.Params[]) => ({
      namespace: 'article',
      locale: 'en',
      cache: false as const,
      routes: [/^\/article\/(?<articleId>\d+)/],
      loader: async ({ params }: Loader.Props) => {
        received.push(params);

        return { title: `Article ${params.articleId}` };
      },
    });

    it('serves what it delivered last off its routes', async () => {
      const received: Loader.Params[] = [];
      const instance = new i18n({ parser: valueParser, log, loaders: [article(received)] });

      await instance.loadTranslations('en', '/article/1');
      await instance.setRoute('/');
      await instance.loadNamespace('article');
      await instance.loadNamespace('article');

      expect(received).toEqual([{ articleId: '1' }]);
      expect(instance.t('article.title')).toBe('Article 1');
    });

    it('is handed over with the params it delivered for', async () => {
      const server = new i18n({ parser: valueParser, log, loaders: [article([])] });

      await server.loadTranslations('en', '/article/1');

      const envelope = server.snapshot({ records: true });

      expect(envelope.translations).toEqual({ en: { article: { title: 'Article 1' } } });
      expect(envelope.records).toHaveLength(1);

      const received: Loader.Params[] = [];
      const client = new i18n({ parser: valueParser, log, loaders: [article(received)] });

      client.hydrate(envelope);
      await client.loadTranslations('en', '/article/1');
      await client.setRoute('/');
      await client.loadNamespace('article');

      expect(received).toEqual([]);

      await client.setRoute('/article/2');

      expect(received).toEqual([{ articleId: '2' }]);
      expect(client.t('article.title')).toBe('Article 2');
    });
  });

  it('is served by a hand-off with records for the pass it arrived with', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: setup({}) });

    await server.loadTranslations('en', '/');

    const envelope = server.snapshot({ records: true });

    expect(envelope.records).toHaveLength(2);

    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, loaders: setup(calls) });

    client.hydrate(envelope);
    await client.loadTranslations('en', '/');

    expect(calls).toEqual({});
    expect(client.t('live.title')).toBe('v1');

    await client.setRoute('/about');
    await client.setRoute('/');

    expect(calls).toEqual({ about: 1, live: 2 });
  });

  it('is served by a plain hand-off for the pass the first trigger after it settles', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: setup({}) });

    await server.loadTranslations('en', '/');

    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, loaders: setup(calls) });

    client.hydrate({ translations: server.snapshot(), locale: 'en' });
    await client.loadTranslations('en', '/');
    await client.setRoute('/');

    expect(calls).toEqual({});

    await client.setRoute('/about');

    expect(calls).toEqual({ about: 1, live: 1 });
  });

  it('keeps its hand-off through warm triggers, until an activating one leaves the pass the envelope named', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: setup({}) });

    await server.loadTranslations('en', '/');

    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, loaders: setup(calls) });

    client.hydrate(server.snapshot({ records: true }));
    await client.loadTranslations('en', '/about', { activate: false });

    expect(calls).toEqual({ about: 1 });

    await client.setRoute('/about');

    expect(calls).toEqual({ about: 1, live: 1 });
  });

  it('hands over no record of what it delivered under a previous config', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: setup({}) });

    await server.loadTranslations('en', '/');
    await server.loadConfig({ parser: valueParser, log, loaders: setup({}) });

    expect(server.snapshot({ records: true }).records).toEqual([]);
  });

  it('keeps its hand-off when the `cache` window of its locale elapses', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: setup({}) });

    await server.loadTranslations('en', '/');

    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, cache: 0, loaders: setup(calls) });

    client.hydrate(server.snapshot({ records: true }));
    await client.loadTranslations('en', '/');

    expect(calls).toEqual({ common: 1 });
  });

  it('runs within the pass once `invalidate()` dropped the hand-off', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: setup({}) });

    await server.loadTranslations('en', '/');

    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, loaders: setup(calls) });

    client.hydrate(server.snapshot({ records: true }));
    client.invalidate('en', 'live');
    await client.loadTranslations('en', '/');

    expect(calls).toEqual({ live: 1 });
  });
});

describe('i18n `cache` of a loader and `cache: false` of the config', () => {
  type Calls = Record<string, number>;

  const counted = (calls: Calls, namespace: string, rest: Record<string, unknown> = {}) => ({
    namespace,
    locale: 'en',
    loader: async () => {
      calls[namespace] = (calls[namespace] ?? 0) + 1;

      return { title: `${namespace} ${calls[namespace]}` };
    },
    ...rest,
  });

  const items = [/^\/i\/(?<id>\d+)$/];

  const clocked = async (run: () => Promise<void>) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      await run();
    } finally {
      vi.useRealTimers();
    }
  };

  const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);

  describe('a loader\'s own window', () => {
    it('elapses exactly, for that loader alone, and opens again at the refetch', () => clocked(async () => {
      const calls: Calls = {};
      const instance = new i18n({ parser: valueParser, log, loaders: [counted(calls, 'common'), counted(calls, 'live', { cache: 1000 })] });

      await instance.loadTranslations('en', '/');
      pass(999);
      await instance.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 1, live: 1 });

      pass(1);
      await instance.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 1, live: 2 });
      expect(instance.t('live.title')).toBe('live 2');

      pass(999);
      await instance.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 1, live: 2 });

      pass(1);
      await instance.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 1, live: 3 });
    }));

    it('is outside the config\'s window, and the config\'s loaders outside its own', () => clocked(async () => {
      const calls: Calls = {};
      const instance = new i18n({
        parser: valueParser,
        log,
        cache: 1000,
        loaders: [counted(calls, 'common'), counted(calls, 'pinned', { cache: Number.POSITIVE_INFINITY }), counted(calls, 'live', { cache: 300 })],
      });

      await instance.loadTranslations('en', '/');
      pass(300);
      await instance.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 1, pinned: 1, live: 2 });

      pass(700);
      await instance.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 2, pinned: 1, live: 3 });
    }));

    it('starts no window of its locale', () => clocked(async () => {
      const calls: Calls = {};
      const instance = new i18n({
        parser: valueParser,
        log,
        cache: 1000,
        loaders: [counted(calls, 'live', { cache: 5000 }), counted(calls, 'about', { routes: ['/about'] })],
      });

      await instance.loadTranslations('en', '/');
      pass(900);
      await instance.loadTranslations('en', '/about');
      pass(900);
      await instance.loadTranslations('en', '/about');

      // The locale's window opened with `about`, 900 ms ago.
      expect(calls).toEqual({ live: 1, about: 1 });
    }));

    it('is measured from the loader\'s first data, as the locale\'s is', () => clocked(async () => {
      const calls: Calls = {};
      const instance = new i18n({ parser: valueParser, log, loaders: [counted(calls, 'item', { routes: items, cache: 1000 })] });

      await instance.loadTranslations('en', '/i/1');
      pass(600);
      await instance.loadTranslations('en', '/i/2');
      expect(calls.item).toBe(2);

      pass(400);
      await instance.loadTranslations('en', '/i/2');
      expect(calls.item).toBe(3);
    }));

    it('ends for the locales it is a fallback of too', () => clocked(async () => {
      const calls: Calls = {};
      const instance = new i18n({
        parser: valueParser,
        log,
        fallbackLocale: 'en',
        loaders: [counted(calls, 'live', { cache: 1000 }), { namespace: 'live', locale: 'cs', loader: async () => ({}) }],
      });

      await instance.loadTranslations('cs', '/');
      pass(1000);
      await instance.loadTranslations('cs', '/');

      expect(calls.live).toBe(2);
      expect(instance.t('live.title')).toBe('live 2');
    }));

    it('is not evaluated by a warm load or `loadNamespace()`', () => clocked(async () => {
      const calls: Calls = {};
      const instance = new i18n({ parser: valueParser, log, loaders: [counted(calls, 'live', { cache: 1000 })] });

      await instance.loadTranslations('en', '/');
      pass(1000);
      await instance.loadTranslations('en', '/', { activate: false });
      await instance.loadNamespace('live');
      expect(calls.live).toBe(1);

      await instance.setRoute('/');
      expect(calls.live).toBe(2);
    }));

    it('is judged by `preload()`, whose token keeps its call from judging it again', () => clocked(async () => {
      const calls: Calls = {};
      const instance = new i18n({ parser: valueParser, log, loaders: [counted(calls, 'live', { cache: 1000 })] });

      await instance.loadTranslations('en', '/');
      pass(1000);

      const preloaded = await instance.preload('en', '/next');

      expect(calls.live).toBe(2);
      pass(1000);
      await instance.setRoute('/next', { preloaded });
      expect(calls.live).toBe(2);
      expect(instance.t('live.title')).toBe('live 2');

      // The window opened with the preload's fetch.
      await instance.setRoute('/');
      expect(calls.live).toBe(3);
    }));

    it('covers what is parked for it', () => clocked(async () => {
      const calls: Calls = {};
      const instance = new i18n({ parser: valueParser, log, loaders: [counted(calls, 'item', { routes: items, cache: 1000 })] });

      await instance.loadTranslations('en', '/i/1', { activate: false });
      await instance.loadTranslations('en', '/i/1');
      await instance.loadTranslations('en', '/i/2', { activate: false });
      expect(calls.item).toBe(2);

      await instance.setRoute('/i/2');
      expect(calls.item).toBe(2);
      expect(instance.t('item.title')).toBe('item 2');

      await instance.setRoute('/i/1');
      await instance.loadTranslations('en', '/i/2', { activate: false });
      expect(calls.item).toBe(4);

      pass(1000);
      await instance.setRoute('/i/2');
      expect(calls.item).toBe(5);
    }));

    it('ends at `invalidate()`, and the refetch opens a new one', () => clocked(async () => {
      const calls: Calls = {};
      const instance = new i18n({ parser: valueParser, log, loaders: [counted(calls, 'live', { cache: 1000 })] });

      await instance.loadTranslations('en', '/');
      pass(900);
      instance.invalidate('en', 'live');
      await instance.loadTranslations('en', '/');
      expect(calls.live).toBe(2);

      pass(900);
      await instance.loadTranslations('en', '/');
      expect(calls.live).toBe(2);

      pass(100);
      await instance.loadTranslations('en', '/');
      expect(calls.live).toBe(3);
    }));

    it('fetches again what was in flight for other params when it elapsed', () => clocked(async () => {
      let runs = 0;
      const pending: Array<() => void> = [];
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [{
          namespace: 'item',
          locale: 'en',
          routes: items,
          cache: 1000,
          loader: ({ params }: { params?: Record<string, string> }) => {
            const run = runs += 1;

            return run === 2
              ? new Promise<Record<string, string>>((resolve) => { pending.push(() => resolve({ title: `item ${params?.id} run ${run}` })); })
              : Promise.resolve({ title: `item ${params?.id} run ${run}` });
          },
        }],
      });

      await instance.loadTranslations('en', '/i/1');

      const warm = instance.loadTranslations('en', '/i/2', { activate: false });

      pass(1000);

      const shown = instance.setRoute('/i/2');

      pending.forEach((release) => release());
      await Promise.all([warm, shown]);

      expect(runs).toBe(3);
      expect(instance.t('item.title')).toBe('item 2 run 3');
    }));

    it('starts at `hydrate()`, with records and without', () => clocked(async () => {
      const calls: Calls = {};
      const config = () => ({ parser: valueParser, log, loaders: [counted(calls, 'common'), counted(calls, 'live', { cache: 1000 })] });
      const server = new i18n(config());

      await server.loadTranslations('en', '/');

      const recorded = new i18n(config());
      const plain = new i18n(config());

      recorded.hydrate(server.snapshot({ records: true }));
      plain.hydrate({ translations: server.snapshot() });

      pass(999);
      await recorded.loadTranslations('en', '/');
      await plain.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 1, live: 1 });

      pass(1);
      await recorded.loadTranslations('en', '/');
      await plain.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 1, live: 3 });
    }));

    it('leaves a plain hand-off\'s record of its namespace to itself', () => clocked(async () => {
      const calls: Calls = {};
      const config = () => ({ parser: valueParser, log, cache: 1000, loaders: [counted(calls, 'common'), counted(calls, 'live', { cache: 5000 })] });
      const server = new i18n(config());

      await server.loadTranslations('en', '/');

      const client = new i18n(config());

      client.hydrate({ translations: server.snapshot() });
      pass(1000);
      await client.loadTranslations('en', '/');

      expect(calls).toEqual({ common: 2, live: 1 });
    }));

    it('runs early, never late, when a plain hand-off names a namespace it shares with a loader under the config\'s window', () => clocked(async () => {
      const calls: Calls = {};
      const shared = (name: string, rest: Record<string, unknown> = {}) => ({
        namespace: 'shared',
        locale: 'en',
        loader: async () => {
          calls[name] = (calls[name] ?? 0) + 1;

          return { [name]: `${name} ${calls[name]}` };
        },
        ...rest,
      });
      const client = new i18n({ parser: valueParser, log, cache: 1000, loaders: [shared('config'), shared('own', { cache: 5000 })] });

      // `snapshot()` leaves out a namespace several loaders feed; data of its own may name it.
      client.hydrate({ translations: { en: { shared: { config: 'config 0', own: 'own 0' } } } });
      pass(999);
      await client.loadTranslations('en', '/');
      expect(calls).toEqual({});

      pass(1);
      await client.loadTranslations('en', '/');
      expect(calls).toEqual({ config: 1, own: 1 });
    }));

    it('runs early, never late, when a plain hand-off names a namespace two loaders of their own windows share', () => clocked(async () => {
      const calls: Calls = {};
      const shared = (name: string, cache: number) => ({
        namespace: 'shared',
        locale: 'en',
        cache,
        loader: async () => {
          calls[name] = (calls[name] ?? 0) + 1;

          return { [name]: `${name} ${calls[name]}` };
        },
      });
      const client = new i18n({ parser: valueParser, log, loaders: [shared('short', 1000), shared('long', 5000)] });

      client.hydrate({ translations: { en: { shared: { short: 'short 0', long: 'long 0' } } } });
      pass(999);
      await client.loadTranslations('en', '/');
      expect(calls).toEqual({});

      // The shorter window drops the namespace record both loaders were held back by.
      pass(1);
      await client.loadTranslations('en', '/');
      expect(calls).toEqual({ short: 1, long: 1 });
    }));

    it('starts no window of the locale when a plain hand-off names only the namespace of a loader with a window of its own', () => clocked(async () => {
      const calls: Calls = {};
      const client = new i18n({ parser: valueParser, log, cache: 1000, loaders: [counted(calls, 'common'), counted(calls, 'live', { cache: 5000 })] });

      client.hydrate({ translations: { en: { live: { title: 'hydrated' } } } });
      pass(600);
      await client.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 1 });

      // The locale's window opened with `common` at 600 ms, not at the hand-off.
      pass(400);
      await client.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 1 });
    }));

    it('opens at a hand-off with records only the windows of the loaders it recorded', () => clocked(async () => {
      const calls: Calls = {};
      const live = (fails = false) => ({
        namespace: 'live',
        locale: 'en',
        cache: 1000,
        loader: async () => {
          calls.live = (calls.live ?? 0) + 1;

          if (fails) throw new Error('live');

          return { title: `live ${calls.live}` };
        },
      });
      const translations = { en: { live: { seed: 'seed' } } };
      const server = new i18n({
        parser: valueParser,
        log: { level: 'error' as const, logger: { error: () => undefined } as any },
        translations,
        loaders: [counted(calls, 'common', { cache: 1000 }), live(true)],
      });

      await server.loadTranslations('en', '/');

      // The hand-off names `live` by its seed, but records only `common`.
      const client = new i18n({ parser: valueParser, log, translations, loaders: [counted(calls, 'common', { cache: 1000 }), live()] });

      client.hydrate(server.snapshot({ records: true }));
      pass(600);
      await client.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 1, live: 2 });

      pass(400);
      await client.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 2, live: 2 });
    }));

    it('reads only the enumerable keys of a plain hand-off\'s payload for a namespace', () => clocked(async () => {
      const calls: Calls = {};
      const client = new i18n({ parser: valueParser, log, cache: 1000, loaders: [counted(calls, 'length')] });

      // An off-contract payload: an array's `length` is no key of its data.
      client.hydrate({ translations: { en: ['x', 'y'] } });
      pass(600);
      await client.loadTranslations('en', '/');
      expect(calls).toEqual({ length: 1 });

      pass(400);
      await client.loadTranslations('en', '/');
      expect(calls).toEqual({ length: 1 });
    }));

    it('opens the locale\'s window at a plain hand-off whose first key no loader feeds', () => clocked(async () => {
      const calls: Calls = {};
      const client = new i18n({ parser: valueParser, log, cache: 1000, loaders: [counted(calls, 'common')] });

      client.hydrate({ translations: { en: { seed: { title: 'seed' }, common: { title: 'hydrated' } } } });
      pass(999);
      await client.loadTranslations('en', '/');
      expect(calls).toEqual({});

      pass(1);
      await client.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 1 });
    }));

    it('holds back a loader of its own `cache` whose namespace a plain hand-off names by a dotted key alone', () => clocked(async () => {
      const calls: Calls = {};
      const client = new i18n({ parser: valueParser, log, loaders: [counted(calls, 'live', { cache: false }), counted(calls, 'own', { cache: 1000 })] });

      client.hydrate({ translations: { en: { 'live.title': 'hydrated', 'own.title': 'hydrated' } } });
      pass(999);
      await client.loadTranslations('en', '/');
      expect(calls).toEqual({});

      pass(1);
      await client.loadTranslations('en', '/');
      expect(calls).toEqual({ own: 1 });

      await client.loadTranslations('en', '/other');
      expect(calls).toEqual({ live: 1, own: 1 });
    }));
  });

  describe('`cache: 0` of a loader, which is not `false`', () => {
    it('is fetched again by every activating trigger, never by a warm one', async () => {
      const calls: Calls = {};
      const instance = new i18n({ parser: valueParser, log, loaders: [counted(calls, 'stale', { cache: 0 }), counted(calls, 'live', { cache: false })] });

      await instance.loadTranslations('en', '/');
      await instance.loadTranslations('en', '/', { activate: false });
      await instance.loadNamespace('stale');
      await instance.loadNamespace('live');
      expect(calls).toEqual({ stale: 1, live: 3 });

      await instance.loadTranslations('en', '/');
      expect(calls).toEqual({ stale: 2, live: 4 });
    });

    it('parks a delivery for params nobody wants yet, as `false` never does', async () => {
      const calls: Calls = {};
      const instance = new i18n({
        parser: valueParser,
        log,
        loaders: [counted(calls, 'stale', { routes: items, cache: 0 }), counted(calls, 'live', { routes: items, cache: false })],
      });

      await instance.loadTranslations('en', '/i/1');

      const preloaded = await instance.preload('en', '/i/2');

      expect(calls).toEqual({ stale: 2, live: 2 });
      expect(instance.t('stale.title')).toBe('stale 1');

      await instance.setRoute('/i/2', { preloaded });
      expect(calls).toEqual({ stale: 2, live: 2 });
      expect(instance.t('stale.title')).toBe('stale 2');
    });

    it.each([
      ['of the loader', {}, { cache: 0 }],
      ['of the config', { cache: 0 }, {}],
    ])('finds a parked delivery stale at the trigger that wants its params, with no token (`cache: 0` %s)', async (_, config, own) => {
      const calls: Calls = {};
      const instance = new i18n({ parser: valueParser, log, ...config, loaders: [counted(calls, 'stale', { routes: items, ...own })] });

      await instance.loadTranslations('en', '/i/1');
      await instance.loadTranslations('en', '/i/2', { activate: false });
      expect(calls).toEqual({ stale: 2 });

      await instance.setRoute('/i/2');
      expect(calls).toEqual({ stale: 3 });
      expect(instance.t('stale.title')).toBe('stale 3');
    });

    it('is fetched by the first activating trigger after `hydrate()`, where `false` is held back', async () => {
      const calls: Calls = {};
      const config = () => ({ parser: valueParser, log, loaders: [counted(calls, 'stale', { cache: 0 }), counted(calls, 'live', { cache: false })] });
      const server = new i18n(config());

      await server.loadTranslations('en', '/');

      const client = new i18n(config());

      client.hydrate(server.snapshot({ records: true }));
      await client.loadTranslations('en', '/');

      expect(calls).toEqual({ stale: 2, live: 1 });
    });
  });

  describe('expiry at one trigger', () => {
    // Every item the array and map walks of `fn` step through, each step of a
    // `for...of` and each string search of a key: a walk per loader over every
    // loader shows as a count quadratic in the loaders.
    const walked = async (fn: () => Promise<unknown>) => {
      const step = () => 1;
      const iterators = [[], new Set(), new Map()].map((iterable) => Object.getPrototypeOf(iterable[Symbol.iterator]()) as object);
      const patched = [
        ...(['filter', 'some', 'every', 'forEach', 'find', 'map'] as const).map((name) => [Array.prototype, name, (list: unknown[]) => list.length] as const),
        [Map.prototype, 'forEach', (map: Map<unknown, unknown>) => map.size] as const,
        ...iterators.map((prototype) => [prototype, 'next', step] as const),
        ...(['indexOf', 'startsWith', 'slice', 'split'] as const).map((name) => [String.prototype, name, step] as const),
      ];
      const originals = patched.map(([target, name]) => (target as any)[name]);
      let items = 0;

      patched.forEach(([target, name, size], i) => {
        (target as any)[name] = function (this: any, ...args: unknown[]) {
          items += (size as (value: unknown) => number)(this);

          return originals[i].apply(this, args);
        };
      });

      try {
        await fn();
      } finally {
        patched.forEach(([target, name], i) => {
          (target as any)[name] = originals[i];
        });
      }

      return items;
    };
    // Loaders of another route: the trigger at `/` expires them and fetches
    // none, so the count is the expiry's alone.
    const namespaces = (count: number, rest: Record<string, unknown> = {}) => Array.from({ length: count }, (_, i) => ({
      namespace: `ns${i}`, locale: 'en', routes: ['/other'], loader: async () => ({ title: `ns${i}` }), ...rest,
    }));

    it('walks as many items per namespace a plain hand-off named for 400 as for 100, under `cache: 0`', async () => {
      const trigger = async (count: number) => {
        const instance = new i18n({ parser: valueParser, log, cache: 0, loaders: namespaces(count) });

        instance.hydrate({ translations: { en: Object.fromEntries(namespaces(count).map(({ namespace }) => [namespace, { title: 'hydrated' }])) } });

        return (await walked(() => instance.loadTranslations('en', '/'))) / count;
      };

      // Linear, about as many per namespace either way; quadratic, four times as many.
      expect(await trigger(400)).toBeLessThanOrEqual(2 * await trigger(100));
    });

    it('walks as many items per loader whose own `cache: 0` elapsed for 400 as for 100', async () => {
      const trigger = async (count: number) => {
        const instance = new i18n({ parser: valueParser, log, loaders: namespaces(count, { cache: 0 }) });

        await instance.loadTranslations('en', '/other');

        return (await walked(() => instance.loadTranslations('en', '/'))) / count;
      };

      expect(await trigger(400)).toBeLessThanOrEqual(2 * await trigger(100));
    });

    it.each([
      ['a numeric `cache` of each loader', { loader: { cache: 5000 } }],
      ['`cache: false` of the config', { config: { cache: false } }],
    ] as const)('walks as many items per loader for a plain hand-off of 400 namespaces as of 100, under %s', async (_, { loader = {}, config = {} }: { loader?: Record<string, unknown>; config?: Record<string, unknown> }) => {
      const hydrate = async (count: number) => {
        const instance = new i18n({ parser: valueParser, log, ...config, loaders: namespaces(count, loader) });
        const translations = { en: Object.fromEntries(namespaces(count).map(({ namespace }) => [namespace, { title: 'hydrated' }])) };

        return (await walked(async () => instance.hydrate({ translations }))) / count;
      };

      expect(await hydrate(400)).toBeLessThanOrEqual(2 * await hydrate(100));
    });

    it.each([
      ['the config\'s window', {}],
      ['a numeric `cache` of each loader', { loader: { cache: 5000 } }],
      ['`cache: false` of the config', { config: { cache: false } }],
    ] as const)('walks as many items per loader for a plain hand-off of 400 dotted namespaces sharing a first segment as of 100, under %s', async (_, { loader = {}, config = {} }: { loader?: Record<string, unknown>; config?: Record<string, unknown> }) => {
      const hydrate = async (count: number) => {
        const loaders = namespaces(count, loader).map((entry) => ({ ...entry, namespace: `app.${entry.namespace}` }));
        const instance = new i18n({ parser: valueParser, log, ...config, loaders });
        const translations = { en: Object.fromEntries(loaders.map(({ namespace }) => [`${namespace}.title`, 'hydrated'])) };

        return (await walked(async () => instance.hydrate({ translations }))) / count;
      };

      expect(await hydrate(400)).toBeLessThanOrEqual(2 * await hydrate(100));
    });
  });

  describe('`cache: false` of the config', () => {
    it('runs every loader on every trigger that selects it', async () => {
      const calls: Calls = {};
      const instance = new i18n({ parser: valueParser, log, cache: false, loaders: [counted(calls, 'common'), counted(calls, 'about', { routes: ['/about'] })] });

      await instance.loadTranslations('en', '/');
      await instance.loadTranslations('en', '/');
      await instance.loadTranslations('en', '/', { activate: false });
      await instance.loadNamespace('common');
      await instance.setRoute('/about');

      expect(calls).toEqual({ common: 5, about: 1 });
      expect(instance.t('common.title')).toBe('common 5');
    });

    it('shares a fetch in flight for the same params and route', async () => {
      const calls: Calls = {};
      const instance = new i18n({ parser: valueParser, log, cache: false, loaders: [counted(calls, 'common')] });

      await Promise.all([instance.loadTranslations('en', '/'), instance.loadTranslations('en', '/'), instance.loadNamespace('common')]);

      expect(calls.common).toBe(1);
    });

    it('leaves a loader its own `cache`', () => clocked(async () => {
      const calls: Calls = {};
      const instance = new i18n({
        parser: valueParser,
        log,
        cache: false,
        loaders: [counted(calls, 'common'), counted(calls, 'kept', { cache: 1000 }), counted(calls, 'pinned', { cache: Number.POSITIVE_INFINITY })],
      });

      await instance.loadTranslations('en', '/');
      pass(999);
      await instance.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 2, kept: 1, pinned: 1 });

      pass(1);
      await instance.loadTranslations('en', '/');
      expect(calls).toEqual({ common: 3, kept: 2, pinned: 1 });
    }));

    it('is not `cache: 0`: a hand-off holds its loaders back for the pass it arrived with', async () => {
      const calls: Calls = {};
      const config = (cache: number | false) => ({ parser: valueParser, log, cache, loaders: [counted(calls, 'common'), counted(calls, 'about', { routes: ['/about'] })] });
      const server = new i18n(config(false));

      await server.loadTranslations('en', '/');

      const envelope = server.snapshot({ records: true });

      expect(envelope.records).toHaveLength(1);

      const recorded = new i18n(config(false));
      const plain = new i18n(config(false));
      const stale = new i18n(config(0));

      recorded.hydrate(envelope);
      plain.hydrate({ translations: envelope.translations, locale: 'en', route: '/' });
      stale.hydrate(envelope);

      await recorded.loadTranslations('en', '/');
      await plain.loadTranslations('en', '/');
      expect(calls.common).toBe(1);

      await stale.loadTranslations('en', '/');
      expect(calls.common).toBe(2);

      await recorded.setRoute('/about');
      await plain.setRoute('/about');
      expect(calls).toEqual({ common: 4, about: 2 });
    });

    it('parks nothing', async () => {
      const calls: Calls = {};
      const instance = new i18n({ parser: valueParser, log, cache: false, loaders: [counted(calls, 'item', { routes: items })] });

      await instance.loadTranslations('en', '/i/1');
      await instance.loadTranslations('en', '/i/2', { activate: false });
      await instance.setRoute('/i/2');

      expect(calls.item).toBe(3);
      expect(instance.t('item.title')).toBe('item 3');
    });

    it('is put back by a reconfiguration that states a window', async () => {
      const calls: Calls = {};
      const loaders = [counted(calls, 'common')];
      const instance = new i18n({ parser: valueParser, log, cache: false, loaders });

      await instance.loadTranslations('en', '/');
      await instance.loadConfig({ parser: valueParser, log, loaders });
      await instance.loadTranslations('en', '/');
      await instance.loadTranslations('en', '/');

      expect(calls.common).toBe(2);
    });
  });
});

describe('i18n preload', () => {
  type Runs = Record<string, number>;

  const items = [/^\/i\/(?<id>\d+)$/, /^\/j\/(?<id>\d+)$/];

  const quiet = { level: 'error' as const, logger: { error: () => undefined } as any };

  const macrotask = () => new Promise((resolve) => { setTimeout(resolve); });

  const ran = (runs: Runs, name: string) => { runs[name] = (runs[name] ?? 0) + 1; };

  // One loader for every route, and two with params: one whose source caches
  // and one the core caches.
  const setup = (runs: Runs, source = { version: 1 }) => [
    { namespace: 'common', locale: ['en', 'cs'], loader: async ({ locale }: Loader.Props) => { ran(runs, 'common'); return { greeting: `Hello ${locale}` }; } },
    {
      namespace: 'live',
      locale: ['en', 'cs'],
      routes: items,
      cache: false as const,
      loader: async ({ params }: Loader.Props) => { ran(runs, 'live'); return { title: `live ${params.id} v${source.version}` }; },
    },
    { namespace: 'item', locale: ['en', 'cs'], routes: items, loader: async ({ params }: Loader.Props) => { ran(runs, 'item'); return { title: `item ${params.id}` }; } },
  ];

  // The same, with the cached loader held by the test.
  const heldItem = (runs: Runs, source = { version: 1 }) => {
    const item = held();
    const loaders = [...setup(runs, source).filter(({ namespace }) => namespace !== 'item'), { namespace: 'item', locale: 'en', routes: items, loader: item.loader }];

    return { item, loaders };
  };

  // A preload of `/i/2` in which the held loader fails soft, after a load of `/i/1`.
  const failedSoft = async (runs: Runs, source = { version: 1 }) => {
    const { item, loaders } = heldItem(runs, source);
    const instance = new i18n({ parser: valueParser, log: quiet, loaders });
    const opened = instance.loadTranslations('en', '/i/1');

    item.calls[0].resolve({ title: 'item 1' });
    await opened;

    const preloading = instance.preload('en', '/i/2');

    item.calls[1].reject(new Error('down'));

    return { instance, item, preloaded: await preloading };
  };

  // A call handed a token whose answer of the loader whose source caches came
  // from a fetch already in flight, while it fetches what failed soft in the
  // preload.
  const sharedAnswer = async () => {
    const live = held();
    const item = held();
    const instance = new i18n({
      parser: valueParser,
      log: quiet,
      loaders: [
        { namespace: 'live', locale: 'en', routes: items, cache: false as const, loader: live.loader },
        { namespace: 'item', locale: 'en', routes: items, loader: item.loader },
      ],
    });
    const opened = instance.loadTranslations('en', '/i/1');

    live.calls[0].resolve({ title: 'live 1' });
    item.calls[0].resolve({ title: 'item 1' });
    await opened;

    const first = instance.preload('en', '/i/2');
    const second = instance.preload('en', '/i/2');

    live.calls[1].resolve({ title: 'live 2 a' });
    item.calls[1].reject(new Error('down'));
    await first;

    const call = instance.setRoute('/i/2', { preloaded: await second });

    return { instance, live, item, call };
  };

  it('lets the next call show what it delivered at once, running no loader again', async () => {
    const runs: Runs = {};
    const instance = new i18n({ parser: valueParser, log, loaders: setup(runs) });

    await instance.loadTranslations('en', '/i/1');

    const preloaded = await instance.preload('en', '/i/2');

    expect(runs).toEqual({ common: 1, live: 2, item: 2 });
    expect(instance.t('live.title')).toBe('live 1 v1');
    expect(instance.t('item.title')).toBe('item 1');
    expect(instance.snapshot({ records: true }).route).toBe('/i/1');

    const call = instance.setRoute('/i/2', { preloaded });

    expect(instance.loading).toBe(false);
    expect(instance.t('live.title')).toBe('live 2 v1');
    expect(instance.t('item.title')).toBe('item 2');

    await call;
    expect(runs).toEqual({ common: 1, live: 2, item: 2 });
  });

  it('switches the locale at once with the token of its preload', async () => {
    const runs: Runs = {};
    const instance = new i18n({ parser: valueParser, log, loaders: setup(runs) });

    await instance.loadTranslations('en', '/i/1');

    const preloaded = await instance.preload('cs', '/i/2');

    expect(instance.locale).toBe('en');

    const call = instance.loadTranslations('cs', '/i/2', { preloaded });

    expect(instance.locale).toBe('cs');
    expect(instance.t('live.title')).toBe('live 2 v1');

    await call;
    expect(runs).toEqual({ common: 2, live: 2, item: 2 });
  });

  it('never counts towards `loading`, and writes neither the locale nor the route', async () => {
    const runs: Runs = {};
    const instance = new i18n({ parser: valueParser, log, loaders: setup(runs) });

    await instance.loadTranslations('en', '/i/1');

    const preloading = instance.preload('cs', '/i/2');

    expect(instance.loading).toBe(false);
    await preloading;
    expect(instance.locale).toBe('en');
    expect(instance.snapshot({ records: true }).route).toBe('/i/1');

    // The next trigger loads what was requested before the preload.
    await instance.setRoute('/i/3');
    expect(instance.locale).toBe('en');
    expect(instance.t('item.title')).toBe('item 3');
  });

  it('shows nothing a preload nobody commits fetched for what a page shows, and the call its token is handed to shows it at once', async () => {
    const source = { version: 1 };
    const loader = vi.fn(async () => ({ title: `v${source.version}` }));
    const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'live', locale: 'en', cache: false, loader }] });

    await instance.loadTranslations('en', '/');
    expect(instance.t('live.title')).toBe('v1');

    source.version = 2;

    const preloaded = await instance.preload('en', '/other');

    expect(instance.locale).toBe('en');
    expect(instance.snapshot({ records: true }).route).toBe('/');
    expect(instance.loading).toBe(false);
    expect(instance.t('live.title')).toBe('v1');

    const call = instance.loadTranslations('en', '/other', { preloaded });

    expect(instance.loading).toBe(false);
    expect(instance.t('live.title')).toBe('v2');

    await call;
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('parks what a preload fetched for what a page shows under `cache: 0`, and shows it once a call claims it, fetching nothing again', async () => {
    const source = { version: 1 };
    const loader = vi.fn(async () => ({ title: `v${source.version}` }));
    const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'common', locale: 'en', cache: 0, loader }] });

    await instance.loadTranslations('en', '/');
    source.version = 2;

    const preloaded = await instance.preload('en', '/other');

    expect(instance.t('common.title')).toBe('v1');

    // A warm load leaves the freshness of what a loader shows to a call.
    await instance.loadNamespace('common');
    expect(instance.t('common.title')).toBe('v1');

    const call = instance.setRoute('/other', { preloaded });

    expect(instance.loading).toBe(false);
    expect(instance.t('common.title')).toBe('v2');

    await call;
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('keeps what the clicked link shows over a preload of the same params through another route that lands after the click', async () => {
    const item = held();
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [{ namespace: 'item', locale: 'en', routes: [/^\/(?:item|alt)\/(?<id>\d+)$/], loader: item.loader }],
    });
    const opened = instance.loadTranslations('en', '/item/1');

    item.calls[0].resolve({ at: '/item/1' });
    await opened;

    const clicked = instance.preload('en', '/item/2');
    const sibling = instance.preload('en', '/alt/2');

    item.calls[1].resolve({ at: '/item/2' });
    await instance.setRoute('/item/2', { preloaded: await clicked });
    expect(instance.t('item.at')).toBe('/item/2');

    item.calls[2].resolve({ at: '/alt/2' });
    await sibling;
    expect(instance.t('item.at')).toBe('/item/2');
  });

  it('still fills what a namespace nothing shows yet needs', async () => {
    const runs: Runs = {};
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [...setup(runs), { namespace: 'other', locale: 'en', routes: [/^\/other$/], loader: async () => ({ title: 'other' }) }],
    });

    await instance.loadTranslations('en', '/i/1');
    await instance.preload('en', '/other');

    expect(instance.translations.en['other.title']).toBe('other');
    expect(instance.t('live.title')).toBe('live 1 v1');
  });

  it('keeps what a call shows from its token of a loader with `cache: false` over a fetch an earlier request left, which lands after it', async () => {
    const live = held();
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [{ namespace: 'live', locale: 'en', cache: false, routes: ['/a', '/b'], loader: live.loader }],
    });

    await instance.loadTranslations('en', '/');

    const preloading = instance.preload('en', '/a');
    const left = instance.setRoute('/b');

    live.calls[0].resolve({ at: '/a' });

    await instance.setRoute('/a', { preloaded: await preloading });
    expect(instance.t('live.at')).toBe('/a');

    live.calls[1].resolve({ at: '/b' });
    await left;

    expect(live.loader).toHaveBeenCalledTimes(2);
    expect(instance.snapshot({ records: true }).route).toBe('/a');
    expect(instance.t('live.at')).toBe('/a');
  });

  it('shows nothing a preload nobody commits fetched of a loader with `cache: false` for what a plain hand-off shows, until the call its token is handed to', async () => {
    const source = { version: 1 };
    const loader = vi.fn(async () => ({ title: `v${source.version}` }));
    const config = { parser: valueParser, log, loaders: [{ namespace: 'live', locale: 'en', cache: false as const, loader }] };
    const server = new i18n(config);

    await server.loadTranslations('en', '/');

    const client = new i18n(config);

    client.hydrate({ translations: server.snapshot() });
    await client.loadTranslations('en', '/');
    expect(client.t('live.title')).toBe('v1');

    source.version = 2;

    const preloaded = await client.preload('en', '/other');

    expect(loader).toHaveBeenCalledTimes(2);
    expect(client.snapshot({ records: true }).route).toBe('/');
    expect(client.t('live.title')).toBe('v1');

    const call = client.setRoute('/other', { preloaded });

    expect(client.loading).toBe(false);
    expect(client.t('live.title')).toBe('v2');

    await call;
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('shows nothing a preload nobody commits fetched for a namespace a seed shows, and a call without its token shows it, fetching nothing again', async () => {
    const loader = vi.fn(async () => ({ title: 'loaded' }));
    const instance = new i18n({
      parser: valueParser,
      log,
      translations: { en: { page: { title: 'seeded', kept: 'yes' } } },
      loaders: [{ namespace: 'page', locale: 'en', routes: ['/other'], loader }],
    });

    await instance.loadTranslations('en', '/');
    await instance.preload('en', '/other');

    expect(loader).toHaveBeenCalledTimes(1);
    expect(instance.t('page.title')).toBe('seeded');

    const call = instance.setRoute('/other');

    expect(instance.loading).toBe(false);
    expect(instance.t('page.title')).toBe('loaded');
    expect(instance.t('page.kept')).toBe('yes');

    await call;
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it('shows nothing a preload nobody commits fetched for a namespace another loader shows, and the call its token is handed to shows it at once', async () => {
    const scoped = vi.fn(async () => ({ title: 'scoped', list: ['x'] }));
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ title: 'shared', list: ['a', 'b', 'c'] }) },
        { namespace: 'common', locale: 'en', routes: ['/b'], loader: scoped },
      ],
    });

    await instance.loadTranslations('en', '/a');
    const shown = instance.translations.en;
    const token = await instance.preload('en', '/b');

    expect(instance.t('common.title')).toBe('shared');
    expect(instance.translations.en).toBe(shown);

    const call = instance.setRoute('/b', { preloaded: token });

    expect(instance.loading).toBe(false);
    expect(instance.t('common.title')).toBe('scoped');
    expect(instance.t('common.list.1')).toBe('common.list.1');

    await call;
    expect(scoped).toHaveBeenCalledTimes(1);
  });

  it('shows nothing a preload nobody commits fetched for a namespace a shown namespace holds, and the call its token is handed to shows it at once', async () => {
    const scoped = vi.fn(async () => ({ title: 'scoped' }));
    const instance = new i18n({ parser: valueParser, log, loaders: [
      { namespace: 'a', locale: 'en', loader: async () => ({ b: { title: 'shared' } }) },
      { namespace: 'a.b', locale: 'en', routes: ['/b'], loader: scoped },
    ] });

    await instance.loadTranslations('en', '/a');

    const token = await instance.preload('en', '/b');

    expect(instance.t('a.b.title')).toBe('shared');

    const call = instance.setRoute('/b', { preloaded: token });

    expect(instance.t('a.b.title')).toBe('scoped');
    await call;
    expect(scoped).toHaveBeenCalledTimes(1);
  });

  it('shows nothing a preload nobody commits fetched for a namespace the active locale shows through its fallback, and still fills one of a locale that is not shown', async () => {
    const scoped = vi.fn(async () => ({ title: 'cs' }));
    const instance = new i18n({ parser: valueParser, log, fallbackLocale: 'en', loaders: [
      { namespace: 'common', locale: 'en', loader: async () => ({ title: 'en' }) },
      { namespace: 'common', locale: 'cs', routes: ['/b'], loader: scoped },
      { namespace: 'common', locale: 'de', loader: async () => ({ title: 'de' }) },
    ] });

    await instance.loadTranslations('cs', '/a');
    expect(instance.t('common.title')).toBe('en');

    const token = await instance.preload('cs', '/b');

    expect(instance.t('common.title')).toBe('en');
    expect(instance.rawTranslations.cs).toBeUndefined();

    await instance.preload('de', '/a');
    expect(instance.rawTranslations.de).toEqual({ common: { title: 'de' } });

    const call = instance.setRoute('/b', { preloaded: token });

    expect(instance.t('common.title')).toBe('cs');
    await call;
    expect(scoped).toHaveBeenCalledTimes(1);
  });

  it('shows nothing a preload nobody commits fetched of a fallback locale for a namespace the active locale shows', async () => {
    const instance = new i18n({ parser: valueParser, log, fallbackLocale: 'en', loaders: [
      { namespace: 'common', locale: 'cs', loader: async () => ({ title: 'cs' }) },
      { namespace: 'common', locale: 'en', routes: ['/b'], loader: async () => ({ title: 'en', extra: 'en' }) },
    ] });

    await instance.loadTranslations('cs', '/a');
    await instance.preload('cs', '/b');

    expect(instance.t('common.extra')).toBe('common.extra');
    expect(instance.rawTranslations.en).toBeUndefined();
  });

  it('shows nothing a preload nobody commits fetched for a namespace a fallback locale of the active one holds above it', async () => {
    const instance = new i18n({ parser: valueParser, log, fallbackLocale: 'en', loaders: [
      { namespace: 'a', locale: 'en', loader: async () => ({ b: { title: 'en' } }) },
      { namespace: 'a.b', locale: 'cs', routes: ['/b'], loader: async () => ({ title: 'cs' }) },
    ] });

    await instance.loadTranslations('cs', '/a');
    expect(instance.t('a.b.title')).toBe('en');

    await instance.preload('cs', '/b');

    expect(instance.t('a.b.title')).toBe('en');
  });

  it('keeps aside what a preload nobody commits fetched for a namespace a locale that is not active shows itself', async () => {
    const instance = new i18n({ parser: valueParser, log, loaders: [
      { namespace: 'common', locale: 'en', loader: async () => ({ title: 'en' }) },
      { namespace: 'common', locale: 'de', loader: async () => ({ title: 'de' }) },
      { namespace: 'common', locale: 'de', routes: ['/b'], loader: async () => ({ title: 'de scoped' }) },
    ] });

    await instance.loadTranslations('en', '/a');
    await instance.loadTranslations('de', '/a', { activate: false });

    const table = instance.rawTranslations.de;

    await instance.preload('de', '/b');

    expect(instance.rawTranslations.de).toBe(table);
  });

  it('fills a namespace a seed shows from what a preload nobody commits fetched, once a warm load asks for it, fetching nothing again', async () => {
    const seeded = (warm: (instance: InstanceType<typeof i18n>) => Promise<void>) => async () => {
      const loader = vi.fn(async () => ({ title: 'loaded', body: 'body' }));
      const instance = new i18n({
        parser: valueParser,
        log,
        translations: { en: { modal: { title: 'seeded', kept: 'yes' } } },
        loaders: [{ namespace: 'modal', locale: 'en', routes: ['/other'], loader }],
      });

      await instance.loadTranslations('en', '/');
      await instance.preload('en', '/other');
      expect(instance.t('modal.body')).toBe('modal.body');

      await warm(instance);

      return { title: instance.t('modal.title'), body: instance.t('modal.body'), kept: instance.t('modal.kept'), route: instance.snapshot({ records: true }).route, calls: loader.mock.calls.length };
    };
    const filled = { title: 'loaded', body: 'body', kept: 'yes', route: '/', calls: 1 };

    expect(await seeded((instance) => instance.loadNamespace('modal'))()).toEqual(filled);
    expect(await seeded((instance) => instance.loadTranslations('en', '/other', { activate: false }))()).toEqual(filled);
  });

  it('fills a namespace from what a preload nobody commits fetched once a warm load asks for it, where a hand-off left data no record names', async () => {
    const loader = vi.fn(async () => ({ title: 'loaded', body: 'body' }));
    const config = {
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'modal', locale: 'en', routes: ['/other'], loader },
        { namespace: 'common', locale: 'en', loader: async () => ({ hi: 'hi' }) },
      ],
    };
    const server = new i18n({ ...config, translations: { en: { modal: { title: 'seeded' } } } });

    await server.loadTranslations('en', '/');

    const client = new i18n(config);

    client.hydrate(server.snapshot({ records: true }));
    await client.loadTranslations('en', '/');
    await client.preload('en', '/other');

    expect(loader).toHaveBeenCalledTimes(1);
    expect(client.t('modal.title')).toBe('seeded');
    expect(client.t('modal.body')).toBe('modal.body');

    await client.loadNamespace('modal');

    expect(loader).toHaveBeenCalledTimes(1);
    expect(client.t('modal.body')).toBe('body');
  });

  it('fills a namespace from what a preload nobody commits fetched once a warm load that still fetches a sibling settles', async () => {
    const loader = vi.fn(async () => ({ title: 'loaded', body: 'body' }));
    const sibling = held();
    const instance = new i18n({
      parser: valueParser,
      log,
      translations: { en: { modal: { title: 'seeded' } } },
      loaders: [
        { namespace: 'modal', locale: 'en', routes: ['/other'], loader },
        { namespace: 'modal', locale: 'en', routes: ['/never'], loader: sibling.loader },
      ],
    });

    await instance.loadTranslations('en', '/');
    await instance.preload('en', '/other');

    const warm = instance.loadNamespace('modal');
    const joined = instance.loadNamespace('modal');

    sibling.calls[0].resolve({ more: 'more' });
    await Promise.all([warm, joined]);

    expect(loader).toHaveBeenCalledTimes(1);
    expect(sibling.loader).toHaveBeenCalledTimes(1);
    expect(instance.t('modal.body')).toBe('body');
    expect(instance.t('modal.more')).toBe('more');
  });

  it('shows the params of its own preload when an earlier preload of other params lands after it', async () => {
    const gate = held();
    const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'item', locale: 'en', routes: items, loader: gate.loader }] });
    const opened = instance.loadTranslations('en', '/i/1');

    gate.calls[0].resolve({ title: 'item 1' });
    await opened;

    const toTwo = instance.preload('en', '/i/2');
    const toThree = instance.preload('en', '/i/3');

    gate.calls[2].resolve({ title: 'item 3' });

    const preloaded = await toThree;

    gate.calls[1].resolve({ title: 'item 2' });
    await toTwo;

    void instance.setRoute('/i/3', { preloaded });
    expect(instance.loading).toBe(false);
    expect(instance.t('item.title')).toBe('item 3');
    expect(gate.loader).toHaveBeenCalledTimes(3);
  });

  it('fetches at the call only what failed soft in its preload, and shows it all at once', async () => {
    const runs: Runs = {};
    const { instance, item, preloaded } = await failedSoft(runs);

    const call = instance.setRoute('/i/2', { preloaded });

    expect(instance.loading).toBe(true);
    expect(instance.t('live.title')).toBe('live 1 v1');
    expect(item.loader).toHaveBeenCalledTimes(3);

    item.calls[2].resolve({ title: 'item 2' });
    await call;
    expect(instance.t('live.title')).toBe('live 2 v1');
    expect(instance.t('item.title')).toBe('item 2');
    expect(runs.live).toBe(2);
  });

  it.each([
    ['an invalidate()', (instance: I18n) => { instance.invalidate(); }],
    ['a reconfiguration', (instance: I18n, runs: Runs) => instance.loadConfig({ parser: valueParser, log, loaders: setup(runs) })],
    ['a seed into its namespace', (instance: I18n) => { instance.addTranslations({ en: { live: { note: 'Seeded' } } }); }],
    ['another delivery of its loader', (instance: I18n) => instance.loadNamespace('live')],
  ])('runs the loader again at the call after %s since the preload', async (_, between) => {
    const runs: Runs = {};
    const instance = new i18n({ parser: valueParser, log, loaders: setup(runs) });

    await instance.loadTranslations('en', '/i/1');

    const preloaded = await instance.preload('en', '/i/2');

    await between(instance, runs);

    const before = runs.live;
    const call = instance.setRoute('/i/2', { preloaded });

    expect(instance.loading).toBe(true);
    await call;
    expect(runs.live).toBe(before + 1);
    expect(instance.t('live.title')).toBe('live 2 v1');
  });

  it('serves one call: a token is ignored once a call used it', async () => {
    const runs: Runs = {};
    const instance = new i18n({ parser: valueParser, log, loaders: setup(runs) });

    await instance.loadTranslations('en', '/i/1');

    const preloaded = await instance.preload('en', '/i/2');

    await instance.setRoute('/i/2', { preloaded });

    const call = instance.setRoute('/i/2', { preloaded });

    expect(instance.loading).toBe(true);
    await call;
    expect(runs.live).toBe(3);
  });

  it.each([
    ['another instance\'s token', async (_: I18n, runs: Runs) => {
      const other = new i18n({ parser: valueParser, log, loaders: setup(runs) });

      await other.loadTranslations('en', '/i/1');

      return other.preload('en', '/i/2');
    }],
    ['a token of another locale', (instance: I18n) => instance.preload('cs', '/i/2')],
    ['a token of another route', (instance: I18n) => instance.preload('en', '/i/3')],
  ])('ignores %s', async (_, preload) => {
    const runs: Runs = {};
    const instance = new i18n({ parser: valueParser, log, loaders: setup(runs) });

    await instance.loadTranslations('en', '/i/1');

    const preloaded = await preload(instance, runs);
    const before = runs.live;
    const call = instance.setRoute('/i/2', { preloaded });

    expect(instance.loading).toBe(true);
    await call;
    expect(runs.live).toBe(before + 1);
    expect(instance.t('live.title')).toBe('live 2 v1');
  });

  it('leaves a token to the activating call: a warm load neither uses nor spends it', async () => {
    const runs: Runs = {};
    const instance = new i18n({ parser: valueParser, log, loaders: setup(runs) });

    await instance.loadTranslations('en', '/i/1');

    const preloaded = await instance.preload('en', '/i/2');

    await instance.loadTranslations('en', '/i/2', { activate: false, preloaded });
    expect(runs.live).toBe(3);

    void instance.setRoute('/i/2', { preloaded });
    expect(instance.loading).toBe(false);
    expect(instance.t('live.title')).toBe('live 2 v1');
    expect(runs.live).toBe(3);
  });

  it('shares the fetch of a load in flight for its route, and refreshes it after the call showed it', async () => {
    const live = held();
    const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'live', locale: 'en', routes: items, cache: false as const, loader: live.loader }] });
    const opened = instance.loadTranslations('en', '/i/1');

    live.calls[0].resolve({ title: 'live 1' });
    await opened;

    const first = instance.preload('en', '/i/2');
    const second = instance.preload('en', '/i/2');

    expect(live.loader).toHaveBeenCalledTimes(2);
    live.calls[1].resolve({ title: 'live 2 a' });
    await first;

    const preloaded = await second;

    void instance.setRoute('/i/2', { preloaded });
    expect(instance.loading).toBe(false);
    expect(instance.t('live.title')).toBe('live 2 a');
    expect(live.loader).toHaveBeenCalledTimes(3);

    live.calls[2].resolve({ title: 'live 2 b' });
    await vi.waitFor(() => expect(instance.t('live.title')).toBe('live 2 b'));
    expect(instance.loading).toBe(false);
  });

  it('refreshes the answer of a fetch in flight it shared with a load it could not join', async () => {
    const live = held();
    const common = held();
    const instance = new i18n({
      parser: valueParser,
      log: quiet,
      loaders: [
        { namespace: 'common', locale: 'en', loader: common.loader },
        { namespace: 'live', locale: 'en', routes: items, cache: false as const, loader: live.loader },
      ],
    });
    const opened = instance.loadTranslations('en', '/i/1');

    common.calls[0].resolve({ greeting: 'Hello' });
    live.calls[0].resolve({ title: 'live 1' });
    await opened;

    // A warm load of the route, which lacks the namespace the preload has to fetch.
    const warm = instance.loadTranslations('en', '/i/2', { activate: false });

    instance.invalidate('en', 'common');

    const preloading = instance.preload('en', '/i/2');

    expect(common.loader).toHaveBeenCalledTimes(2);
    expect(live.loader).toHaveBeenCalledTimes(2);
    live.calls[1].resolve({ title: 'live 2 a' });
    common.calls[1].resolve({ greeting: 'Hello again' });
    await warm;

    const preloaded = await preloading;

    void instance.setRoute('/i/2', { preloaded });
    expect(instance.loading).toBe(false);
    expect(instance.t('live.title')).toBe('live 2 a');
    expect(instance.t('common.greeting')).toBe('Hello again');
    expect(live.loader).toHaveBeenCalledTimes(3);

    live.calls[2].resolve({ title: 'live 2 b' });
    await vi.waitFor(() => expect(instance.t('live.title')).toBe('live 2 b'));
    expect(common.loader).toHaveBeenCalledTimes(2);
  });

  it('shows a shared answer with the rest the call loads, then fetches it again', async () => {
    const { instance, live, item, call } = await sharedAnswer();

    expect(live.loader).toHaveBeenCalledTimes(2);
    item.calls[2].resolve({ title: 'item 2' });
    await call;
    expect(instance.t('live.title')).toBe('live 2 a');
    expect(instance.t('item.title')).toBe('item 2');

    await vi.waitFor(() => expect(live.loader).toHaveBeenCalledTimes(3));
    live.calls[2].resolve({ title: 'live 2 b' });
    await vi.waitFor(() => expect(instance.t('live.title')).toBe('live 2 b'));
  });

  it.each([
    ['the instance is destroyed', (instance: I18n) => { instance.destroy(); }],
    ['`loadConfig()` replaces the config', (instance: I18n) => { void instance.loadConfig({ parser: valueParser, log: quiet }); }],
  ])('fetches a shared answer again only while it shows: not once %s', async (_, replace) => {
    const { live, item, call, instance } = await sharedAnswer();

    replace(instance);
    item.calls[2].resolve({ title: 'item 2' });
    await call;
    await macrotask();
    expect(live.loader).toHaveBeenCalledTimes(2);
  });

  it('fetches a shared answer again only while it shows: not for a route left meanwhile', async () => {
    const { instance, live, item, call } = await sharedAnswer();
    const next = instance.setRoute('/i/3');

    live.calls[2].resolve({ title: 'live 3' });
    item.calls[3].resolve({ title: 'item 3' });
    await next;
    item.calls[2].resolve({ title: 'item 2' });
    await call;
    await macrotask();
    expect(live.loader).toHaveBeenCalledTimes(3);
    expect(instance.t('live.title')).toBe('live 3');
  });

  it.each([
    ['the instance is destroyed', async (instance: I18n) => { instance.destroy(); }],
    ['a route that does not select it is taken', async (instance: I18n) => { await instance.setRoute('/about'); }],
  ])('fetches a shared answer again only while it shows: not once %s while the call fetches its severed part again', async (_, leave) => {
    const { instance, live, item, call } = await sharedAnswer();

    instance.invalidate('en', 'item');
    item.calls[2].resolve({ title: 'item 2 stale' });
    await vi.waitFor(() => expect(item.loader).toHaveBeenCalledTimes(4));
    await leave(instance);
    item.calls[3].resolve({ title: 'item 2' });
    await call;
    await macrotask();
    expect(live.loader).toHaveBeenCalledTimes(2);
  });

  it('fetches a shared answer again once a seed lands on it while the call fetches its severed part again', async () => {
    const { instance, live, item, call } = await sharedAnswer();

    instance.invalidate('en', 'item');
    item.calls[2].resolve({ title: 'item 2 stale' });
    await vi.waitFor(() => expect(item.loader).toHaveBeenCalledTimes(4));
    instance.addTranslations({ en: { live: { note: 'Note' } } });
    instance.addTranslations({ en: { live: { other: 'Other' } } });
    item.calls[3].resolve({ title: 'item 2' });
    await call;
    expect(instance.t('live.title')).toBe('live 2 a');

    await vi.waitFor(() => expect(live.loader).toHaveBeenCalledTimes(3));
    live.calls[2].resolve({ title: 'live 2 b' });
    await vi.waitFor(() => expect(instance.t('live.title')).toBe('live 2 b'));
    expect(instance.t('live.note')).toBe('Note');
    expect(instance.t('live.other')).toBe('Other');
  });

  it('fetches a shared answer again only while it shows: not once an invalidation fetched it again', async () => {
    const { instance, live, item, call } = await sharedAnswer();

    instance.invalidate('en', 'live');
    item.calls[2].resolve({ title: 'item 2' });
    await vi.waitFor(() => expect(live.loader).toHaveBeenCalledTimes(3));
    live.calls[2].resolve({ title: 'live 2 resumed' });
    await call;
    await macrotask();
    expect(live.loader).toHaveBeenCalledTimes(3);
    expect(instance.t('live.title')).toBe('live 2 resumed');
  });

  it('runs a loader whose source caches again rather than join a load that already fetched it', async () => {
    const runs: Runs = {};
    const source = { version: 1 };
    const { item, loaders } = heldItem(runs, source);
    const instance = new i18n({ parser: valueParser, log, loaders });
    const opened = instance.loadTranslations('en', '/i/1');

    item.calls[0].resolve({ title: 'item 1' });
    await opened;

    const first = instance.preload('en', '/i/2');

    // The first one's loader whose source caches delivered; the other is out.
    await macrotask();
    source.version = 2;

    const second = instance.preload('en', '/i/2');

    item.calls[1].resolve({ title: 'item 2' });
    await first;

    const preloaded = await second;

    expect(runs.live).toBe(3);
    expect(item.loader).toHaveBeenCalledTimes(2);

    void instance.setRoute('/i/2', { preloaded });
    expect(instance.loading).toBe(false);
    expect(instance.t('live.title')).toBe('live 2 v2');
  });

  it('voids the answer of a loader whose source caches while a load of another route still fetches it', async () => {
    const live = held();
    const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'live', locale: 'en', cache: false as const, loader: live.loader }] });
    const opened = instance.loadTranslations('en', '/a');

    live.calls[0].resolve({ title: 'live a' });
    await opened;

    const earlier = instance.loadTranslations('en', '/b');
    const preloading = instance.preload('en', '/c');

    live.calls[2].resolve({ title: 'live c' });

    const preloaded = await preloading;
    const call = instance.setRoute('/c', { preloaded });

    expect(instance.loading).toBe(true);
    expect(live.loader).toHaveBeenCalledTimes(4);

    live.calls[1].resolve({ title: 'live b' });
    live.calls[3].resolve({ title: 'live c 2' });
    await earlier;
    await call;
    expect(instance.t('live.title')).toBe('live c 2');
  });

  it('shows its preload\'s delivery over a seed that lands while the call loads the rest', async () => {
    const runs: Runs = {};
    const { instance, item, preloaded } = await failedSoft(runs);
    const call = instance.setRoute('/i/2', { preloaded });

    instance.addTranslations({ en: { live: { title: 'Seeded', note: 'Note' } } });
    item.calls[2].resolve({ title: 'item 2' });
    await call;
    expect(instance.t('live.title')).toBe('live 2 v1');
    expect(instance.t('live.note')).toBe('Note');
    expect(instance.t('item.title')).toBe('item 2');
    expect(runs.live).toBe(2);
  });

  it('keeps a delivery of the same params another route landed while the call loads the rest', async () => {
    const runs: Runs = {};
    const source = { version: 1 };
    const { instance, item, preloaded } = await failedSoft(runs, source);
    const call = instance.setRoute('/i/2', { preloaded });

    source.version = 2;

    const warm = instance.loadTranslations('en', '/j/2', { activate: false });

    item.calls[3].resolve({ title: 'item 2' });
    await warm;
    item.calls[2].resolve({ title: 'item 2' });
    await call;
    expect(instance.t('live.title')).toBe('live 2 v2');
    expect(runs.live).toBe(3);
  });

  it('drops what its preload delivered when the call fails on control flow', async () => {
    const redirect: unknown = { status: 307, location: '/login' };
    const runs: Runs = {};
    const { instance, item, preloaded } = await failedSoft(runs);
    const call = instance.setRoute('/i/2', { preloaded });

    item.calls[2].reject(redirect);
    await expect(call).rejects.toBe(redirect);
    expect(instance.snapshot({ records: true }).route).toBe('/i/1');
    expect(instance.t('live.title')).toBe('live 1 v1');
    expect(instance.t('item.title')).toBe('item 1');
  });

  it('fetches its preload\'s part again when an invalidate() lands while the call loads the rest', async () => {
    const runs: Runs = {};
    const source = { version: 1 };
    const { instance, item, preloaded } = await failedSoft(runs, source);
    const call = instance.setRoute('/i/2', { preloaded });

    source.version = 2;
    instance.invalidate();
    item.calls[2].resolve({ title: 'item 2 stale' });
    await vi.waitFor(() => expect(item.loader).toHaveBeenCalledTimes(4));
    item.calls[3].resolve({ title: 'item 2' });
    await call;
    expect(instance.t('live.title')).toBe('live 2 v2');
    expect(instance.t('item.title')).toBe('item 2');
    expect(runs.live).toBe(3);
  });

  it('fetches its preload\'s part again when a hand-off of other params replaces what the loader showed', async () => {
    const runs: Runs = {};
    const { instance, item, preloaded } = await failedSoft(runs);
    const call = instance.setRoute('/i/2', { preloaded });
    const live = instance.snapshot({ records: true })?.records?.find(({ id }) => id.includes('"live"'));

    instance.hydrate({ translations: { en: { live: { title: 'live 3' } } }, records: [{ id: live!.id, signature: paramsSignature({ id: '3' }) }] });
    item.calls[2].resolve({ title: 'item 2' });
    await call;
    expect(instance.t('live.title')).toBe('live 2 v1');
    expect(instance.t('item.title')).toBe('item 2');
    expect(runs.live).toBe(3);
  });

  it('leaves the `cache` window to its preload, which judged it at the request', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const runs: Runs = {};
      const instance = new i18n({ parser: valueParser, log, cache: 1000, loaders: setup(runs).filter(({ namespace }) => namespace !== 'live') });

      await instance.loadTranslations('en', '/i/1');
      vi.setSystemTime(Date.now() + 600);

      const preloaded = await instance.preload('en', '/i/2');

      expect(runs).toEqual({ common: 1, item: 2 });
      vi.setSystemTime(Date.now() + 600);
      void instance.setRoute('/i/2', { preloaded });
      expect(instance.loading).toBe(false);
      expect(instance.t('item.title')).toBe('item 2');
      expect(runs).toEqual({ common: 1, item: 2 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('serves its call after a later request found the window elapsed', async () => {
    const gate = held();
    const instance = new i18n({ parser: valueParser, log, cache: 0, loaders: [{ namespace: 'item', locale: 'en', routes: items, loader: gate.loader }] });
    const opened = instance.loadTranslations('en', '/i/1');

    gate.calls[0].resolve({ title: 'item 1' });
    await opened;

    const toTwo = instance.preload('en', '/i/2');

    gate.calls[1].resolve({ title: 'item 2' });

    const preloaded = await toTwo;
    const toThree = instance.preload('en', '/i/3');

    gate.calls[2].resolve({ title: 'item 3' });
    await toThree;
    void instance.setRoute('/i/2', { preloaded });
    expect(instance.loading).toBe(false);
    expect(instance.t('item.title')).toBe('item 2');
    expect(gate.loader).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['nothing else to fetch', false],
    ['the rest to fetch', true],
  ])('records what its preload showed once a later request found the window elapsed, with %s', async (_, down) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const runs: Runs = {};
      const status = { down: false };
      const loaders = [
        { namespace: 'common', locale: 'en', loader: async () => { ran(runs, 'common'); if (status.down) throw new Error('down'); return { greeting: 'Hello' }; } },
        ...setup(runs).filter(({ namespace }) => namespace === 'item'),
      ];
      const instance = new i18n({ parser: valueParser, log: quiet, cache: 1000, loaders });

      await instance.loadTranslations('en', '/x');
      vi.setSystemTime(Date.now() + 600);

      const preloaded = await instance.preload('en', '/i/2');

      expect(instance.t('item.title')).toBe('item 2');
      vi.setSystemTime(Date.now() + 600);
      status.down = down;
      await instance.preload('en', '/i/3');
      status.down = false;
      await instance.setRoute('/i/2', { preloaded });
      expect(instance.snapshot({ records: true }).records?.some(({ id }) => id.includes('"item"'))).toBe(true);

      await instance.setRoute('/i/2');
      expect(runs).toEqual({ common: down ? 3 : 2, item: 2 });
      expect(instance.t('item.title')).toBe('item 2');
    } finally {
      vi.useRealTimers();
    }
  });

  it('records what its preload parked and a call since showed, once a later request found the window elapsed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const runs: Runs = {};
      const status = { down: false };
      const loaders = [
        { namespace: 'common', locale: 'en', loader: async () => { ran(runs, 'common'); if (status.down) throw new Error('down'); return { greeting: 'Hello' }; } },
        ...setup(runs).filter(({ namespace }) => namespace === 'item'),
      ];
      const instance = new i18n({ parser: valueParser, log: quiet, cache: 1000, loaders });

      await instance.loadTranslations('en', '/i/1');

      const preloaded = await instance.preload('en', '/i/2');

      await instance.setRoute('/i/2');
      vi.setSystemTime(Date.now() + 1200);
      status.down = true;
      await instance.preload('en', '/i/3');
      status.down = false;
      await instance.setRoute('/i/2', { preloaded });
      expect(instance.snapshot({ records: true }).records?.some(({ id }) => id.includes('"item"'))).toBe(true);

      await instance.setRoute('/i/2');
      expect(runs).toEqual({ common: 3, item: 3 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts a window for what its preload showed when it records it again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let runs = 0;
      const loaders = [{
        namespace: 'item', locale: 'en', routes: items,
        loader: async ({ params }: Loader.Props) => { runs += 1; if (params.id === '3') throw new Error('down'); return { title: `item ${params.id}` }; },
      }];
      const instance = new i18n({ parser: valueParser, log: quiet, cache: 1000, loaders });

      await instance.loadTranslations('en', '/x');

      const preloaded = await instance.preload('en', '/i/2');

      vi.setSystemTime(Date.now() + 1000);
      await instance.preload('en', '/i/3');
      await instance.setRoute('/i/2', { preloaded });
      await instance.setRoute('/i/2');
      expect(runs).toBe(2);

      vi.setSystemTime(Date.now() + 1000);
      await instance.setRoute('/i/2');
      expect(runs).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a seed that lands while the call loads the rest over what its preload showed before an expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const runs: Runs = {};
      const common = held();
      const loaders = [
        { namespace: 'common', locale: 'en', loader: common.loader },
        ...setup(runs).filter(({ namespace }) => namespace === 'item'),
      ];
      const instance = new i18n({ parser: valueParser, log: quiet, cache: 1000, loaders });
      const opened = instance.loadTranslations('en', '/x');

      common.calls[0].resolve({ greeting: 'Hello' });
      await opened;
      vi.setSystemTime(Date.now() + 600);

      const preloaded = await instance.preload('en', '/i/2');

      vi.setSystemTime(Date.now() + 600);

      const later = instance.preload('en', '/i/3');

      common.calls[1].reject(new Error('down'));
      await later;

      const call = instance.setRoute('/i/2', { preloaded });

      instance.addTranslations({ en: { item: { title: 'Seeded' } } });
      common.calls[2].resolve({ greeting: 'Hello' });
      await call;
      expect(instance.t('item.title')).toBe('Seeded');
      expect(runs).toEqual({ item: 2 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('judges the `cache` window, and the call shows what it fetched without judging it again', async () => {
    const runs: Runs = {};
    const instance = new i18n({ parser: valueParser, log, cache: 0, loaders: setup(runs).filter(({ namespace }) => namespace !== 'live') });

    await instance.loadTranslations('en', '/i/1');

    const preloaded = await instance.preload('en', '/i/2');

    expect(runs).toEqual({ common: 2, item: 2 });

    void instance.setRoute('/i/2', { preloaded });
    expect(instance.loading).toBe(false);
    expect(instance.t('item.title')).toBe('item 2');
    expect(runs).toEqual({ common: 2, item: 2 });
  });

  it('runs a loader whose source caches that a hand-off holds back', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: setup({}) });

    await server.loadTranslations('en', '/i/1');

    const runs: Runs = {};
    const client = new i18n({ parser: valueParser, log, loaders: setup(runs) });

    client.hydrate(server.snapshot({ records: true }));
    await client.loadTranslations('en', '/i/1');
    expect(runs).toEqual({});

    await client.preload('en', '/i/1');
    expect(runs).toEqual({ live: 1 });
  });

  it('rejects with the control flow its loader threw, and one nobody awaits raises nothing', async () => {
    const redirect: unknown = { status: 307, location: '/login' };
    const instance = new i18n({
      parser: valueParser,
      log: quiet,
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
        { namespace: 'secret', locale: 'en', routes: ['/secret'], loader: async () => { throw redirect; } },
      ],
    });

    await instance.loadTranslations('en', '/');

    void instance.preload('en', '/secret');
    await expect(instance.preload('en', '/secret')).rejects.toBe(redirect);
    expect(instance.locale).toBe('en');
    expect(instance.snapshot({ records: true }).route).toBe('/');
  });

  it('settles with an activating call whose load it shares, rejecting with its control flow', async () => {
    const redirect: unknown = { status: 307, location: '/login' };
    const secret = held();
    const instance = new i18n({
      parser: valueParser,
      log: quiet,
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
        { namespace: 'common', locale: 'cs', loader: async () => ({ greeting: 'Ahoj' }) },
        { namespace: 'secret', locale: 'en', routes: ['/secret'], loader: secret.loader },
      ],
    });

    await instance.loadTranslations('en', '/');

    const call = instance.setRoute('/secret');
    const preloading = instance.preload('en', '/secret');

    secret.calls[0].reject(redirect);
    await expect(call).rejects.toBe(redirect);
    await expect(preloading).rejects.toBe(redirect);
    expect(secret.loader).toHaveBeenCalledTimes(1);
    expect(instance.snapshot({ records: true }).route).toBe('/');

    // Once a later request supersedes the call, the load it shares discards the
    // control flow, and the preload resolves with the call.
    const superseded = instance.setRoute('/secret');
    const shared = instance.preload('en', '/secret');
    const switched = instance.setLocale('cs');

    secret.calls[1].reject(redirect);
    await expect(superseded).resolves.toBeUndefined();
    await expect(shared).resolves.toBeDefined();
    await switched;
    expect(secret.loader).toHaveBeenCalledTimes(2);
    expect(instance.locale).toBe('cs');
  });

  it('resolves to `undefined` once the instance is destroyed, or when no locale resolves', async () => {
    const live = held();
    const instance = new i18n({ parser: valueParser, log: quiet, loaders: [{ namespace: 'live', locale: 'en', routes: items, cache: false as const, loader: live.loader }] });
    const opened = instance.loadTranslations('en', '/i/1');

    live.calls[0].resolve({ title: 'live 1' });
    await opened;
    expect(await instance.preload('fr', '/i/2')).toBeUndefined();

    const preloading = instance.preload('en', '/i/2');

    instance.destroy();
    live.calls[1].resolve({ title: 'live 2' });
    expect(await preloading).toBeUndefined();
    expect(await instance.preload('en', '/i/3')).toBeUndefined();
    expect(instance.t('live.title')).toBe('live 1');
  });

  it.each([
    ['no options', undefined],
    ['no token', { preloaded: undefined }],
  ])('loads with %s as an activating call does without a preload', async (_, options) => {
    const runs: Runs = {};
    const instance = new i18n({ parser: valueParser, log, loaders: setup(runs) });

    await instance.loadTranslations('en', '/i/1');
    await instance.loadTranslations('en', '/i/2', { activate: false });

    const call = instance.setRoute('/i/2', options);

    // The cached loader's params were parked; the one whose source caches runs again.
    expect(instance.loading).toBe(true);
    expect(instance.t('live.title')).toBe('live 1 v1');
    await call;
    expect(runs).toEqual({ common: 1, live: 3, item: 2 });
    expect(instance.t('item.title')).toBe('item 2');

    await instance.loadTranslations('cs', '/i/2', options);
    expect(instance.locale).toBe('cs');
    expect(runs).toEqual({ common: 2, live: 4, item: 3 });
  });
});

describe('i18n seeded translations', () => {
  const extra = (loader: () => Promise<Record<string, string>>, routes?: string[]) => ({ namespace: 'extra', locale: 'en', ...(routes && { routes }), loader });

  it('lets the loader of a namespace seeded through `config.translations` run, and merges the two', async () => {
    const loader = vi.fn(async () => ({ b: 'loaded-b' }));
    const instance = new i18n({ parser: valueParser, log, translations: { en: { extra: { a: 'static-a' } } }, loaders: [extra(loader)] });

    await instance.loadTranslations('en', '/');

    expect(loader).toHaveBeenCalledTimes(1);
    expect(instance.translations.en).toEqual({ 'extra.a': 'static-a', 'extra.b': 'loaded-b' });
  });

  it('keeps nothing of a seed a custom `preprocess` fails on', async () => {
    let fail = true;
    const loader = vi.fn(async ({ params }: Loader.Props) => ({ title: `Article ${params.id}` }));
    const instance = new i18n({
      parser: valueParser,
      log,
      preprocess: (input) => { if (fail) throw new Error('preprocess boom'); return input; },
      loaders: [{ namespace: 'article', locale: 'en', routes: [/^\/a\/(?<id>\d+)/], loader }],
    });

    expect(() => instance.addTranslations({ en: { article: { seeded: 'x' } } })).toThrow('preprocess boom');
    expect(instance.rawTranslations).toEqual({});

    fail = false;
    await instance.loadTranslations('en', '/a/1');
    await instance.loadTranslations('en', '/a/2');

    // Rebuilt from the seeds and the loader's delivery.
    expect(instance.rawTranslations.en).toEqual({ article: { title: 'Article 2' } });
  });

  it('lets the loader of a namespace seeded through `addTranslations()` run, and merges the two', async () => {
    const loader = vi.fn(async () => ({ b: 'loaded-b' }));
    const instance = new i18n({ parser: valueParser, log, loaders: [extra(loader)] });

    instance.addTranslations({ en: { extra: { a: 'static-a' } } });
    await instance.loadTranslations('en', '/');

    expect(loader).toHaveBeenCalledTimes(1);
    expect(instance.translations.en).toEqual({ 'extra.a': 'static-a', 'extra.b': 'loaded-b' });
  });

  it('runs a route-scoped loader of a seeded namespace once its route is reached', async () => {
    const loader = vi.fn(async () => ({ b: 'loaded-b' }));
    const instance = new i18n({ parser: valueParser, log, translations: { en: { extra: { a: 'static-a' } } }, loaders: [extra(loader, ['/other'])] });

    await instance.loadTranslations('en', '/');

    expect(loader).not.toHaveBeenCalled();

    await instance.setRoute('/other');

    expect(loader).toHaveBeenCalledTimes(1);
    expect(instance.translations.en).toEqual({ 'extra.a': 'static-a', 'extra.b': 'loaded-b' });
  });

  it('lets `loadNamespace()` fetch a seeded namespace off its loader\'s routes', async () => {
    const loader = vi.fn(async () => ({ b: 'loaded-b' }));
    const instance = new i18n({ parser: valueParser, log, translations: { en: { extra: { a: 'static-a' } } }, loaders: [extra(loader, ['/other'])] });

    await instance.loadTranslations('en', '/');
    await instance.loadNamespace('extra');

    expect(loader).toHaveBeenCalledTimes(1);
    expect(instance.translations.en).toEqual({ 'extra.a': 'static-a', 'extra.b': 'loaded-b' });
  });

  it('keeps a dotted leaf from claiming its namespace', async () => {
    const loader = vi.fn(async () => ({ b: 'loaded-b' }));
    const instance = new i18n({ parser: valueParser, log, translations: { en: { 'extra.a': 'static-a' } }, loaders: [extra(loader)] });

    await instance.loadTranslations('en', '/');

    expect(loader).toHaveBeenCalledTimes(1);
    expect(instance.translations.en).toEqual({ 'extra.a': 'static-a', 'extra.b': 'loaded-b' });
  });

  it('starts no `cache` window, which its loader\'s first delivery starts', async () => {
    vi.useFakeTimers();
    try {
      const loader = vi.fn(async () => ({ b: 'loaded-b' }));
      const instance = new i18n({ parser: valueParser, log, cache: 1000, translations: { en: { extra: { a: 'static-a' } } }, loaders: [extra(loader)] });

      vi.advanceTimersByTime(600);
      await instance.loadTranslations('en', '/');
      expect(loader).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(999);
      await instance.loadTranslations('en', '/');
      expect(loader).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(1);
      await instance.loadTranslations('en', '/');
      expect(loader).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts no `cache` window when a hand-off carries it', async () => {
    vi.useFakeTimers();
    try {
      const loader = vi.fn(async () => ({ b: 'loaded-b' }));
      const instance = new i18n({ parser: valueParser, log, cache: 1000, loaders: [extra(loader)] });

      instance.hydrate({ translations: { en: { labels: { en: 'English' } } }, records: [], locale: 'en', route: '/' });

      vi.advanceTimersByTime(600);
      await instance.loadTranslations('en', '/');

      vi.advanceTimersByTime(999);
      await instance.loadTranslations('en', '/');
      expect(loader).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still suppresses the loader when the same data arrives as a plain hand-off', async () => {
    const loader = vi.fn(async () => ({ b: 'loaded-b' }));
    const instance = new i18n({ parser: valueParser, log, loaders: [extra(loader)] });

    instance.hydrate({ translations: { en: { extra: { a: 'static-a' } } } });
    await instance.loadTranslations('en', '/');

    expect(loader).not.toHaveBeenCalled();
    expect(instance.translations.en).toEqual({ 'extra.a': 'static-a' });
  });

  describe('arriving after a delivery', () => {
    const first = (data: Record<string, unknown>, routes?: Loader.Route[]) => ({ id: 'first', namespace: 'extra', locale: 'en', ...(routes && { routes }), loader: vi.fn(async ({ params }: Loader.Props) => (params.id ? { ...data, a: `loaded-a${params.id}` } : data)) });
    const params = { id: 'params', namespace: 'extra', locale: 'en', routes: [/^\/p\/(?<id>\d+)/], loader: async ({ params }: Loader.Props) => ({ [`p${params.id}`]: 'x' }) };
    const second = () => ({ id: 'second', namespace: 'extra', locale: 'en', routes: ['/b'], cache: false as const, loader: vi.fn(async () => ({ b: 'loaded-b' })) });

    it('stays over it when a sibling loader delivers again', async () => {
      const instance = new i18n({ parser: valueParser, log, loaders: [first({ a: 'loaded-a' }, ['/a']), second()] });

      await instance.loadTranslations('en', '/a');
      instance.addTranslations({ en: { extra: { a: 'seeded-a' } } });
      await instance.setRoute('/b');
      await instance.loadTranslations('en', '/b');

      expect(instance.rawTranslations.en).toEqual({ extra: { a: 'seeded-a', b: 'loaded-b' } });
      expect(instance.t('extra.a')).toBe('seeded-a');
    });

    it('stays over it when a sibling loader delivers for new params', async () => {
      const instance = new i18n({ parser: valueParser, log, loaders: [first({ a: 'loaded-a' }), params] });

      await instance.loadTranslations('en', '/p/1');
      instance.addTranslations({ en: { extra: { a: 'seeded-a' } } });
      await instance.setRoute('/p/2');

      expect(instance.rawTranslations.en).toEqual({ extra: { a: 'seeded-a', p2: 'x' } });
    });

    it('stays over it when a plain hand-off carries it', async () => {
      const instance = new i18n({ parser: valueParser, log, loaders: [first({ a: 'loaded-a' }), params] });

      await instance.loadTranslations('en', '/p/1');
      instance.hydrate({ translations: { en: { extra: { a: 'handed-a' } } } });
      await instance.setRoute('/p/2');

      expect(instance.rawTranslations.en).toEqual({ extra: { a: 'handed-a', p2: 'x' } });
    });

    it('stays over it once a reconfiguration drops its loader', async () => {
      const loaders = [first({ a: 'loaded-a' }, ['/a']), second()];
      const instance = new i18n({ parser: valueParser, log, loaders });

      await instance.loadTranslations('en', '/a');
      instance.addTranslations({ en: { extra: { a: 'seeded-a' } } });
      await instance.loadConfig({ parser: valueParser, log, loaders: [loaders[1]] });
      await instance.loadTranslations('en', '/b');
      await instance.loadTranslations('en', '/b');

      expect(instance.t('extra.a')).toBe('seeded-a');
    });

    it('lies under what its loader delivers again, and keeps no key that delivery dropped', async () => {
      const instance = new i18n({ parser: valueParser, log, loaders: [first({ only: 'x' }, [/^\/a\/(?<id>\d+)/]), second()] });

      await instance.loadTranslations('en', '/a/1');
      instance.addTranslations({ en: { extra: { a: 'seeded-a', c: 'seeded-c' } } });
      await instance.setRoute('/a/2');

      expect(instance.rawTranslations.en).toEqual({ extra: { a: 'loaded-a2', only: 'x', c: 'seeded-c' } });
    });

    it('keeps a branch its leaf replaced from coming back through a later seed', async () => {
      const instance = new i18n({ parser: valueParser, log, loaders: [first({ k: { a: 'loaded-a' } }, ['/a']), second()] });

      await instance.loadTranslations('en', '/a');
      instance.addTranslations({ en: { extra: { k: 'seeded' } } });
      instance.addTranslations({ en: { extra: { k: { b: 'seeded-b' } } } });
      await instance.setRoute('/b');
      await instance.loadTranslations('en', '/b');

      expect(instance.rawTranslations.en).toEqual({ extra: { k: { b: 'seeded-b' }, b: 'loaded-b' } });
    });

    it('leaves a dotted seed key beside the delivery, as the tables show it', async () => {
      const instance = new i18n({ parser: valueParser, log, loaders: [first({ a: 'loaded-a', n: { m: 'loaded-m' } }, ['/a']), second()] });

      await instance.loadTranslations('en', '/a');
      instance.addTranslations({ en: { 'extra.a.b': 'seeded-b', 'extra.n': 'seeded-n' } });
      await instance.setRoute('/b');
      await instance.loadTranslations('en', '/b');

      expect(instance.t('extra.a')).toBe('loaded-a');
      expect(instance.t('extra.a.b')).toBe('seeded-b');
      expect(instance.t('extra.n.m')).toBe('loaded-m');
    });

    it.each([undefined, 'preserveArrays', null])('stays over it when spelled with dots, where `preprocess: %s` merges both spellings', async (preprocess) => {
      const instance = new i18n({ parser: valueParser, log, preprocess: preprocess as any, loaders: [first({ a: 'loaded-a', n: { m: 'loaded-m' } }, ['/a']), second()] });

      await instance.loadTranslations('en', '/a');
      instance.addTranslations({ en: { 'extra.a': 'seeded-a' } });
      instance.addTranslations({ en: { extra: { 'n.m': 'seeded-m' } } });
      await instance.setRoute('/b');
      await instance.loadTranslations('en', '/b');

      expect(instance.t('extra.a')).toBe('seeded-a');
      expect(instance.t('extra.n.m')).toBe('seeded-m');
      // The loader's spelling it shadows goes from the raw table too.
      expect(instance.rawTranslations.en).toEqual({ 'extra.a': 'seeded-a', extra: { 'n.m': 'seeded-m', n: {}, b: 'loaded-b' } });
    });

    it('leaves the items of a delivered list a dotted seed does not name', async () => {
      const instance = new i18n({ parser: valueParser, log, loaders: [first({ a: ['x', 'y'] }, ['/a']), second()] });

      await instance.loadTranslations('en', '/a');
      instance.addTranslations({ en: { 'extra.a': 'seeded-a', 'extra.b.0': 'seeded-b' } });
      await instance.setRoute('/b');
      await instance.loadTranslations('en', '/b');

      expect(instance.translations.en).toEqual({ 'extra.a': 'seeded-a', 'extra.a.0': 'x', 'extra.a.1': 'y', 'extra.b.0': 'seeded-b', 'extra.b': 'loaded-b' });
    });

    it('leaves the other spelling of a key alone where `preprocess` keeps them apart', async () => {
      const instance = new i18n({ parser: valueParser, log, preprocess: 'none', loaders: [first({ a: 'loaded-a' }, ['/a']), second()] });

      await instance.loadTranslations('en', '/a');
      instance.addTranslations({ en: { 'extra.a': 'seeded-a' } });
      await instance.setRoute('/b');
      await instance.loadTranslations('en', '/b');

      expect(instance.rawTranslations.en).toEqual({ 'extra.a': 'seeded-a', extra: { a: 'loaded-a', b: 'loaded-b' } });
    });

    it('lies under what its loader fetches again after an invalidation', async () => {
      const instance = new i18n({ parser: valueParser, log, loaders: [first({ a: 'loaded-a' }, ['/a']), second()] });

      await instance.loadTranslations('en', '/a');
      instance.addTranslations({ en: { extra: { a: 'seeded-a' } } });
      instance.invalidate('en');
      await instance.loadTranslations('en', '/a');

      expect(instance.t('extra.a')).toBe('loaded-a');
    });
  });

  it('lies under a delivery that arrives after it, whatever a sibling delivers later', async () => {
    const loaders = [
      { namespace: 'extra', locale: 'en', loader: async () => ({ a: 'loaded-a' }) },
      { namespace: 'extra', locale: 'en', routes: ['/b'], cache: false as const, loader: async () => ({ b: 'loaded-b' }) },
    ];
    const instance = new i18n({ parser: valueParser, log, translations: { en: { extra: { a: 'seeded-a', c: 'seeded-c' } } }, loaders });

    await instance.loadTranslations('en', '/b');
    await instance.loadTranslations('en', '/b');

    expect(instance.rawTranslations.en).toEqual({ extra: { a: 'loaded-a', b: 'loaded-b', c: 'seeded-c' } });
  });
});

describe('i18n snapshot', () => {
  const hasOwnProtoKey = (value: any): boolean => !!value && typeof value === 'object'
    && (Object.hasOwn(value, '__proto__') || Object.values(value).some(hasOwnProtoKey));

  const countingLoaders = (calls: Record<string, number>) => [
    { namespace: 'common', locale: 'en', loader: async () => { calls.common = (calls.common ?? 0) + 1; return { greeting: 'Hello' }; } },
    { namespace: 'home', locale: 'en', routes: ['/'], loader: async () => { calls.home = (calls.home ?? 0) + 1; return { title: 'Home' }; } },
    { namespace: 'about', locale: 'en', routes: ['/about'], loader: async () => { calls.about = (calls.about ?? 0) + 1; return { title: 'About' }; } },
    { namespace: 'common', locale: 'cs', loader: async () => { calls.cs = (calls.cs ?? 0) + 1; return { greeting: 'Ahoj' }; } },
  ];

  it('hands back plain data, which a structured clone takes', async () => {
    const instance = new i18n({
      parser,
      preprocess: 'preserveArrays',
      loaders: [{ namespace: 'common', locale: 'en', loader: async () => ({ list: ['a', 'b'], nested: { key: 'value' } }) }],
    });

    await instance.loadTranslations('en', '/');

    expect(() => structuredClone(instance.snapshot())).not.toThrow();
    expect(() => structuredClone(instance.snapshot({ records: true }))).not.toThrow();
    expect(() => structuredClone(instance.translations)).not.toThrow();
    expect(() => structuredClone(instance.rawTranslations)).not.toThrow();
  });

  it('returns nothing before anything loaded', () => {
    const instance = new i18n({ parser: valueParser, log, loaders: countingLoaders({}) });

    expect(instance.snapshot()).toEqual({});
  });

  it('serializes what the active locale holds, whichever route loaded it', async () => {
    const instance = new i18n({ parser: valueParser, log, loaders: countingLoaders({}) });

    await instance.loadTranslations('en', '/about');
    await instance.setRoute('/');

    expect(instance.snapshot()).toEqual({
      en: {
        common: { greeting: 'Hello' },
        home: { title: 'Home' },
        about: { title: 'About' },
      },
    });
  });

  it('keeps data supplied without a loader in a namespace a loader claims', async () => {
    const instance = new i18n({ parser: valueParser, log, loaders: countingLoaders({}) });

    await instance.loadTranslations('en', '/about');
    await instance.setRoute('/');
    instance.addTranslations({ en: { about: { note: 'static' } } });

    expect(instance.snapshot().en.about).toEqual({ title: 'About', note: 'static' });
  });

  it('leaves out a namespace fed by several loaders, for the client to load', async () => {
    const shared = (calls: Record<string, number>) => [
      { namespace: 'common', locale: 'en', loader: async () => { calls.common = (calls.common ?? 0) + 1; return { greeting: 'Hello' }; } },
      { namespace: 'nav', locale: 'en', routes: ['/'], loader: async () => { calls.home = (calls.home ?? 0) + 1; return { home: 'Home' }; } },
      { namespace: 'nav', locale: 'en', routes: ['/about'], loader: async () => { calls.about = (calls.about ?? 0) + 1; return { about: 'About' }; } },
    ];
    const server = new i18n({ parser: valueParser, log, loaders: shared({}) });

    await server.loadTranslations('en', '/');

    expect(server.snapshot()).toEqual({ en: { common: { greeting: 'Hello' } } });

    const calls: Record<string, number> = {};
    const client = new i18n({ parser: valueParser, log, loaders: shared(calls) });

    client.hydrate({ translations: server.snapshot() });
    await client.loadTranslations('en', '/');
    await client.setRoute('/about');

    expect(calls).toEqual({ home: 1, about: 1 });
    expect(client.t('nav.home')).toBe('Home');
    expect(client.t('nav.about')).toBe('About');
  });

  it('leaves out a namespace a loader delivered for route params', async () => {
    const article = {
      namespace: 'article',
      locale: 'en',
      routes: [/^\/article\/(?<articleId>\d+)/],
      loader: async ({ params }: Loader.Props) => ({ title: `Article ${params.articleId}`, [`only${params.articleId}`]: 'x' }),
    };
    const server = new i18n({ parser: valueParser, log, loaders: [article] });

    await server.loadTranslations('en', '/article/6');

    expect(server.snapshot()).toEqual({});

    const client = new i18n({ parser: valueParser, log, loaders: [article] });

    client.hydrate({ translations: server.snapshot() });
    await client.loadTranslations('en', '/article/6');
    await client.setRoute('/article/7');

    expect(client.translations.en).toEqual({ 'article.title': 'Article 7', 'article.only7': 'x' });
  });

  it('keeps keys no loader claims', async () => {
    const instance = new i18n({ parser: valueParser, log, loaders: countingLoaders({}) });

    await instance.loadTranslations('en', '/');
    instance.addTranslations({ en: { extra: { note: 'kept' } } });

    expect(instance.snapshot().en).toHaveProperty('extra');
  });

  it('includes the fallback locale', async () => {
    const instance = new i18n({ parser: valueParser, log, fallbackLocale: 'cs', loaders: countingLoaders({}) });

    await instance.loadTranslations('en', '/');

    expect(Object.keys(instance.snapshot()).sort()).toEqual(['cs', 'en']);
  });

  it('is pre-preprocess, so the receiving instance applies its own', async () => {
    const instance = new i18n({ parser: valueParser, log, preprocess: 'none', loaders: countingLoaders({}) });

    await instance.loadTranslations('en', '/');

    // Nested, not dot-notated — `rawTranslations` shape, not `translations`.
    expect(instance.snapshot().en.common).toEqual({ greeting: 'Hello' });
  });

  it('hydrates a fresh instance through a plain `hydrate()` without refetching', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: countingLoaders({}) });

    await server.loadTranslations('en', '/');

    const calls: Record<string, number> = {};
    const client = new i18n({ parser: valueParser, log, loaders: countingLoaders(calls) });

    client.hydrate({ translations: server.snapshot() });

    await client.loadTranslations('en', '/');

    expect(calls).toEqual({});
    expect(client.t('common.greeting')).toBe('Hello');
    expect(client.t('home.title')).toBe('Home');
  });

  it('leaves out a namespace a loader delivered on a route that captured no params', async () => {
    const article = {
      namespace: 'article',
      locale: 'en',
      routes: [/^\/articles$/, /^\/articles\/(?<id>\d+)$/],
      loader: async ({ params }: Loader.Props) => (params.id ? { title: `T${params.id}` } : { list: 'All' }),
    };
    const server = new i18n({ parser: valueParser, log, loaders: [article] });

    await server.loadTranslations('en', '/articles');

    expect(server.snapshot()).toEqual({});

    const client = new i18n({ parser: valueParser, log, loaders: [article] });

    client.hydrate({ translations: server.snapshot() });
    await client.loadTranslations('en', '/articles/5');

    expect(client.translations.en).toEqual({ 'article.title': 'T5' });
  });

  it('keeps the loaders of every route it carries from running on the client', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: countingLoaders({}) });

    await server.loadTranslations('en', '/about');
    await server.setRoute('/');

    const calls: Record<string, number> = {};
    const client = new i18n({ parser: valueParser, log, loaders: countingLoaders(calls) });

    client.hydrate({ translations: server.snapshot() });

    await client.loadTranslations('en', '/');
    await client.setRoute('/about');

    expect(calls).toEqual({});
    expect(client.t('about.title')).toBe('About');
  });

  it('leaves out a namespace no loader delivered and no hand-off named, so a seed in it keeps no loader from running on the client', async () => {
    const config = (loader: () => Promise<Record<string, string>>) => ({
      parser: valueParser,
      log,
      translations: { en: { extra: { a: 'static-a' } } },
      loaders: [{ namespace: 'extra', locale: 'en', routes: ['/other'], loader }],
    });
    const server = new i18n(config(async () => ({ b: 'loaded-b' })));

    await server.loadTranslations('en', '/');

    expect(server.snapshot()).toEqual({});

    const loader = vi.fn(async () => ({ b: 'loaded-b' }));
    const client = new i18n(config(loader));

    client.hydrate({ translations: server.snapshot(), locale: 'en', route: '/' });
    await client.setRoute('/other');

    expect(loader).toHaveBeenCalledTimes(1);
    expect(client.translations.en).toEqual({ 'extra.a': 'static-a', 'extra.b': 'loaded-b' });
  });

  it('hands on a namespace a plain hand-off named on the server', async () => {
    const loader = vi.fn(async () => ({ greeting: 'Fetched' }));
    const server = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'common', locale: 'en', loader }] });

    server.hydrate({ translations: { en: { common: { greeting: 'Cached' } } }, locale: 'en', route: '/' });
    await server.loadTranslations('en', '/');

    expect(loader).not.toHaveBeenCalled();
    expect(server.snapshot()).toEqual({ en: { common: { greeting: 'Cached' } } });
  });

  it('leaves out a literal `__proto__` key, which the serializers of load data refuse', async () => {
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        // JSON.parse creates real own '__proto__' keys (object literals would not).
        { namespace: 'home', locale: 'en', loader: async () => JSON.parse('{"__proto__": {"x": "y"}, "list": [{"__proto__": "z", "ok": "1"}], "title": "Home"}') },
      ],
    });

    await instance.loadTranslations('en', '/');
    instance.addTranslations({ en: JSON.parse('{"__proto__": {"a": "b"}}') });

    const { translations } = instance.snapshot({ records: true });

    expect(hasOwnProtoKey(translations)).toBe(false);
    expect(translations).toEqual({ en: { home: { list: [{ ok: '1' }], title: 'Home' } } });
  });

  it('leaves out a `__proto__` key holding a string, null, a number, an array or an object, down to 6 levels and among 64 entries, under either prototype, from the data and the seeds, as a walk of every level does', async () => {
    // Each shape places `inner` once among siblings — strings, empty objects
    // and arrays, objects and arrays without the key — before and after it.
    const shapes = [
      (inner: string) => `{"k": ${inner}}`,
      (inner: string) => `{"a": "s", "b": {}, "c": [], "d": {"e": "f"}, "g": ["h", {}], "k": ${inner}, "m": {"n": ["o"]}, "p": [], "q": "r"}`,
      (inner: string) => `[${inner}]`,
      (inner: string) => `[${inner}, "a", {}, [], {"b": "c"}, ["d"]]`,
      (inner: string) => `["a", {"b": "c"}, [], ${inner}, {}, ["d", {"e": "f"}], "g"]`,
      (inner: string) => `["a", {}, [], {"b": ["c"]}, [{"d": "e"}], ${inner}]`,
    ];
    // An array of 64 items and an object of 64 keys, `inner` the first, the
    // eighth, the 41st or the last of them.
    const siblings = ['"s"', '{}', '[]', '{"b": "c"}', '["d"]', '{"e": ["f", {}]}'];
    const entries = (at: number, inner: string) => Array.from({ length: 64 }, (_, i) => (i === at ? inner : siblings[i % siblings.length]));
    const wide = [0, 7, 40, 63].flatMap((at) => [
      (inner: string) => `[${entries(at, inner).join(', ')}]`,
      (inner: string) => `{${entries(at, inner).map((entry, i) => `"k${i}": ${entry}`).join(', ')}}`,
    ]);
    // The key holds a string, empty or not, null, a number, an array or an
    // object.
    const values = ['"x"', '""', 'null', '0', '["a"]', '{"c": "d"}'];
    const carriers = ['{"KEY": "x"}', ...values.map((value) => `{"KEY": ${value}, "ok": "1"}`), '{"a": {}, "b": [], "KEY": {"c": "d"}, "z": "1"}'];
    const nest = (path: number[], carrier: string) => path.reduceRight((inner, shape) => shapes[shape](inner), carrier);
    const paths = (length: number): number[][] => (length ? paths(length - 1).flatMap((path) => shapes.map((_, shape) => [...path, shape])) : [[]]);
    const shallow = [
      ...[0, 1].flatMap((length) => paths(length).flatMap((path) => carriers.map((carrier) => nest(path, carrier)))),
      ...paths(2).map((path) => nest(path, carriers[1])),
      ...wide.map((shape) => shape(carriers[1])),
    ];
    // Chains of 3 to 6 levels put the carrier up to 6 levels down, in plain
    // and in null-prototype objects alike: a scan that stops short of 6
    // levels, or reads one of the prototypes only down to fewer, misses a key.
    const chains = (length: number) => [[0], [4], [1, 5]].map((cycle) => nest(Array.from({ length }, (_, i) => cycle[i % cycle.length]), carriers[1]));
    // JSON.parse creates real own '__proto__' keys; a null-prototype object
    // holds one the same way.
    const nullPrototypes = (_key: string, value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? Object.assign(Object.create(null), value) : value);
    // Every shape once with the key and once without it.
    const cases = [
      ...shallow.flatMap((template) => [{ template, nullPrototype: false }, { template, nullPrototype: true }]),
      ...paths(3).map((path) => ({ template: nest(path, carriers[1]), nullPrototype: false })),
      ...[4, 5, 6].flatMap(chains).map((template) => ({ template, nullPrototype: false })),
      ...[3, 4, 5, 6].flatMap(chains).map((template) => ({ template, nullPrototype: true })),
    ].flatMap(({ template, nullPrototype }) => ['__proto__', 'clean'].map((key) => ({ json: template.replace('KEY', key), nullPrototype })));
    const withoutProtoKey = (value: any): any => {
      if (Array.isArray(value)) return value.map(withoutProtoKey);
      if (!value || typeof value !== 'object') return value;

      return Object.fromEntries(Object.keys(value).filter((key) => key !== '__proto__').map((key) => [key, withoutProtoKey(value[key])]));
    };
    // Own keys alike at every level, whatever the prototype.
    const equal = (actual: any, expected: any): boolean => (actual && expected && typeof actual === 'object' && typeof expected === 'object'
      ? Array.isArray(actual) === Array.isArray(expected) && Object.keys(actual).length === Object.keys(expected).length
        && Object.keys(expected).every((key) => Object.hasOwn(actual, key) && equal(actual[key], expected[key]))
      : Object.is(actual, expected));
    const serializable = (value: unknown) => {
      try {
        devalue.stringify(value);

        return true;
      } catch {
        return false;
      }
    };
    const mismatches: string[] = [];

    for (const { json, nullPrototype } of cases) {
      const parse = () => (nullPrototype ? JSON.parse(json, nullPrototypes) : JSON.parse(json));
      // `seeded` is left out of the data, as its loader captures params and
      // never delivered, and travels as `seeds`; the rest of the envelope
      // is checked for the key alone.
      const instance = new i18n({
        parser,
        log,
        loaders: [
          { namespace: 'nav', locale: 'en', loader: async () => ({ home: 'Home' }) },
          { namespace: 'seeded', locale: 'en', routes: [/^\/a\/(?<id>\d+)$/], loader: async () => ({}) },
        ],
      });

      await instance.loadTranslations('en', '/');
      instance.addTranslations({ en: { ns: parse(), seeded: parse() } });

      const expected = withoutProtoKey(JSON.parse(json));
      const translations = { en: { nav: { home: 'Home' }, ns: expected } };
      const envelope = instance.snapshot({ records: true });
      const outputs = [
        { name: 'plain', output: instance.snapshot(), whole: translations },
        { name: 'envelope', output: envelope, whole: { ...envelope, translations, seeds: { en: { seeded: expected } } } },
      ];

      for (const { name, output, whole } of outputs) {
        if (!equal(output, whole) || hasOwnProtoKey(output) || !serializable(output)) mismatches.push(`${name}${nullPrototype ? ', null prototypes' : ''}: ${json}`);
      }
    }

    expect(cases).toHaveLength(874);
    expect(mismatches).toEqual([]);
  });

  it('leaves a namespace that lost a literal `__proto__` key out of the plain snapshot, so the client loads it whole', async () => {
    let calls = 0;
    const loaders = [
      { namespace: 'common', locale: 'en', loader: async () => { calls += 1; return JSON.parse('{"a": "x", "n": {"__proto__": {"b": "y"}}}'); } },
      { namespace: 'nav', locale: 'en', loader: async () => ({ home: 'Home' }) },
    ];
    const server = new i18n({ parser: valueParser, log, loaders });

    await server.loadTranslations('en', '/');

    const snapshot = server.snapshot();

    expect(snapshot).toEqual({ en: { nav: { home: 'Home' } } });

    const client = new i18n({ parser: valueParser, log, loaders });

    client.hydrate({ translations: devalue.parse(devalue.stringify(snapshot)), locale: 'en', route: '/' });
    calls = 0;
    await client.loadTranslations('en', '/');

    expect(calls).toBe(1);
    expect(client.t('common.n.__proto__.b')).toBe('y');
  });

  it('keeps what no loader serves in the plain snapshot, apart from the `__proto__` key', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'nav', locale: 'en', loader: async () => ({ home: 'Home' }) }] });

    await server.loadTranslations('en', '/');
    server.addTranslations({ en: { common: { a: 'x', n: JSON.parse('{"__proto__": {"b": "y"}}') }, 'nav.x': { c: JSON.parse('{"__proto__": "z"}') } } });

    // `nav` has a loader, so it goes whole, `nav.x` with it; `common` has none.
    expect(server.snapshot()).toEqual({ en: { common: { a: 'x', n: {} } } });
  });

  it('hands a namespace holding NaN off with its record, and warns of nothing', async () => {
    const warnSpy = vi.fn();
    const instance = new i18n({
      parser: valueParser,
      log: { level: 'warn', logger: { error: () => {}, warn: warnSpy, debug: () => {} } },
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ title: 'T', n: Number.NaN }) },
        { namespace: 'home', locale: 'en', loader: async () => ({ a: 'A' }) },
      ],
    });

    await instance.loadTranslations('en', '/');

    expect(Object.keys(instance.snapshot().en)).toEqual(['common', 'home']);
    expect(instance.snapshot({ records: true }).records).toHaveLength(2);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('keeps the record of a namespace whose flat key holds NaN beside a `__proto__` key elsewhere', async () => {
    const instance = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'common', locale: 'en', loader: async () => ({ title: 'T' }) }] });

    await instance.loadTranslations('en', '/');
    instance.addTranslations({ en: { 'common.n': Number.NaN, other: JSON.parse('{"__proto__": "x", "k": "v"}') } });

    expect(instance.snapshot({ records: true }).records).toEqual([{ id: '["en","common"]' }]);
  });

  it('leaves a `__proto__` key out of a wide level, building it once', async () => {
    const data = Object.fromEntries(Array.from({ length: 10000 }, (_, i) => [`key${i}`, `${i}`]));
    const instance = new i18n({ parser, log, loaders: [{ namespace: 'nav', locale: 'en', loader: async () => ({ home: 'Home' }) }] });

    await instance.loadTranslations('en', '/');
    instance.addTranslations({ en: { common: JSON.parse(JSON.stringify(data).replace('{', '{"__proto__": "x", ')) } });

    let snapshot: any;

    // The level is built once, from its 10,000 other keys.
    expect(levelsBuilt(() => { snapshot = instance.snapshot(); }).filter((width) => width >= 1000)).toEqual([10000]);
    expect(Object.keys(snapshot.en.common)).toHaveLength(10000);
    expect(Object.hasOwn(snapshot.en.common, '__proto__')).toBe(false);
  });

  it('walks no level of a table without a `__proto__` key, and every level of one with it', async () => {
    const instance = new i18n({ parser, log, loaders: [{ namespace: 'common', locale: 'en', loader: async () => ({ menu: { home: 'Home', about: 'About' }, list: ['a', 'b'] }) }] });

    await instance.loadTranslations('en', '/');

    // A scan that copies nothing finds no `__proto__` key, so nothing is walked to leave one out.
    expect(levelsWalked(() => instance.snapshot(), 'home')).toBe(0);
    expect(levelsWalked(() => instance.snapshot({ records: true }), 'home')).toBe(0);

    instance.addTranslations({ en: { common: JSON.parse('{"__proto__": "x"}') } });

    // One such key walks the table, its clean levels included, once.
    expect(levelsWalked(() => instance.snapshot(), 'home')).toBe(1);
    expect(levelsWalked(() => instance.snapshot({ records: true }), 'home')).toBe(1);
  });

  it('records no loader whose data lost a literal `__proto__` key, so the client loads it again', async () => {
    const calls: string[] = [];
    const loaders = [
      { namespace: '__proto__', locale: 'en', loader: async () => { calls.push('proto'); return { a: 'A' }; } },
      { namespace: 'home', locale: 'en', loader: async () => { calls.push('home'); return JSON.parse('{"__proto__": "x", "title": "Home"}'); } },
      { namespace: 'common', locale: 'en', loader: async () => { calls.push('common'); return { greeting: 'Hi' }; } },
    ];
    const server = new i18n({ parser: valueParser, log, loaders });

    await server.loadTranslations('en', '/');

    const envelope = server.snapshot({ records: true });

    expect(envelope.records).toEqual([{ id: '["en","common"]' }]);

    const client = new i18n({ parser: valueParser, log, loaders });

    client.hydrate(devalue.parse(devalue.stringify(envelope)));
    calls.length = 0;
    await client.loadTranslations('en', '/');

    expect(calls.sort()).toEqual(['home', 'proto']);
    expect(client.t('__proto__.a')).toBe('A');
  });

  it('leaves a `__proto__` locale out of the snapshot, which load data cannot carry', async () => {
    const instance = new i18n({
      parser: valueParser,
      log,
      sanitizeLocales: false,
      fallbackLocale: '__proto__',
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hi' }) },
        { namespace: 'common', locale: '__proto__', loader: async () => ({ greeting: 'Proto' }) },
      ],
    });

    await instance.loadTranslations('en', '/');

    const envelope = instance.snapshot({ records: true });

    expect(() => devalue.stringify(envelope)).not.toThrow();
    expect(envelope.translations).toEqual({ en: { common: { greeting: 'Hi' } } });
    expect(envelope.records).toEqual([{ id: '["en","common"]' }]);
    expect(() => devalue.stringify(instance.snapshot())).not.toThrow();
  });
});

describe('i18n hydrate', () => {
  it('drops what was parked for the params a hand-off delivers', async () => {
    const loaderOf = (prefix: string) => ({
      id: 'item',
      namespace: 'item',
      locale: 'en',
      routes: [/^\/item\/(?<id>\d+)$/],
      loader: async ({ params }: Loader.Props) => ({ id: `${prefix}${params.id}` }),
    });
    const client = new i18n({ parser: valueParser, loaders: [loaderOf('old')] });
    const server = new i18n({ parser: valueParser, loaders: [loaderOf('new')] });

    await client.loadTranslations('en', '/item/1');
    await client.loadTranslations('en', '/item/2', { activate: false });
    await server.loadTranslations('en', '/item/2');
    client.hydrate(server.snapshot({ records: true }));
    await client.setRoute('/item/2');

    expect(client.translations.en).toEqual({ 'item.id': 'new2' });
  });

  type Calls = Record<string, number>;

  const counted = (calls: Calls, name: string, data: any) => async () => {
    calls[name] = (calls[name] ?? 0) + 1;

    return data;
  };

  const sharedLoaders = (calls: Calls) => [
    { namespace: 'common', locale: 'en', loader: counted(calls, 'common', { greeting: 'Hello' }) },
    { namespace: 'nav', locale: 'en', routes: ['/'], loader: counted(calls, 'home', { home: 'Home' }) },
    { namespace: 'nav', locale: 'en', routes: ['/about'], loader: counted(calls, 'about', { about: 'About' }) },
    { namespace: 'common', locale: 'cs', routes: ['/about'], loader: counted(calls, 'cs', { greeting: 'Ahoj' }) },
  ];

  const article = (calls: Calls) => ({
    namespace: 'article',
    locale: 'en',
    routes: [/^\/article\/(?<articleId>\d+)/],
    loader: async ({ params }: Loader.Props) => {
      calls.article = (calls.article ?? 0) + 1;

      return { title: `Article ${params.articleId}`, [`only${params.articleId}`]: 'x' };
    },
  });

  it('hands over a namespace fed by several loaders, and only its missing part loads', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: sharedLoaders({}) });

    await server.loadTranslations('en', '/');

    const envelope = server.snapshot({ records: true });

    expect(envelope.translations).toEqual({ en: { common: { greeting: 'Hello' }, nav: { home: 'Home' } } });
    expect(envelope.records).toHaveLength(2);

    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, loaders: sharedLoaders(calls) });

    client.hydrate(envelope);
    await client.loadTranslations('en', '/');
    await client.setRoute('/about');

    expect(calls).toEqual({ about: 1 });
    expect(client.t('nav.home')).toBe('Home');
    expect(client.t('nav.about')).toBe('About');
  });

  it.each([
    ['with records', true],
    ['without records', false],
  ])('records nothing of a hand-off (%s) a custom `preprocess` fails on, so its loaders run, and starts no `cache` window', async (_, records) => {
    const withLive = (calls: Calls) => [
      ...sharedLoaders(calls),
      { id: 'live', namespace: 'live', locale: 'en', cache: false as const, loader: counted(calls, 'live', { now: 'Now' }) },
    ];
    const server = new i18n({ parser: valueParser, log, loaders: withLive({}) });

    await server.loadTranslations('en', '/');

    const envelope = records ? server.snapshot({ records: true }) : { translations: server.snapshot() };

    vi.useFakeTimers();
    try {
      let fail = true;
      const calls: Calls = {};
      const client = new i18n({
        parser: valueParser,
        log,
        cache: 1000,
        preprocess: (input) => { if (fail) throw new Error('preprocess boom'); return input; },
        loaders: withLive(calls),
      });

      expect(() => client.hydrate(envelope)).toThrow('preprocess boom');
      expect(client.rawTranslations).toEqual({});

      fail = false;
      vi.advanceTimersByTime(900);
      await client.loadTranslations('en', '/');
      vi.advanceTimersByTime(600);
      await client.loadTranslations('en', '/');

      expect(calls).toEqual({ common: 1, home: 1, live: 2 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a parameterized loader from refetching its params, and replaces its data for others', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: [article({})] });

    await server.loadTranslations('en', '/article/6');

    const envelope = server.snapshot({ records: true });

    expect(envelope.records).toEqual([{ id: resolveLoaders([article({})])[0].id, signature: '[["articleId","6"]]' }]);

    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, loaders: [article(calls)] });

    client.hydrate(envelope);
    await client.loadTranslations('en', '/article/6');

    expect(calls).toEqual({});
    expect(client.t('article.title')).toBe('Article 6');

    await client.setRoute('/article/7');

    expect(calls).toEqual({ article: 1 });
    expect(client.translations.en).toEqual({ 'article.title': 'Article 7', 'article.only7': 'x' });
  });

  it('keeps what the server seeded into a parameterized loader\'s namespace once the params change', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: [article({})] });

    await server.loadTranslations('en', '/article/6');
    server.addTranslations({ en: { article: { seeded: 'kept' } } });

    const envelope = server.snapshot({ records: true });

    expect(envelope.seeds).toEqual({ en: { article: { seeded: 'kept' } } });

    const client = new i18n({ parser: valueParser, log, loaders: [article({})] });

    client.hydrate(envelope);
    await client.loadTranslations('en', '/article/6');

    expect(client.t('article.seeded')).toBe('kept');

    await client.setRoute('/article/7');

    expect(client.translations.en).toEqual({ 'article.title': 'Article 7', 'article.only7': 'x', 'article.seeded': 'kept' });
  });

  it('keeps what the server seeded into a parameterized namespace it leaves out', async () => {
    const back = { id: 'back', locale: 'en', namespace: 'article', loader: async () => ({ back: 'Back' }) };
    const server = new i18n({ parser: valueParser, log, loaders: [article({}), back] });

    await server.loadTranslations('en', '/article/6');
    server.addTranslations({ en: { article: { seeded: 'kept' } } });

    const envelope = server.snapshot({ records: true });

    expect(envelope.translations).toEqual({});

    const client = new i18n({ parser: valueParser, log, loaders: [article({}), back] });

    client.hydrate(envelope);
    await client.loadTranslations('en', '/article/6');

    expect(client.translations.en).toEqual(server.translations.en);

    await client.setRoute('/article/7');

    expect(client.translations.en).toEqual({ 'article.title': 'Article 7', 'article.only7': 'x', 'article.back': 'Back', 'article.seeded': 'kept' });
  });

  it('leaves out a parameterized namespace that lost a `__proto__` key, so no key of its params outlives them', async () => {
    const loader = async ({ params }: Loader.Props) => (params.articleId === '6'
      ? JSON.parse('{ "title": "Article 6", "only6": "x", "bad": { "__proto__": { "y": 1 } } }')
      : { title: `Article ${params.articleId}` });

    const config = { parser: valueParser, log, loaders: [{ id: 'article', locale: 'en', namespace: 'article', routes: [/^\/article\/(?<articleId>\d+)$/], loader }] };
    const server = new i18n(config);

    await server.loadTranslations('en', '/article/6');

    expect(server.snapshot({ records: true })).toEqual({ translations: {}, records: [], locale: 'en', route: '/article/6' });

    const client = new i18n(config);

    client.hydrate(server.snapshot({ records: true }));
    await client.loadTranslations('en', '/article/6');
    await client.setRoute('/article/7');

    expect(client.translations.en).toEqual({ 'article.title': 'Article 7' });
  });

  it('carries the seeds of recorded and parameterized namespaces only', async () => {
    const server = new i18n({
      parser: valueParser,
      log,
      translations: { en: { article: { fromConfig: 'x' } } },
      loaders: [article({}), { locale: 'en', namespace: 'common', loader: async () => ({ a: 'b' }) }],
    });

    await server.loadTranslations('en', '/article/6');
    server.addTranslations({ en: { common: { seeded: 'c' }, other: { seeded: 'd' } } });

    const envelope = server.snapshot({ records: true });

    expect(envelope.seeds).toEqual({ en: { article: { fromConfig: 'x' }, common: { seeded: 'c' } } });

    server.invalidate('en');

    expect(server.snapshot({ records: true }).seeds).toEqual({ en: { article: { fromConfig: 'x' } } });

    const flat = new i18n({ parser: valueParser, log, loaders: [{ locale: 'en', namespace: 'common', loader: async () => ({ a: 'b' }) }] });

    flat.addTranslations({ en: { common: { seeded: 'c' } } });

    expect(flat.snapshot({ records: true })).not.toHaveProperty('seeds');
  });

  it('leaves out the data of a parameterized loader it holds no record of', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: [article({})] });

    await server.loadTranslations('en', '/article/6');
    server.invalidate('en');

    expect(server.snapshot({ records: true })).toEqual({ translations: {}, records: [], locale: 'en', route: '/article/6' });

    const client = new i18n({ parser: valueParser, log, loaders: [article({})] });

    client.hydrate(server.snapshot({ records: true }));
    await client.loadTranslations('en', '/article/6');
    await client.setRoute('/article/7');

    expect(client.translations.en).toEqual({ 'article.title': 'Article 7', 'article.only7': 'x' });
  });

  it('still leaves out a namespace fed by several loaders when one of them captures params', async () => {
    const loaders = [
      article({}),
      { namespace: 'article', locale: 'en', loader: async () => ({ back: 'Back' }) },
      { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
    ];
    const server = new i18n({ parser: valueParser, log, loaders });

    await server.loadTranslations('en', '/article/6');

    const envelope = server.snapshot({ records: true });

    expect(envelope.translations).toEqual({ en: { common: { greeting: 'Hello' } } });
    expect(envelope.records).toEqual([{ id: resolveLoaders(loaders)[2].id }]);
  });

  it('leaves a loader without an id out of the records, so it loads again', async () => {
    const matcher = (calls: Calls, name: string) => ({
      namespace: 'common',
      locale: 'en',
      routes: [{ test: (route: string) => route === '/' }],
      loader: counted(calls, name, { [name]: name }),
    });
    const loaders = (calls: Calls) => [matcher(calls, 'a'), matcher(calls, 'b')];
    const server = new i18n({ parser: valueParser, log, loaders: loaders({}) });

    await server.loadTranslations('en', '/');

    const envelope = server.snapshot({ records: true });

    expect(envelope.records).toEqual([]);

    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, loaders: loaders(calls) });

    client.hydrate(envelope);
    await client.loadTranslations('en', '/');

    expect(calls).toEqual({ a: 1, b: 1 });
  });

  it('runs a loader again that threw on the server, rather than suppressing it', async () => {
    const loaders = (calls: Calls, fail: boolean) => [
      { namespace: 'common', locale: 'en', loader: counted(calls, 'common', { greeting: 'Hello' }) },
      {
        namespace: 'home',
        locale: 'en',
        loader: async () => {
          calls.home = (calls.home ?? 0) + 1;

          if (fail) throw new Error('down');

          return { title: 'Home' };
        },
      },
    ];
    const server = new i18n({
      parser: valueParser,
      log: { level: 'error', logger: { error: () => {}, warn: () => {}, debug: () => {} } },
      loaders: loaders({}, true),
    });

    await server.loadTranslations('en', '/').catch(() => {});

    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, loaders: loaders(calls, false) });

    client.hydrate(server.snapshot({ records: true }));
    await client.loadTranslations('en', '/');

    expect(calls).toEqual({ home: 1 });
    expect(client.t('home.title')).toBe('Home');
  });

  it('drops a record naming no loader of the client config, which then loads again', async () => {
    // The same loader, its route spelled another way: the ids differ.
    const server = new i18n({ parser: valueParser, log, loaders: [{ namespace: 'nav', locale: 'en', routes: [/^\/$/], loader: async () => ({ home: 'Home' }) }] });

    await server.loadTranslations('en', '/');

    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, loaders: sharedLoaders(calls) });

    client.hydrate(server.snapshot({ records: true }));
    await client.loadTranslations('en', '/');
    await client.setRoute('/about');

    expect(calls).toEqual({ common: 1, home: 1, about: 1 });
    expect(client.t('nav.about')).toBe('About');
  });

  it('carries a locale named like an envelope key through the round trip', async () => {
    const loaders = [{ namespace: 'common', locale: 'translations', loader: async () => ({ greeting: 'Hello' }) }];
    const server = new i18n({ parser: valueParser, log, sanitizeLocales: false, loaders });

    await server.loadTranslations('translations', '/');

    let calls = 0;
    const client = new i18n({
      parser: valueParser,
      log,
      sanitizeLocales: false,
      loaders: [{ ...loaders[0], loader: async () => { calls += 1; return {}; } }],
    });

    client.hydrate(server.snapshot({ records: true }));
    await client.loadTranslations('translations', '/');

    expect(calls).toBe(0);
    expect(client.locale).toBe('translations');
    expect(client.t('common.greeting')).toBe('Hello');
  });

  it('applies an envelope without records as plain data, suppressing every loader of its namespaces', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: sharedLoaders({}) });

    await server.loadTranslations('en', '/');

    const { records, ...plain } = server.snapshot({ records: true });

    expect(records).toHaveLength(2);

    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, loaders: sharedLoaders(calls) });

    client.hydrate(plain);
    await client.loadTranslations('en', '/');
    await client.setRoute('/about');

    expect(calls).toEqual({});
    expect(client.t('nav.about')).toBe('nav.about');
  });

  it('restores the locale and the route without any load running', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: sharedLoaders({}) });

    await server.loadTranslations('en', '/about');

    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, loaders: sharedLoaders(calls) });

    client.hydrate(server.snapshot({ records: true }));

    expect(client.initialized).toBe(true);
    expect(client.locale).toBe('en');
    expect(client.t('nav.about')).toBe('About');

    // The route is restored too: a locale change loads for it.
    await client.setLocale('cs');

    expect(calls).toEqual({ cs: 1 });
    expect(client.locale).toBe('cs');
  });

  it('restores the locale and the route from an envelope without data, staying uninitialized', async () => {
    const envelope: Snapshot.Envelope = { translations: {}, records: [], locale: 'en', route: '/about' };

    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, loaders: sharedLoaders(calls) });

    client.hydrate(envelope);

    expect(client.initialized).toBe(false);
    expect(client.locale).toBe('en');

    await client.setLocale('cs');

    expect(calls).toEqual({ cs: 1 });
  });

  it('leaves a warm load after it with nothing to fetch and nothing to activate', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: sharedLoaders({}) });

    await server.loadTranslations('en', '/');

    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, loaders: sharedLoaders(calls) });

    client.hydrate(server.snapshot({ records: true }));

    const warm = client.loadTranslations('en', '/', { activate: false });

    expect(client.loading).toBe(false);
    await warm;

    expect(calls).toEqual({});
    expect(client.locale).toBe('en');
  });

  it('keeps a warm load for other params from replacing what the restored route shows', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: [article({})] });

    await server.loadTranslations('en', '/article/6');

    const client = new i18n({ parser: valueParser, log, loaders: [article({})] });

    client.hydrate(server.snapshot({ records: true }));
    await client.loadTranslations('en', '/article/7', { activate: false });

    expect(client.t('article.title')).toBe('Article 6');
  });

  it('does nothing after `destroy()`', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: sharedLoaders({}) });

    await server.loadTranslations('en', '/');

    const client = new i18n({ parser: valueParser, log, loaders: sharedLoaders({}) });

    client.destroy();
    client.hydrate(server.snapshot({ records: true }));

    expect(client.locale).toBeUndefined();
    expect(client.rawTranslations).toEqual({});
  });

  it('warns when it arrives after a load started', async () => {
    const server = new i18n({ parser: valueParser, log, loaders: sharedLoaders({}) });

    await server.loadTranslations('en', '/');

    const warnSpy = vi.fn();
    const calls: Calls = {};
    const client = new i18n({
      parser: valueParser,
      log: { level: 'warn', logger: { error: () => {}, warn: warnSpy, debug: () => {} } },
      initLocale: 'en',
      loaders: sharedLoaders(calls),
    });

    client.hydrate(server.snapshot({ records: true }));

    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('after a load started'));
    expect(calls).toEqual({ common: 1 });
  });

  it('leaves the instance untouched for `undefined`', async () => {
    const calls: Calls = {};
    const client = new i18n({ parser: valueParser, log, loaders: sharedLoaders(calls) });

    await client.loadTranslations('en', '/');

    const before = client.rawTranslations;

    client.hydrate(undefined);

    expect(client.rawTranslations).toBe(before);
    expect(client.locale).toBe('en');
  });

  it('produces an envelope both devalue encoders accept', async () => {
    const server = new i18n({ parser: valueParser, log, fallbackLocale: 'cs', loaders: [...sharedLoaders({}), article({})] });

    await server.loadTranslations('cs', '/about');
    await server.loadTranslations('en', '/article/6');

    const envelope = server.snapshot({ records: true });

    expect(envelope.records!.length).toBeGreaterThan(0);
    expect(devalue.parse(devalue.stringify(envelope))).toEqual(envelope);
    expect((0, eval)(`(${devalue.uneval(envelope)})`)).toEqual(envelope);
  });
});

describe('i18n destroy', () => {
  it('discards an in-flight load and clears the loading flag', async () => {
    let calls = 0;
    const resolvers: Array<(value: any) => void> = [];
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: () => new Promise<any>((resolve) => { calls += 1; resolvers.push(resolve); }) },
      ],
    });

    const pending = instance.loadTranslations('en', '/');
    expect(instance.loading).toBe(true);

    instance.destroy();
    expect(instance.loading).toBe(false);

    resolvers[0]?.({ greeting: 'late' });
    await pending;

    expect(calls).toBe(1);
    expect(instance.rawTranslations).toEqual({});
    expect(instance.locale).toBeUndefined();
  });

  it('keeps the locale it shows when destroyed while a switch loads', async () => {
    const cs = held();
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [
        { namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) },
        { namespace: 'common', locale: 'cs', loader: cs.loader },
      ],
    });

    await instance.loadTranslations('en', '/');

    const switching = instance.setLocale('cs');

    await vi.waitFor(() => expect(cs.calls).toHaveLength(1));
    instance.destroy();
    expect(instance.loading).toBe(false);

    cs.calls[0].resolve({ greeting: 'Ahoj' });
    await switching;

    expect(instance.locale).toBe('en');
    expect(instance.t('common.greeting')).toBe('Hello');
    expect(instance.rawTranslations).not.toHaveProperty('cs');
  });

  it('discards the load of a loader that destroys the instance before its first `await`', async () => {
    const error = vi.fn();
    const redirect: unknown = { status: 303, location: '/login' };
    const instance = new i18n({
      parser: valueParser,
      log: { level: 'error', logger: { error, warn: () => {}, debug: () => {} } },
      loaders: [
        { namespace: 'guarded', locale: 'en', loader: async () => { await Promise.resolve(); throw redirect; } },
        { namespace: 'common', locale: 'en', loader: async () => { instance.destroy(); return { greeting: 'late' }; } },
      ],
    });

    const pending = instance.loadTranslations('en', '/');
    expect(instance.loading).toBe(false);

    await pending;

    expect(instance.rawTranslations).toEqual({});
    expect(instance.locale).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
  });

  it('ignores every further load and mutation', async () => {
    let calls = 0;
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [{ namespace: 'common', locale: 'en', loader: async () => { calls += 1; return { greeting: 'Hello' }; } }],
    });

    await instance.loadTranslations('en', '/');
    expect(calls).toBe(1);

    instance.destroy();

    await instance.loadTranslations('en', '/about');
    await instance.setLocale('cs');
    await instance.setRoute('/about');
    instance.invalidate();
    instance.addTranslations({ en: { extra: { note: 'ignored' } } });

    expect(calls).toBe(1);
    expect(instance.locale).toBe('en');
    expect(instance.rawTranslations.en).not.toHaveProperty('extra');
  });

  it('keeps reads working, so a tearing-down component still renders', async () => {
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [{ namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) }],
    });

    await instance.loadTranslations('en', '/');
    instance.destroy();

    expect(instance.t('common.greeting')).toBe('Hello');
    expect(instance.l('en', 'common.greeting')).toBe('Hello');
    expect(instance.snapshot()).toEqual({ en: { common: { greeting: 'Hello' } } });
  });

  it('is idempotent', async () => {
    const instance = new i18n({
      parser: valueParser,
      log,
      loaders: [{ namespace: 'common', locale: 'en', loader: async () => ({ greeting: 'Hello' }) }],
    });

    await instance.loadTranslations('en', '/');

    instance.destroy();
    instance.destroy();

    expect(instance.t('common.greeting')).toBe('Hello');
  });
});

describe('logger', () => {
  it('builds the default logger without options', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);

    try {
      const output = loggerFactory();

      output.warn('shown');
      output.debug('hidden');

      expect(warn).toHaveBeenCalledWith('[i18n]: shown');
      expect(debug).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      debug.mockRestore();
    }
  });
  it('skips silently when a custom logger omits a level', () => {
    const logger = { error: vi.fn() } as any;
    const output = loggerFactory({ level: 'debug', logger });

    expect(() => output.warn('missing level')).not.toThrow();
    expect(() => output.debug('missing level')).not.toThrow();

    output.error('present level');
    expect(logger.error).toHaveBeenCalledWith('[i18n]: present level');
  });
  it('survives a logger it cannot even call', () => {
    const output = loggerFactory({ level: 'debug', logger: null as any });

    expect(() => output.error('boom')).not.toThrow();
  });
  it('falls back to `warn` level for an unknown configured level', () => {
    const logger = { error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
    const output = loggerFactory({ level: 'noise' as any, logger });

    output.warn('shown');
    output.debug('hidden');

    expect(logger.warn).toHaveBeenCalledWith('[i18n]: shown');
    expect(logger.debug).not.toHaveBeenCalled();
  });
  it('passes the raw error alongside the prefixed message', () => {
    const logger = { error: vi.fn(), warn: vi.fn(), debug: vi.fn() };
    const output = loggerFactory({ level: 'error', logger });
    const error = new Error('boom');

    output.error('context', error);
    expect(logger.error).toHaveBeenCalledWith('[i18n]: context', error);

    // No error → single-argument call, so `console` does not print `undefined`.
    output.error('no error attached');
    expect(logger.error).toHaveBeenLastCalledWith('[i18n]: no error attached');
  });
});

describe('translate', () => {
  it('returns the key when no parser is configured and the translation is missing', () => {
    const output = translate({ parser: undefined as any }, 'en', 'common.key', [], {}, undefined);

    expect(output).toBe('common.key');
  });
});

describe('type inference', () => {
  it('types a loader\'s `required` as a boolean, and the error a load rejects with for one', () => {
    expectTypeOf<Loader.LoaderModule['required']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<Loader.Resolved['required']>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<Loader.RequiredError>().toExtend<Error>();
    expectTypeOf<Loader.RequiredError['name']>().toEqualTypeOf<'RequiredLoaderError'>();
    expectTypeOf<Loader.RequiredError['locale']>().toEqualTypeOf<string>();
    expectTypeOf<Loader.RequiredError['namespace']>().toEqualTypeOf<string>();

    // @ts-expect-error -- only a boolean
    const loader: Loader.LoaderModule = { namespace: 'common', locale: 'en', loader: async () => ({}), required: 'yes' };

    expect(loader).toBeDefined();
  });

  it('types the snapshot by the form asked for', () => {
    const instance = new i18n({ parser, log });

    expectTypeOf(instance.snapshot()).toEqualTypeOf<Translations.SerializedTranslations>();
    expectTypeOf(instance.snapshot({ records: false })).toEqualTypeOf<Translations.SerializedTranslations>();
    expectTypeOf(instance.snapshot({ records: true })).toEqualTypeOf<Snapshot.Envelope>();
    expectTypeOf(instance.snapshot({ records: Math.random() > 0.5 })).toEqualTypeOf<Translations.SerializedTranslations | Snapshot.Envelope>();
    expectTypeOf(instance.hydrate).parameter(0).toEqualTypeOf<Snapshot.Envelope | undefined>();
  });

  it('infers the `t`/`l` output type from the configured parser', () => {
    const richParser = { parse: (_value: unknown, _params: unknown[], _locale: string, key: string) => ({ html: key }) };
    const rich = new i18n({ parser: richParser, log });
    const plain = new i18n({ parser, log });

    // A parser declaring a rich output surfaces it on `t`/`l`, alongside the
    // string the miss paths yield without ever reaching the parser.
    expectTypeOf(rich.t('key')).toEqualTypeOf<{ html: string } | string>();
    expectTypeOf(rich.l('en', 'key')).toEqualTypeOf<{ html: string } | string>();

    // An undeclared parser output (`any`) still surfaces as `string`.
    expectTypeOf(plain.t('key')).toEqualTypeOf<string>();
    expectTypeOf(plain.l('en', 'key')).toEqualTypeOf<string>();

    // Load methods resolve with no value.
    expectTypeOf(plain.setLocale('en')).toEqualTypeOf<Promise<void>>();

    expect(rich).toBeInstanceOf(i18n);
    expect(plain).toBeInstanceOf(i18n);
  });

  it('yields a string from the paths a rich parser never reaches', () => {
    const richParser = { parse: (_value: unknown, _params: unknown[], _locale: string, key: string) => ({ html: key }) };

    const rich = new i18n({ parser: richParser, log, initLocale: 'en', translations: { en: { key: 'x' } } });

    // Reaches the parser, so the declared output is what comes back.
    expect(rich.t('key')).toEqual({ html: 'key' });

    // No namespace: nothing to parse.
    expect(rich.t('')).toBe('');

    // No locale: nothing to parse either.
    const localeless = new i18n({ parser: richParser, log });

    expect(localeless.t('key')).toBe('');
  });

  it('narrows `t`/`l` keys and params to a supplied key schema', async () => {
    type TestSchema = {
      'common.no_placeholder': never;
      'common.void': undefined;
      'common.placeholder': { value: string };
      'common.optional': { value?: string };
      'common.maybe': { value: string } | undefined;
      'common.plural': { mode: 'few'; count: number } | { mode: 'many'; total: number };
      'common.loose': any;
    };

    // Only the TYPE of the slot is read — the generator emits a bare object.
    const schema = {} as TestSchema;
    const instance = new i18n({ ...CONFIG, schema });

    expectTypeOf(instance.t('common.placeholder', { value: 'a' })).toEqualTypeOf<string>();
    expectTypeOf(instance.l('en', 'common.placeholder', { value: 'a' })).toEqualTypeOf<string>();

    // A message without params takes no payload; an all-optional one may omit it.
    instance.t('common.no_placeholder');
    instance.t('common.void');
    instance.t('common.optional');

    // A payload the schema marks optional is omittable, not forbidden.
    instance.t('common.maybe', { value: 'a' });
    instance.t('common.maybe');

    // A discriminated payload stays a union — every branch is a valid call.
    instance.t('common.plural', { mode: 'few', count: 3 });
    instance.t('common.plural', { mode: 'many', total: 12 });
    instance.l('en', 'common.plural', { mode: 'few', count: 3 });

    // An `any` slot stays unchecked rather than collapsing to "no payload".
    instance.t('common.loose', { anything: true });
    instance.t('common.loose');

    // @ts-expect-error unknown translation key
    instance.t('common.unknown');
    // @ts-expect-error wrong payload shape
    instance.t('common.placeholder', { value: 1 });
    // @ts-expect-error missing payload
    instance.t('common.placeholder');
    // @ts-expect-error arguments past the payload the parser declares
    instance.t('common.placeholder', { value: 'a' }, 'junk');
    // @ts-expect-error wrong payload shape behind an optional union
    instance.t('common.maybe', { value: 1 });
    // @ts-expect-error payload passed to a message that takes none
    instance.t('common.no_placeholder', { value: 'a' });
    // @ts-expect-error payload passed to a message that takes none
    instance.t('common.void', { value: 'a' });
    // @ts-expect-error branches of a discriminated payload cannot be mixed
    instance.t('common.plural', { mode: 'few', total: 12 });
    // @ts-expect-error missing payload behind a discriminated union
    instance.t('common.plural');
    instance.l('cs', 'common.placeholder', { value: 'a' });
    // @ts-expect-error unknown translation key, in an explicit locale too
    instance.l('cs', 'common.unknown');
    // @ts-expect-error missing payload, in an explicit locale too
    instance.l('cs', 'common.placeholder');

    // A key that is a union has to satisfy every key it might be.
    const eitherKey = 'common.placeholder' as 'common.no_placeholder' | 'common.placeholder';

    instance.t(eitherKey, { value: 'a' });
    // @ts-expect-error missing payload behind a union of keys
    instance.t(eitherKey);

    // Keys that each take a payload take the intersection of their payloads.
    const bothKeys = 'common.placeholder' as 'common.placeholder' | 'common.plural';

    instance.t(bothKeys, { value: 'a', mode: 'few', count: 3 });
    // @ts-expect-error a payload that satisfies only one of the keys
    instance.t(bothKeys, { value: 'a' });

    // The slot is inert at runtime — the instance loads and translates as usual.
    await instance.loadTranslations('EN', '/');
    expect(instance.t('common.no_placeholder')).toBe('common.no_placeholder');
  });

  it('reads the key schema off an annotated config, and ignores an open one', () => {
    type TestSchema = { 'common.placeholder': { value: string } };

    // `Config.T` declares `schema` optional, so the annotated form has to match
    // just as the inferred one does.
    const config: Config.T<Parser.Params, string, TestSchema> = { ...CONFIG, schema: {} as TestSchema };
    const annotated = new i18n(config);

    annotated.t('common.placeholder', { value: 'a' });
    // @ts-expect-error unknown translation key
    annotated.t('common.unknown');

    // A schema without a closed key set types nothing — keys stay plain strings
    // rather than every call failing. The shape comes from an annotation, not
    // an `as`: the slot accepts a bare object, so lint strips the assertion.
    const openKeys: Record<string, { value: string }> = {};
    const open = new i18n({ ...CONFIG, schema: openKeys });
    const noKeys = new i18n({ ...CONFIG, schema: {} });

    open.t('any.key', 'anything', 1);
    noKeys.t('any.key', 'anything', 1);

    expect(annotated).toBeInstanceOf(i18n);
  });

  it('reads the key schema off a config as before when nothing is registered', () => {
    type TestSchema = { 'common.placeholder': { value: string } };
    type Other = { 'other.key': never };

    // This program registers nothing (tests/types/registry/ covers a program
    // that does), so every slot types as it did before the registry.
    expectTypeOf<Schema.Registered>().toEqualTypeOf<never>();

    expectTypeOf<Schema.FromConfig<{ parser: Parser.T }>>().toEqualTypeOf<never>();
    expectTypeOf<Schema.FromConfig<{ schema: any }>>().toEqualTypeOf<never>();
    expectTypeOf<Schema.FromConfig<Config.T>>().toEqualTypeOf<never>();
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    expectTypeOf<Schema.FromConfig<{ schema: {} }>>().toEqualTypeOf<never>();
    expectTypeOf<Schema.FromConfig<{ schema: Record<string, any> }>>().toEqualTypeOf<never>();

    expectTypeOf<Schema.FromConfig<{ schema: TestSchema }>>().toEqualTypeOf<TestSchema>();
    expectTypeOf<Schema.FromConfig<{ schema: TestSchema | undefined }>>().toEqualTypeOf<TestSchema>();
    expectTypeOf<Schema.FromConfig<{ schema: TestSchema | null }>>().toEqualTypeOf<never>();
    expectTypeOf<Schema.FromConfig<Config.T<Parser.Params, string, TestSchema>>>().toEqualTypeOf<TestSchema>();
    expectTypeOf<Schema.FromConfig<{ schema: TestSchema } | { schema: Other }>>().toEqualTypeOf<TestSchema | Other>();

    const untyped = new i18n({ parser, log });

    expectTypeOf<Schema.FromInstance<typeof untyped>>().toEqualTypeOf<never>();
    expect(untyped).toBeInstanceOf(i18n);
  });

  it('reads the key schema back off a constructed instance', () => {
    type TestSchema = { 'common.placeholder': { value: string } };

    const typed = new i18n({ ...CONFIG, schema: {} as TestSchema });
    const untyped = new i18n({ ...CONFIG });

    expectTypeOf<Schema.FromInstance<typeof typed>>().toEqualTypeOf<TestSchema>();
    expectTypeOf<Schema.FromInstance<typeof untyped>>().toEqualTypeOf<never>();

    expect([typed, untyped]).toHaveLength(2);
  });

  it('reads the key schema off a surface whose `t` an extension retyped', () => {
    type TestSchema = { 'common.placeholder': { value: string } };

    // A structural read of `t` cannot pick the schema out of an intersected
    // signature; the instance stays a member of the intersection, so reading
    // the class type parameter survives what a `t`-enriching extension returns.
    interface WithTree extends Extension.Operator {
      readonly output: this['input'] extends infer I
        ? I & { t: { tree: true } }
        : never;
    }

    const withTree: Extension.Generic<WithTree> = (input: I18n) => Object.assign(input, { t: { tree: true as const } });

    const piped = new i18n({ ...CONFIG, schema: {} as TestSchema, extensions: [withTree] });

    expectTypeOf<Schema.FromInstance<typeof piped>>().toEqualTypeOf<TestSchema>();
    expectTypeOf(piped.t.tree).toEqualTypeOf<true>();

    expect(piped.t.tree).toBe(true);
  });

  it('leaves `t`/`l` untyped when no key schema is supplied', () => {
    const instance = new i18n({ parser, log });

    expectTypeOf(instance.t('any.key')).toEqualTypeOf<string>();
    instance.t('any.key', 'anything', 1);
    instance.l('en', 'any.key', 'anything', 1);

    expect(instance).toBeInstanceOf(i18n);
  });

  it('falls back to a `string` output for an untyped parser', () => {
    // A parser the consumer has no types for: inference has no return type to
    // read, so the output has to degrade to `string` like an undeclared one.
    const untypedParser: any = parser;
    const instance = new i18n({ parser: untypedParser, log });

    expectTypeOf(instance.t('key')).toEqualTypeOf<string>();
    expectTypeOf(instance.l('en', 'key')).toEqualTypeOf<string>();

    expect(instance).toBeInstanceOf(i18n);
  });

  it('describes a document detector without pulling one into the core', () => {
    // A detector is built from options, as an extractor is, and reads a
    // translation value of any shape.
    const factory: Extension.DocumentsFactory<{ keys?: string[] }> = (options) =>
      (value, { key }) => (Array.isArray(value) && options?.keys?.includes(key) !== false ? ['0.children.0.text'] : null);
    const documents: Extension.Documents = factory({ keys: ['intro.welcome'] });

    expectTypeOf(documents).parameters.toEqualTypeOf<[unknown, Extension.DocumentsContext]>();
    expectTypeOf(documents).returns.toEqualTypeOf<readonly string[] | null>();
    expectTypeOf<Extension.DocumentsContext>().toEqualTypeOf<{ key: string; locale: string }>();

    expect(documents([], { key: 'intro.welcome', locale: 'en' })).toEqual(['0.children.0.text']);
    expect(documents([], { key: 'intro.title', locale: 'en' })).toBeNull();
    expect(documents('text', { key: 'intro.welcome', locale: 'en' })).toBeNull();
  });

  it('describes extracted params without pulling an extractor into the core', () => {
    // `name` is the only thing a message always yields; everything else is a
    // refinement a parser may or may not be able to prove.
    const minimal: Parser.ParamSpec = { name: 'value' };
    const detailed: Parser.ParamSpec = {
      name: 'count',
      kind: ['number', 'string'],
      values: ['one', 'other'],
      optional: true,
      when: [{ param: 'gender', branch: 'female' }],
    };

    // An extractor is built from the same options the runtime parser takes, and
    // reads a translation value – not a parser instance.
    const factory: Parser.ExtractParamsFactory<{ modifiers?: string[] }> = () =>
      (message, context) => (typeof message === 'string' && context?.key ? [minimal] : []);
    const extract: Parser.ExtractParams = factory({ modifiers: [] });

    // @ts-expect-error a spec without a name says nothing a generator can use
    const nameless: Parser.ParamSpec = { kind: 'string' };

    expectTypeOf(extract).parameters.toEqualTypeOf<[Parser.Value, (Parser.ExtractContext | undefined)?]>();
    expectTypeOf(extract).returns.toEqualTypeOf<readonly Parser.ParamSpec[]>();

    expect(extract('a message', { key: 'a.key', locale: 'en' })).toEqual([minimal]);
    expect(extract(42)).toEqual([]);
    expect([detailed, nameless]).toHaveLength(2);
  });

  it('describes extracted selectors without pulling an extractor into the core', () => {
    const plural: Parser.Selector = { param: 'count', kind: 'plural', branches: ['=0', 'one', 'other'], fallback: 'other' };
    // A nameless catch-all is listed as `*`, and a selector without one states no `fallback`.
    const nameless: Parser.Selector = { param: 'count', kind: 'plural', branches: ['one', '*'], fallback: '*' };
    const nested: Parser.Selector = {
      param: 'gender',
      kind: 'select',
      branches: ['female'],
      when: [{ param: 'count', branch: 'one' }],
    };

    // The kinds a parser can report ride on the extractor itself, so a consumer
    // knows what it may check before it reads a single message.
    const factory: Parser.ExtractSelectorsFactory<{ modifiers?: string[] }> = () =>
      Object.assign((message: Parser.Value) => (typeof message === 'string' ? [plural, nested] : []), { kinds: ['plural', 'select'] as const });
    const extract: Parser.ExtractSelectors = factory({ modifiers: [] });

    // A function declaration carries `kinds` as an expando property.
    function declared(message: Parser.Value): Parser.Selector[] {
      return typeof message === 'string' ? [nameless] : [];
    }
    declared.kinds = ['plural'] as const;
    const fromDeclaration: Parser.ExtractSelectors = declared;

    // @ts-expect-error an extractor without `kinds` leaves a consumer guessing what it can report
    const kindless: Parser.ExtractSelectors = () => [];
    // @ts-expect-error a kind outside the contract is no selector a consumer can check
    const unknownKind: Parser.Selector = { param: 'n', kind: 'range', branches: [] };
    // @ts-expect-error `fallback` names the catch-all's key, not whether there is one
    const flagged: Parser.Selector = { param: 'n', kind: 'plural', branches: ['other'], fallback: true };

    expectTypeOf(extract).parameters.toEqualTypeOf<[Parser.Value, (Parser.ExtractContext | undefined)?]>();
    expectTypeOf(extract).returns.toEqualTypeOf<readonly Parser.Selector[]>();
    expectTypeOf(extract.kinds).toEqualTypeOf<readonly ('plural' | 'ordinal' | 'select')[]>();
    expectTypeOf<Parser.Selector['fallback']>().toEqualTypeOf<string | undefined>();

    expect(extract('a message', { key: 'a.key', locale: 'en' })).toEqual([plural, nested]);
    expect(extract(42)).toEqual([]);
    expect(extract.kinds).toEqual(['plural', 'select']);
    expect(fromDeclaration('a message')).toEqual([nameless]);
    expect(fromDeclaration.kinds).toEqual(['plural']);
    expect([kindless, unknownKind, flagged]).toHaveLength(3);
  });

  it('reads the locales a config names off every slot that carries one', () => {
    const config = {
      parser,
      log,
      initLocale: 'en',
      fallbackLocale: 'de',
      translations: { cs: { greeting: 'Ahoj' } },
      loaders: [{ locale: 'sk', namespace: 'common', routes: ['/about'], loader: async () => ({}) }],
    } as const;

    // Every config slot that names a locale feeds the same union — the one the
    // instance takes and reports. A loader's `routes` is frozen by the same
    // `as const` and must not reject the literal config.
    expectTypeOf<Config.LocalesFromConfig<typeof config>>().toEqualTypeOf<'en' | 'de' | 'cs' | 'sk'>();

    // The union stays open: a custom `sanitizeLocales` may map an arbitrary
    // input onto a known locale, so an unlisted one is still accepted.
    expectTypeOf<Config.LocaleInput<'en' | 'de'>>().toEqualTypeOf<'en' | 'de' | (string & {})>();
    expectTypeOf<Config.LocaleInput>().toEqualTypeOf<string>();

    expect(new i18n(config)).toBeInstanceOf(i18n);
  });

  it('leaves locale inputs open when the config names no literal locale', () => {
    // An annotated config erases the literals, and so does a widened one.
    const annotated: Config.T = { parser, log, initLocale: 'en' };
    const widened = { parser, log, initLocale: 'en' };

    expectTypeOf<Config.LocalesFromConfig<typeof annotated>>().toEqualTypeOf<string>();
    expectTypeOf<Config.LocalesFromConfig<typeof widened>>().toEqualTypeOf<string>();

    const instance = new i18n(annotated);

    void instance.setLocale('anything');
    void instance.l('anything', 'key');

    expect(instance).toBeInstanceOf(i18n);
    expect(new i18n(widened)).toBeInstanceOf(i18n);
  });

  it('degrades the locale union to plain strings when one source is dynamic', () => {
    const dynamicLocales: string[] = ['cs', 'sk'];

    const config = {
      parser,
      log,
      initLocale: 'en',
      loaders: dynamicLocales.map((locale) => ({ locale, namespace: 'common', loader: async () => ({}) })),
    } as const;

    // A half-known union would complete `'en'` while silently hiding every
    // locale the dynamic source names.
    expectTypeOf<Config.LocalesFromConfig<typeof config>>().toEqualTypeOf<string>();

    expect(new i18n(config)).toBeInstanceOf(i18n);
  });

  it('reads no locale off `defaultLocale`, a string or a map', () => {
    const config = { parser, log, defaultLocale: 'en', translations: { de: {} } } as const;
    const mapped = { parser, log, defaultLocale: { sk: 'cs', pt: ['pt-PT', 'pt-BR'], '*': 'en' }, translations: { de: {} } } as const;
    const alone = { parser, log, defaultLocale: 'en' } as const;
    const chained = { parser, log, fallbackLocale: { sk: ['cs', 'en'], '*': 'en' }, translations: { de: {} } } as const;

    expectTypeOf<Config.LocalesFromConfig<typeof chained>>().toEqualTypeOf<'de'>();
    expect(new i18n(chained).fallbackLocales('sk')).toEqual(['cs', 'en']);

    expectTypeOf<Config.LocalesFromConfig<typeof config>>().toEqualTypeOf<'de'>();
    expectTypeOf<Config.LocalesFromConfig<typeof mapped>>().toEqualTypeOf<'de'>();
    expectTypeOf<Config.LocalesFromConfig<typeof alone>>().toEqualTypeOf<string>();

    expect(new i18n(config)).toBeInstanceOf(i18n);
    expect(new i18n(mapped)).toBeInstanceOf(i18n);
    expect(new i18n(alone)).toBeInstanceOf(i18n);
  });

  it('narrows locale inputs and reads while keeping the instance assignable', () => {
    const instance = new i18n({ parser, log, initLocale: 'en', fallbackLocale: 'de' });

    type Narrowed = 'en' | 'de' | (string & {});

    expectTypeOf<Parameters<typeof instance.setLocale>[0]>().toEqualTypeOf<Narrowed | undefined>();
    expectTypeOf<Parameters<typeof instance.loadTranslations>[0]>().toEqualTypeOf<Narrowed>();
    expectTypeOf<Parameters<typeof instance.invalidate>[0]>().toEqualTypeOf<Narrowed | undefined>();
    expectTypeOf<Parameters<typeof instance.l>[0]>().toEqualTypeOf<Narrowed>();

    // Reads carry the same union: the locale the instance reports is the one
    // it was asked for, sanitized.
    expectTypeOf(instance.locale).toEqualTypeOf<Narrowed | undefined>();
    expectTypeOf(instance.locales).toEqualTypeOf<Narrowed[]>();

    // A locale outside the union still passes — narrowing drives completion,
    // it does not close the input.
    void instance.setLocale('sv');
    void instance.loadTranslations('sv');
    instance.invalidate('sv');
    void instance.l('sv', 'key');
    instance.locale = 'sv';

    // The union stays open in both directions, so narrowing never makes the
    // instance type invariant.
    const untyped: I18n = instance;
    const renarrowed: I18n<any, string, never, 'en' | 'de'> = untyped;

    expect(renarrowed).toBeInstanceOf(i18n);
  });

  it('accepts either namespace spelling, but never both and never neither', () => {
    const loader = async () => ({});

    const current: Loader.LoaderModule = { namespace: 'common', locale: 'en', loader };
    const legacy: Loader.LoaderModule = { key: 'common', locale: 'en', loader };

    // @ts-expect-error a loader names its namespace under one spelling, not both
    const both: Loader.LoaderModule = { namespace: 'common', key: 'common', locale: 'en', loader };

    // @ts-expect-error a loader has to name its namespace
    const neither: Loader.LoaderModule = { locale: 'en', loader };

    expect([current, legacy, both, neither]).toHaveLength(4);
  });

  it('narrows the locale union across a config mixing both namespace spellings', () => {
    const loader = async () => ({});

    const config = {
      parser,
      log,
      initLocale: 'en',
      loaders: [
        { namespace: 'common', locale: 'en', loader },
        { key: 'home', locale: 'cs', loader },
      ],
    } as const satisfies Config.T;

    expectTypeOf<Config.LocalesFromConfig<typeof config>>().toEqualTypeOf<'en' | 'cs'>();

    const instance = new i18n(config);

    expectTypeOf<Parameters<typeof instance.loadTranslations>[0]>().toEqualTypeOf<'en' | 'cs' | (string & {})>();

    expect(instance).toBeInstanceOf(i18n);
  });

  it('narrows the locale union across loaders naming several locales', () => {
    const loader = async () => ({});

    const config = {
      parser,
      log,
      loaders: [
        { namespace: ['common', 'nav'], locale: ['en', 'de'], loader },
        { namespace: 'home', locale: 'cs', loader },
      ],
    } as const satisfies Config.T;

    expectTypeOf<Config.LocalesFromConfig<typeof config>>().toEqualTypeOf<'en' | 'de' | 'cs'>();

    expectTypeOf<Config.LocalesFromConfig<{ loaders: [{ namespace: 'common'; locale: string[]; loader: typeof loader }] }>>().toEqualTypeOf<string>();

    // @ts-expect-error the deprecated `key` names one namespace only
    const legacyList: Loader.LoaderModule = { key: ['common', 'nav'], locale: 'en', loader };

    expect([config, legacyList]).toHaveLength(2);
  });
});

describe('utils', () => {
  it('`maskOutputKeys` drops the leaves whose dot-notated key is taken', () => {
    const keys = new Set(['ns.a', 'ns.b.c', 'ns.d', 'ns.e.f']);

    expect(maskOutputKeys({ a: 'x', 'b.c': 'y', d: { g: 'z' }, e: 'w', h: ['v'] }, keys, 'ns')).toEqual({ d: { g: 'z' }, e: 'w', h: ['v'] });

    const list = ['v', 'w'];
    const items = [{ title: 'v' }];

    expect(maskOutputKeys({ d: list }, keys, 'ns').d).toBe(list);
    expect(maskOutputKeys({ i: items, a: 'x' }, keys, 'ns')).toEqual({ i: items });
    expect(maskOutputKeys({ i: items, a: 'x' }, keys, 'ns').i).toBe(items);
    expect(maskOutputKeys({ i: [{ title: 'v', body: 'b' }, 'w'] }, new Set(['ns.i.0.title']), 'ns')).toEqual({ i: [{ body: 'b' }, 'w'] });

    // eslint-disable-next-line no-sparse-arrays
    const sparse = [{ b: 'x' }, , { c: 'z', d: 'w' }];
    const named = Object.assign([{ c: 'z', d: 'w' }], { foo: 'F' });

    expect(maskOutputKeys({ a: sparse }, new Set(['ns.a.2.d']), 'ns')).toEqual({ a: { 0: { b: 'x' }, 2: { c: 'z' } } });
    expect(maskOutputKeys({ a: named }, new Set(['ns.a.0.d']), 'ns')).toEqual({ a: { 0: { c: 'z' }, foo: 'F' } });

    const odd = [Number.NaN];

    expect(maskOutputKeys({ n: odd, a: 'x' }, keys, 'ns').n).toBe(odd);
    expect(maskOutputKeys({ d: list }, keys, 'ns', true)).toEqual({});
    expect(maskOutputKeys({ d: list }, new Set(['ns.d.0']), 'ns')).toEqual({ d: { 1: 'w' } });
    expect(maskOutputKeys('x', new Set(['ns']), 'ns')).toBeUndefined();

    const masked = maskOutputKeys(JSON.parse('{"__proto__": {"a": "x", "b": "y"}}'), new Set(['ns.__proto__.a']), 'ns');

    expect(Object.getPrototypeOf(masked)).toBe(Object.prototype);
    expect(read(masked, '__proto__')).toEqual({ b: 'y' });
  });

  it('`maskTranslations` keeps what merging the source over the target leaves showing', () => {
    expect(maskTranslations({ a: 'x', b: { c: 'y', d: 'z' }, e: 'w', f: { g: 'v' } }, { a: 's', b: { c: 's' }, e: { h: 's' }, f: 's' })).toEqual({ b: { d: 'z' } });
    expect(maskTranslations({ a: ['x'] }, { a: ['s'] })).toEqual({});
    expect(maskTranslations({ a: 'x' }, 's')).toBeUndefined();
    expect(maskTranslations('x', { a: 's' })).toBeUndefined();

    const masked = maskTranslations(JSON.parse('{"__proto__": {"a": "x", "b": "y"}}'), JSON.parse('{"__proto__": {"a": "s"}}'));

    expect(Object.getPrototypeOf(masked)).toBe(Object.prototype);
    expect(read(masked, '__proto__')).toEqual({ b: 'y' });
  });

  it('`omitProtoKeys` builds each level of a deep branch holding a `__proto__` key once, and leaves the clean siblings as they are', () => {
    const level = () => Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`key${i}`, `${i}`]));
    let deep: any = JSON.parse('{"__proto__": "x", "a": "y"}');

    for (let depth = 0; depth < 1000; depth += 1) deep = { ...level(), k: deep };

    // eslint-disable-next-line no-sparse-arrays
    const clean = { nested: level(), list: ['a', , 'c'] };
    const keys = vi.spyOn(Object, 'keys');
    let result: any;
    let read = 0;
    let built: number[];

    try {
      built = levelsBuilt(() => {
        result = omitProtoKeys({ deep, clean });
        read = keys.mock.calls.length;
      });
    } finally {
      keys.mockRestore();
    }

    // The bottom level, the 1,000 levels above it and the root, each built
    // once from its keys.
    expect({ levels: built.length, keys: built.reduce((sum, width) => sum + width, 0) }).toEqual({ levels: 1002, keys: 1 + 1000 * 101 + 2 });
    // Each of the 1,004 objects is read at most twice: by the scan and by the walk.
    expect(read).toBeLessThanOrEqual(2 * 1004);
    expect(result.clean).toBe(clean);

    let bottom = result.deep;

    for (let depth = 0; depth < 1000; depth += 1) bottom = bottom.k;

    expect(Object.keys(bottom)).toEqual(['a']);

    // eslint-disable-next-line no-sparse-arrays
    const table = { a: { b: 'c' }, n: [1, , 3] };

    expect(omitProtoKeys(table)).toBe(table);
  });

  it('publishes the reusable helpers, and only those', () => {
    expect(publicUtils.toDotNotation).toBe(toDotNotation);
    expect(publicUtils.sanitizeLocales).toBe(sanitizeLocales);
    expect(publicUtils.matchLocale).toBe(matchLocale);
    expect(publicUtils.matchLoaders).toBe(matchLoaders);
    expect(publicUtils.resolveLoaders).toBe(resolveLoaders);
    expect(publicUtils.textDirection).toBe(textDirection);
    expect(publicUtils.loggerFactory).toBe(loggerFactory);
    expect(Object.keys(publicUtils).sort()).toEqual(['loggerFactory', 'matchLoaders', 'matchLocale', 'resolveLoaders', 'sanitizeLocales', 'textDirection', 'toDotNotation']);
    expectTypeOf(publicUtils.toDotNotation).toEqualTypeOf<DotNotation.T>();
  });

  it('`sanitizeLocales` caches successes but keeps warning for unknown locales', () => {
    const { captured, restore } = captureLogs();

    try {
      // A standard locale resolves identically whether or not it is cached.
      expect(sanitizeLocales('zh-Hans')).toEqual(sanitizeLocales('zh-Hans'));

      // The outcome is remembered, but the warning is not deduplicated away —
      // deduplicating it would tie the diagnostic to whichever logger and
      // level happened to be installed on the first occurrence.
      sanitizeLocales('qqq-alpha');
      sanitizeLocales('qqq-alpha');
    } finally {
      restore();
    }

    expect(captured.warn.filter(({ message }) => message.includes('qqq-alpha'))).toHaveLength(2);
  });
  it('`sanitizeLocales` asks `Intl` once for a locale it rejects', () => {
    const { captured, restore } = captureLogs();
    const lookup = vi.spyOn(Intl.Collator, 'supportedLocalesOf');

    try {
      // One `Intl` knows nothing of, and one it throws on.
      for (let i = 0; i < 3; i += 1) expect(sanitizeLocales('qqq-gamma', 'qqq_gamma')).toEqual(['qqq-gamma', 'qqq_gamma']);

      expect(lookup.mock.calls.filter(([locale]) => locale === 'qqq-gamma')).toHaveLength(1);
      expect(lookup.mock.calls.filter(([locale]) => locale === 'qqq_gamma')).toHaveLength(1);
    } finally {
      lookup.mockRestore();
      restore();
    }

    expect(captured.warn.filter(({ message }) => message.includes('qqq-gamma'))).toHaveLength(3);
    expect(captured.warn.filter(({ message }) => message.includes('qqq_gamma'))).toHaveLength(3);
  });
  it('`sanitizeLocales` does not let a non-string input poison a string key', () => {
    const { restore } = captureLogs();

    try {
      // The array stringifies to 'de,fr'; caching it under that key would make
      // a later lookup of the literal string 'de,fr' return the array's result.
      const fromArray = sanitizeLocales(['de', 'fr'] as any);
      const fromString = sanitizeLocales('de,fr');

      expect(fromArray).toEqual(['de']);
      expect(fromString).toEqual(['de,fr']); // non-standard, lowercased as-is
    } finally {
      restore();
    }
  });
  it('`toDotNotation` keeps a literal `__proto__` key an own property', () => {
    // JSON.parse creates real own '__proto__' keys (object literals would not).
    const output: any = toDotNotation(JSON.parse('{"__proto__": {"polluted": "yes"}, "plain": "ok"}'));
    const flat: any = toDotNotation(JSON.parse('{"__proto__": "own"}'));

    expect(({} as any).polluted).toBe(undefined); // Object.prototype untouched
    expect(output['__proto__.polluted']).toBe('yes');
    expect(output.plain).toBe('ok');
    expect(Object.getPrototypeOf(output)).toBe(Object.prototype);

    expect(Object.getOwnPropertyDescriptor(flat, '__proto__')?.value).toBe('own');
    expect(Object.getPrototypeOf(flat)).toBe(Object.prototype);
    expect(({} as any).own).toBe(undefined);
  });
  it('matches a `g`-flagged route pattern on every navigation', () => {
    // `test` advances `lastIndex` on a global/sticky pattern, so a route object
    // shared across navigations would match only every other time.
    const pattern = /\/shop/g;

    expect(testRoute('/shop')(pattern)).toBe(true);
    expect(testRoute('/shop/cart')(pattern)).toBe(true);
    expect(testRoute('/shop')(pattern)).toBe(true);
  });
  it('leaves a route pattern unmutated', () => {
    // The pattern belongs to the consumer's config; matching a route must not
    // write state into an object they may also use themselves.
    const pattern = /shop/g;

    testRoute('/shop/cart')(pattern);

    expect(pattern.lastIndex).toBe(0);
  });
  it('matches a frozen route pattern, including a stateful one', () => {
    // A deep-frozen config is legitimate: `lastIndex` is then read-only, so any
    // implementation that writes it throws, and the surrounding catch turns
    // that into a silent permanent non-match.
    expect(testRoute('/shop')(Object.freeze(/^\/shop/))).toBe(true);
    expect(testRoute('/other')(Object.freeze(/^\/shop/))).toBe(false);
    expect(testRoute('/shop/cart')(Object.freeze(/\/shop/g))).toBe(true);

    // Sticky still anchors at the start rather than degrading to a free match.
    expect(testRoute('/shop/cart')(Object.freeze(/\/shop/y))).toBe(true);
    expect(testRoute('/shop/cart')(Object.freeze(/cart/y))).toBe(false);
  });
  it('keeps matching a duck-typed route matcher', () => {
    // `Loader.Route` officially admits any object with a `test` method — the
    // matcher decides for itself.
    const matcher = { test: (route: string) => route.startsWith('/shop') };

    expect(testRoute('/shop/cart')(matcher)).toBe(true);
    expect(testRoute('/about')(matcher)).toBe(false);

    // Its own `test` decides even when it carries pattern-shaped properties:
    // copying it would produce `new RegExp(undefined)`, i.e. match everything.
    const flagged = { global: true, test: (route: string) => route.startsWith('/shop') };

    expect(testRoute('/about')(flagged)).toBe(false);
    expect(testRoute('/shop')({ sticky: true, source: 'nope', test: () => false })).toBe(false);

    // The route reaches a custom matcher unchanged, so it can tell an unset
    // route from the string 'undefined'.
    expect(testRoute(undefined as any)({ test: (route: any) => route === undefined })).toBe(true);
  });
  it('asks a callable route matcher for its `test` method', () => {
    // `Loader.Route` admits anything carrying `test`, and a function carries
    // properties like any other object — typing one as a matcher must not turn
    // it into a silent non-match.
    const matcher = Object.assign(() => true, { test: (route: string) => route.startsWith('/shop') });

    expect(testRoute('/shop/cart')(matcher)).toBe(true);
    expect(testRoute('/about')(matcher)).toBe(false);
  });
  it('matches a route through a predicate', () => {
    const predicate = (route: string) => route.startsWith('/shop');

    expect(testRoute('/shop/cart')(predicate)).toBe(true);
    expect(testRoute('/about')(predicate)).toBe(false);

    // A predicate yields no params, as a matcher yields none.
    expect(routeParams([predicate], '/shop/cart')).toEqual({});
    expect(capturesParams([predicate])).toBe(false);
  });
  it('reports a predicate that throws, as a non-match', () => {
    const { captured, restore } = captureLogs();
    const boom = new Error('predicate boom');

    try {
      expect(testRoute('/contact')(() => { throw boom; })).toBe(false);
    } finally {
      restore();
    }

    const reported = captured.error.find(({ message }) => message.includes('Invalid route config!'));

    expect(reported?.error).toBe(boom);
  });
  it('reports an async predicate, as a non-match', async () => {
    const { captured, restore } = captureLogs();
    const unhandled = vi.fn();

    process.on('unhandledRejection', unhandled);

    try {
      expect(testRoute('/contact')((async () => { throw new Error('async boom'); }) as any)).toBe(false);
      expect(testRoute('/contact')((async () => true) as any)).toBe(false);

      await new Promise((resolve) => { setTimeout(resolve, 0); });
    } finally {
      process.off('unhandledRejection', unhandled);
      restore();
    }

    expect(captured.error.filter(({ message }) => message.includes('Invalid route config!'))).toHaveLength(2);
    expect(unhandled).not.toHaveBeenCalled();
  });
  it('reports a predicate that returns anything but a boolean, as a non-match', () => {
    const { captured, restore } = captureLogs();

    try {
      // An uncalled factory hands back the predicate it would build.
      expect(testRoute('/contact')((() => (route: string) => route === '/contact') as any)).toBe(false);
      expect(testRoute('/contact')((() => '/contact') as any)).toBe(false);
      expect(testRoute('/contact')(() => false)).toBe(false);
    } finally {
      restore();
    }

    expect(captured.error.filter(({ message }) => message.includes('Invalid route config!'))).toHaveLength(2);
  });
  it('rejects a route that is not a pattern instead of coercing it', () => {
    const { captured, restore } = captureLogs();

    let matched: boolean | undefined;
    try {
      // Coercing this to a regex would yield /[object Object]/, which matches
      // any route containing one of those characters.
      matched = testRoute('/contact')({} as any);
    } finally {
      restore();
    }

    expect(matched).toBe(false);
    expect(captured.error.some(({ message }) => message.includes('Invalid route config!'))).toBe(true);
  });
  it('forwards the error a throwing route matcher raised', () => {
    const { captured, restore } = captureLogs();
    const boom = new Error('matcher boom');

    try {
      expect(testRoute('/contact')({ test: () => { throw boom; } })).toBe(false);
    } finally {
      restore();
    }

    // The context message alone cannot say WHICH matcher blew up or how — the
    // thrown value has to reach the consumer's logger unwrapped.
    const reported = captured.error.find(({ message }) => message.includes('Invalid route config!'));

    expect(reported?.error).toBe(boom);
  });
  it('`matchLoaders` names the loaders a load runs, with the params of the route', async () => {
    const calls: string[] = [];
    const entry = (namespace: string, locale: string, routes?: Loader.Route[]) => ({
      namespace,
      locale,
      routes,
      loader: async ({ locale: loaded, params }: Loader.Props) => {
        calls.push(`${loaded}:${namespace}:${JSON.stringify(params ?? {})}`);

        return {};
      },
    });
    const config = {
      loaders: [
        entry('common', 'en'),
        entry('common', 'CS'),
        entry('common', 'de'),
        entry('article', 'cs', [/^\/articles\/(?<slug>[^/]+)$/, /^\/articles/]),
        entry('article', 'en', ['/articles/first']),
        entry('home', 'cs', ['/']),
      ],
      fallbackLocale: { cs: ['en'], '*': 'de' },
    };

    const matches = matchLoaders(config, 'CS', '/articles/first');

    expect(matches.map(({ loader, params }) => `${loader.locale}:${String(loader.namespace)}:${JSON.stringify(params)}`)).toEqual([
      'en:common:{}',
      'cs:common:{}',
      'cs:article:{"slug":"first"}',
      'en:article:{}',
    ]);
    expect(matches.map(({ loader }) => loader.id)).toEqual(resolveLoaders(config.loaders).filter((_, index) => [0, 1, 3, 4].includes(index)).map(({ id }) => id));

    const instance = new i18n({ ...config, parser, log });

    await instance.loadTranslations('cs', '/articles/first');

    expect(calls.sort()).toEqual(matches.map(({ loader, params }) => `${loader.locale}:${String(loader.namespace)}:${JSON.stringify(params)}`).sort());
    expect(matchLoaders(config, 'cs', '/elsewhere').map(({ loader }) => String(loader.namespace))).toEqual(['common', 'common']);
  });
  it('`matchLoaders` selects the locale as a load does', () => {
    const loader = async () => ({});
    const loaders = ['en', 'cs', 'de'].map((locale) => ({ namespace: 'common', locale, loader }));
    const locales = (config: Parameters<typeof matchLoaders>[0], locale: string) => matchLoaders(config, locale, '').map((match) => match.loader.locale);

    expect(locales({ loaders }, 'sk')).toEqual([]);
    expect(locales({ loaders, fallbackLocale: 'en' }, 'sk')).toEqual(['en']);
    expect(locales({ loaders, fallbackLocale: 'en' }, 'cs')).toEqual(['en', 'cs']);
    expect(locales({ loaders, fallbackLocale: 'en', defaultLocale: { sk: 'cs', '*': 'de' } }, 'sk-SK')).toEqual(['en', 'cs']);
    expect(locales({ loaders, fallbackLocale: 'en', defaultLocale: { sk: 'cs', '*': 'de' } }, 'fr')).toEqual(['en', 'de']);
    expect(locales({ loaders, fallbackLocale: { de: [] }, defaultLocale: 'de' }, 'fr')).toEqual(['de']);
    expect(locales({ loaders, translations: { sk: {} }, fallbackLocale: 'en' }, 'sk')).toEqual(['en']);
    expect(locales({ loaders: [{ namespace: 'common', locale: 'EN', loader }], sanitizeLocales: (locale: string) => locale.toLowerCase() }, 'En')).toEqual(['en']);
    expect(locales({}, 'en')).toEqual([]);
  });
  it('`matchLoaders` names no loader for an empty locale, which no load takes', async () => {
    const loader = vi.fn(async () => ({}));
    const config = { parser, loaders: [{ namespace: 'common', locale: 'en', loader }], defaultLocale: 'en' };

    await new i18n(config).loadTranslations('', '');

    expect(loader).not.toHaveBeenCalled();
    expect(matchLoaders(config, '', '')).toEqual([]);
    expect(matchLoaders({ ...config, defaultLocale: undefined, fallbackLocale: 'en' }, '', '')).toEqual([]);
  });
  it('`resolveLoaders` settles both namespace spellings into one', () => {
    const loader = async () => ({});

    const [current, legacy] = resolveLoaders([
      { namespace: 'common', locale: 'en', loader },
      { key: 'nav', locale: 'en', loader },
    ]);

    expect(current?.namespace).toBe('common');
    expect(legacy?.namespace).toBe('nav');
    // Nothing downstream should be able to tell which name was used.
    expect(Object.hasOwn(legacy, 'key')).toBe(false);
  });
  it('`resolveLoaders` warns for the deprecated name and stays quiet for the current one', () => {
    const { captured, restore } = captureLogs();
    const loader = async () => ({});

    try {
      resolveLoaders([
        { namespace: 'common', locale: 'en', loader },
        { key: 'nav', locale: 'en', loader },
      ]);
    } finally {
      restore();
    }

    const deprecations = captured.warn.filter(({ message }) => message.includes("uses 'key'"));

    expect(deprecations).toHaveLength(1);
    expect(deprecations[0]?.message).toContain('nav');
  });
  it('`resolveLoaders` warns for the deprecated name once per descriptor, however many instances read it', () => {
    const { captured, restore } = captureLogs();
    const loaders = [{ key: 'nav', locale: 'en', loader: async () => ({}) }];

    try {
      resolveLoaders(loaders);
      new i18n({ parser, loaders });
      new i18n({ parser, loaders });
    } finally {
      restore();
    }

    expect(captured.warn.filter(({ message }) => message.includes("uses 'key'"))).toHaveLength(1);
  });
  it('reports a stated `initLocale` once per config, however often it is read, a copy of it included', () => {
    const warnings: string[] = [];
    const log = { logger: { error: () => {}, warn: (message: string) => { warnings.push(message); }, debug: () => {} } };
    const loaders = [{ namespace: 'common', locale: 'en', loader: async () => ({}) }];
    const config = { parser, log, loaders, initLocale: 'en' };
    // A wrapper of sveltekit-i18n's shape hands the core a copy of the config on every call.
    const wrap = (stated: Record<string, any>) => ({ ...stated, parser });
    const deprecations = () => warnings.filter((message) => message.includes("'initLocale' is deprecated"));

    const instance = new i18n(wrap(config));

    expect(deprecations()).toHaveLength(1);
    expect(deprecations()[0]).toContain("'defaultLocale'");

    new i18n(wrap(config));
    new i18n(config);
    void instance.loadConfig(wrap(config));
    void instance.loadConfig(config);

    expect(deprecations()).toHaveLength(1);

    void instance.loadConfig(wrap({ ...config, loaders: [...loaders] }));

    expect(deprecations()).toHaveLength(2);

    const seeded = { parser, log, translations: { en: { a: 'A' } }, initLocale: 'en' };

    new i18n(wrap(seeded));
    new i18n(wrap(seeded));

    expect(deprecations()).toHaveLength(3);

    new i18n({ parser, log, defaultLocale: 'en' });
    void instance.loadConfig({ parser, log, initLocale: undefined });

    expect(deprecations()).toHaveLength(3);
  });
  it('reports a stated `initLocale` through the config\'s logger, at its level, and with a logger that has no `warn`', () => {
    const warn = vi.fn();

    new i18n({ parser, initLocale: 'en', log: { level: 'error', logger: { error: () => {}, warn, debug: () => {} } } });

    expect(warn).not.toHaveBeenCalled();
    expect(() => new i18n({ parser, initLocale: 'en', log: { logger: { error: () => {} } as any } })).not.toThrow();
  });
  it('`resolveLoaders` keeps a `cache` that is a number or `false`, and reports and drops any other', () => {
    const { captured, restore } = captureLogs();
    const loader = async () => ({});
    let resolved: Loader.Resolved[];

    try {
      resolved = resolveLoaders([
        { namespace: 'timed', locale: 'en', loader, cache: 60_000 },
        { namespace: 'stale', locale: 'en', loader, cache: 0 },
        { namespace: 'pinned', locale: 'en', loader, cache: Number.POSITIVE_INFINITY },
        { namespace: 'live', locale: 'en', loader, cache: false },
        { namespace: 'plain', locale: 'en', loader },
        { namespace: 'nan', locale: 'en', loader, cache: Number.NaN },
        { namespace: 'text', locale: 'en', loader, cache: '500' as any },
        { namespace: 'on', locale: 'en', loader, cache: true as any },
      ]);
    } finally {
      restore();
    }

    expect(resolved.map(({ cache }) => cache)).toEqual([60_000, 0, Number.POSITIVE_INFINITY, false, undefined, undefined, undefined, undefined]);
    expect(resolved.map((entry) => Object.hasOwn(entry, 'cache'))).toEqual([true, true, true, true, false, false, false, false]);
    expect(captured.error.map(({ message }) => message)).toEqual(['nan', 'text', 'on'].map((name) => expect.stringContaining(`'${name}'`)));
  });
  it('`resolveLoaders` keeps a `required` that is `true`, and reports and drops anything but a boolean', () => {
    const { captured, restore } = captureLogs();
    const loader = async () => ({});
    let resolved: Loader.Resolved[];

    try {
      resolved = resolveLoaders([
        { namespace: 'strict', locale: ['en', 'cs'], loader, required: true },
        { namespace: 'soft', locale: 'en', loader, required: false },
        { namespace: 'plain', locale: 'en', loader },
        { namespace: 'text', locale: 'en', loader, required: 'true' as any },
        { namespace: 'one', locale: 'en', loader, required: 1 as any },
      ]);
    } finally {
      restore();
    }

    expect(resolved.map(({ required }) => required)).toEqual([true, true, undefined, undefined, undefined, undefined]);
    expect(resolved.map((entry) => Object.hasOwn(entry, 'required'))).toEqual([true, true, false, false, false, false]);
    expect(captured.error.map(({ message }) => message)).toEqual(['text', 'one'].map((name) => expect.stringContaining(`'required' of loader '${name}'`)));
    expect(resolved[0].id).toBe(resolveLoaders([{ namespace: 'strict', locale: 'en', loader }])[0].id);
  });

  it('`resolveLoaders` expands a descriptor into one loader per locale and namespace pair', () => {
    const loader = async () => ({});
    const routes = ['/'];

    const expanded = resolveLoaders([{ locale: ['en', 'de'], namespace: ['common', 'nav'], loader, routes }]);
    const written = resolveLoaders([
      { locale: 'en', namespace: 'common', loader, routes },
      { locale: 'en', namespace: 'nav', loader, routes },
      { locale: 'de', namespace: 'common', loader, routes },
      { locale: 'de', namespace: 'nav', loader, routes },
    ]);

    expect(expanded).toEqual(written);
  });
  it('`resolveLoaders` names each loader by its content, equally across runs', () => {
    const loader = async () => ({});
    const config = () => [
      { locale: ['en', 'cs'], namespace: 'common', loader },
      { locale: 'en', namespace: 'home', routes: ['/', /^\/home/i], loader },
    ];

    const first = resolveLoaders(config()).map(({ id }) => id);

    expect(first).toEqual(resolveLoaders(config()).map(({ id }) => id));
    expect(first).toEqual(['["en","common"]', '["cs","common"]', JSON.stringify(['en', 'home', ['s:/', 'r:/^\\/home/i']])]);
  });
  it('`resolveLoaders` tells a string route from a pattern with the same text', () => {
    const loader = async () => ({});

    const [text, pattern] = resolveLoaders([
      { locale: 'en', namespace: 'home', routes: ['/home'], loader },
      { locale: 'en', namespace: 'home', routes: [/\/home/], loader },
    ]);

    expect(text?.id).not.toBeNull();
    expect(pattern?.id).not.toBeNull();
    expect(text?.id).not.toBe(pattern?.id);
  });
  it('`resolveLoaders` leaves loaders it cannot tell apart without an id', () => {
    const loader = async () => ({});

    const [first, second, other] = resolveLoaders([
      { locale: 'en', namespace: 'home', routes: [{ test: (route: string) => route === '/' }], loader },
      { locale: 'en', namespace: 'home', routes: [{ test: (route: string) => route === '/about' }], loader },
      { locale: 'en', namespace: 'nav', routes: [{ test: () => true }], loader },
    ]);

    expect(first?.id).toBeNull();
    expect(second?.id).toBeNull();
    expect(other?.id).toBe('["en","nav",["m"]]');
  });
  it('`resolveLoaders` describes a predicate by its form, as a matcher', () => {
    const loader = async () => ({});

    const [first, second, other] = resolveLoaders([
      { locale: 'en', namespace: 'home', routes: [(route: string) => route === '/'], loader },
      { locale: 'en', namespace: 'home', routes: [(route: string) => route === '/about'], loader },
      { locale: 'en', namespace: 'nav', routes: [() => true], loader },
    ]);

    expect(first?.id).toBeNull();
    expect(second?.id).toBeNull();
    expect(other?.id).toBe('["en","nav",["m"]]');
  });
  it('types a route as a `Matcher` of the route', () => {
    expectTypeOf<Matcher<[route: string]>>().toExtend<Loader.Route>();
    expectTypeOf<(route: string) => boolean>().toExtend<Loader.Route>();
    expectTypeOf<(route: number) => boolean>().not.toExtend<Loader.Route>();
    expectTypeOf<(key: string, value: unknown) => boolean>().toExtend<Matcher<[key: string, value: unknown]>>();
  });
  it('`resolveLoaders` sanitizes each locale, as `sanitizeLocales` asks', () => {
    const loader = async () => ({});
    const descriptor = { locale: ['en-us', 'CS'], namespace: 'common', loader };

    expect(resolveLoaders([descriptor]).map(({ locale }) => locale)).toEqual(['en-US', 'cs']);
    expect(resolveLoaders([descriptor], false).map(({ locale }) => locale)).toEqual(['en-us', 'CS']);
    expect(resolveLoaders([descriptor], (locale) => `x-${locale}`).map(({ locale }) => locale)).toEqual(['x-en-us', 'x-CS']);
  });
  it('`resolveLoaders` collapses a pair named twice and skips a descriptor naming none', () => {
    const { captured, restore } = captureLogs();
    const loader = async () => ({});

    let resolvedLoaders: Loader.Resolved[];

    try {
      resolvedLoaders = resolveLoaders([
        { locale: ['en', 'en'], namespace: ['common', 'common'], loader },
        { locale: [], namespace: 'nav', loader },
        { locale: 'en', namespace: [], loader },
        { locale: 'en', loader } as unknown as Loader.LoaderModule,
      ]);
    } finally {
      restore();
    }

    expect(resolvedLoaders.map(({ locale, namespace }) => `${locale}:${namespace}`)).toEqual(['en:common']);
    expect(captured.warn.filter(({ message }) => message.includes('names no locale or no namespace'))).toHaveLength(3);
  });
  it('`resolveLoaders` steps through at most twice as many array items per descriptor for 4,000 descriptors as for 1,000', () => {
    // An array spread steps through every item of the array it copies, so a
    // list copied per descriptor steps through a number quadratic in its length.
    const iterator = Object.getPrototypeOf([][Symbol.iterator]());
    const { next } = iterator;
    const steps = (fn: () => unknown) => {
      let stepped = 0;

      iterator.next = function (this: unknown) {
        stepped += 1;

        return next.call(this);
      };

      try {
        fn();
      } finally {
        iterator.next = next;
      }

      return stepped;
    };
    const loader = async () => ({});
    const descriptors = (count: number) => Array.from({ length: count }, (_, i) => ({ locale: 'en', namespace: `ns${i}`, loader }));
    const [few, many] = [descriptors(1000), descriptors(4000)];
    let resolvedLoaders: Loader.Resolved[] = [];

    // The control: the engine steps through a spread with the patched `next`.
    expect(steps(() => [...['a', 'b', 'c']])).toBe(4);
    // Linear, as many per descriptor either way; quadratic, four times as many.
    expect(steps(() => { resolvedLoaders = resolveLoaders(many); }) / 4000).toBeLessThanOrEqual(2 * (steps(() => resolveLoaders(few)) / 1000));
    expect(resolvedLoaders).toHaveLength(4000);
  });
  it('`resolveLoaders` describes a descriptor\'s routes once per call, however many locales it lists', () => {
    let described = 0;

    class Counted extends RegExp {
      override toString() {
        described += 1;

        return super.toString();
      }
    }

    const loader = async () => ({});
    const routes: Array<string | RegExp> = ['/', new Counted('^/home$')];
    const loaders = [{ locale: ['en', 'cs', 'de'], namespace: 'home', routes, loader }];

    expect(resolveLoaders(loaders).map(({ id }) => id)).toEqual(['en', 'cs', 'de'].map((locale) => JSON.stringify([locale, 'home', ['s:/', 'r:/^\\/home$/']])));
    expect(described).toBe(1);

    routes.push('/about');

    expect(resolveLoaders(loaders).map(({ id }) => id)).toEqual(['en', 'cs', 'de'].map((locale) => JSON.stringify([locale, 'home', ['s:/', 'r:/^\\/home$/', 's:/about']])));
    expect(described).toBe(2);
  });
});

describe('deep translations', () => {
  // Deeper than a recursive walk survives on any supported runtime.
  const DEPTH = 100_000;
  // Deep enough that recursion overflows there on Node 22 (from ~3,000) and on
  // Bun (from ~10,000), shallow enough for an instance to hold it.
  const INSTANCE_DEPTH = 30_000;

  // `{ k: { k: … { k: leaf } } }`, `depth` levels down.
  const nested = (depth: number, leaf: unknown, key = 'k'): any => {
    let value: any = leaf;

    for (let i = 0; i < depth; i += 1) value = { [key]: value };

    return value;
  };

  const leafOf = (value: any, key = 'k'): unknown => {
    let node = value;

    while (node && typeof node === 'object' && key in node) node = node[key];

    return node;
  };

  it('`mergeTranslations` merges branches of any depth', () => {
    const conflicts: string[] = [];
    const merged = mergeTranslations(nested(DEPTH, { a: 'a' }), nested(DEPTH, { b: 'b' }), 'ns', (path) => conflicts.push(path));

    expect(leafOf(merged)).toEqual({ a: 'a', b: 'b' });
    expect(conflicts).toEqual([]);

    mergeTranslations(nested(DEPTH, 'old'), nested(DEPTH, { b: 'b' }), 'ns', (path) => conflicts.push(path));

    expect(conflicts).toEqual([`ns${'.k'.repeat(DEPTH)}`]);
  });

  it('`maskTranslations` masks branches of any depth', () => {
    const masked = maskTranslations(nested(DEPTH, { a: 'a', b: 'b' }), nested(DEPTH, { b: 'c' }));

    expect(leafOf(masked)).toEqual({ a: 'a' });
    expect(leafOf(maskTranslations(nested(DEPTH, 'a'), nested(DEPTH, 'b')))).toEqual({});
  });

  it('`toDotNotation` flattens branches of any depth', () => {
    const key = Array.from({ length: DEPTH }, () => 'k').join('.');

    expect(Object.keys(toDotNotation(nested(DEPTH, 'a')) as object)).toEqual([key]);
    expect(Object.keys(toDotNotation(nested(DEPTH, 'a'), true) as object)).toEqual([key]);
    expect(toDotNotation(nested(DEPTH, {}))).toBeNull();
  });

  it('`toDotNotation` keeps lists of any depth under `preserveArrays`', () => {
    let list: any = [{ a: { b: 'b' } }];

    for (let i = 0; i < DEPTH; i += 1) list = i % 2 ? [list, 'x'] : [{ k: list }];

    let node: any = toDotNotation({ list }, true);

    node = node.list;

    for (let i = DEPTH - 1; i >= 0; i -= 1) {
      if (i % 2) {
        expect(node[1]).toBe('x');
        node = node[0];
      } else {
        node = node[0].k;
      }
    }

    expect(node).toEqual([{ 'a.b': 'b' }]);
  });

  it('`maskOutputKeys` masks branches of any depth', () => {
    const target = nested(DEPTH, { a: 'a', b: 'b' });
    const masked = maskOutputKeys(target, new Set([`ns${'.k'.repeat(DEPTH)}.b`]), 'ns');

    expect(leafOf(masked)).toEqual({ a: 'a' });
    expect(maskOutputKeys(target, new Set(['ns.other']), 'ns')).toBe(target);
  });

  it('`omitProtoKeys` reads and copies branches of any depth', () => {
    const clean = nested(DEPTH, ['a', { b: 'b' }]);

    expect(omitProtoKeys(clean)).toBe(clean);

    const omitted = omitProtoKeys(nested(DEPTH, JSON.parse('{"__proto__": "x", "a": "a"}')));

    expect(leafOf(omitted)).toEqual({ a: 'a' });
    expect(Object.keys(leafOf(omitted) as object)).toEqual(['a']);
  });

  it('loads, seeds and snapshots tables of any depth', async () => {
    const instance = new i18n({
      parser: valueParser,
      log,
      preprocess: 'none',
      translations: { en: nested(INSTANCE_DEPTH, { seed: 'seed' }) },
      loaders: [{ locale: 'en', namespace: 'k', loader: async () => nested(INSTANCE_DEPTH - 1, { loaded: 'loaded' }) }],
    });

    await instance.loadTranslations('en');
    instance.addTranslations({ en: nested(INSTANCE_DEPTH, { added: 'added' }) });

    expect(leafOf(instance.translations.en)).toEqual({ seed: 'seed', loaded: 'loaded', added: 'added' });
    expect(leafOf(instance.snapshot().en)).toEqual({ seed: 'seed', loaded: 'loaded', added: 'added' });
  });

  it.each(['full', 'preserveArrays'] as const)('loads, seeds and snapshots tables of any depth under `preprocess: %j`', async (preprocess) => {
    const key = (leaf: string) => [...Array.from({ length: INSTANCE_DEPTH }, () => 'k'), leaf].join('.');
    const instance = new i18n({
      parser: valueParser,
      log,
      preprocess,
      translations: { en: nested(INSTANCE_DEPTH, { seed: 'seed', shadowed: 'seed' }) },
      loaders: [{ locale: 'en', namespace: 'k', loader: async () => nested(INSTANCE_DEPTH - 1, { loaded: 'loaded', shadowed: 'loaded' }) }],
    });

    await instance.loadTranslations('en');
    instance.addTranslations({ en: nested(INSTANCE_DEPTH, { added: ['added'] }) });

    expect(instance.t(key('seed'))).toBe('seed');
    expect(instance.t(key('loaded'))).toBe('loaded');
    expect(instance.t(key('shadowed'))).toBe('loaded');
    expect(instance.translations.en[preprocess === 'full' ? key('added.0') : key('added')]).toEqual(preprocess === 'full' ? 'added' : ['added']);
    expect(leafOf(instance.snapshot().en)).toEqual({ seed: 'seed', loaded: 'loaded', shadowed: 'loaded', added: ['added'] });
  });

  describe('past the depth a walk is handed over at', () => {
    // Deeper than the helpers recurse, shallow enough to read every level back.
    const WRAP = 300;
    const path = '.k'.repeat(WRAP);

    const holed = (...items: unknown[]): unknown[] => {
      const list: unknown[] = [];

      items.forEach((item, index) => {
        if (item !== undefined) list[index] = item;
      });

      list.length = items.length;

      return list;
    };

    const shared = { a: 'a' };

    const fixtures = (): Array<[string, any]> => [
      ['a list with holes', { l: holed('a', undefined, { b: 'b' }) }],
      ['a list ending in a hole', { l: holed({ b: 'b' }, undefined) }],
      ['an empty object in a list', { l: [{}, 'a'] }],
      ['an empty key in a list item', { l: [{ '': { a: 'a' } }] }],
      ['a nested list', { l: [['a', { b: { c: 'c' } }]] }],
      ['an empty branch', { e: {}, a: 'a' }],
      ['an `undefined` leaf', { u: undefined, a: 'a' }],
      ['a `__proto__` key', JSON.parse('{"__proto__": {"a": "a"}, "b": "b"}')],
      ['a `__proto__` key in a list item', { l: holed(undefined, JSON.parse('{"__proto__": "x", "a": "a"}')) }],
      ['a `__proto__` key in a list ending in a hole', { l: holed(JSON.parse('{"__proto__": "x", "a": "a"}'), undefined) }],
      ['a branch shared by two keys', { x: shared, y: [shared, shared] }],
    ];

    it.each(fixtures())('`toDotNotation` flattens %s as it does at the top', (_, fixture) => {
      for (const preserveArrays of [false, true]) {
        const flat = toDotNotation(fixture, preserveArrays) as Record<string, unknown> | null;
        const deep = toDotNotation(nested(WRAP, fixture), preserveArrays, 'p');

        expect(deep).toStrictEqual(flat && Object.fromEntries(Object.entries(flat).map(([key, value]) => [`p${path}.${key}`, value])));
      }
    });

    it.each(fixtures())('`omitProtoKeys` copies %s as it does at the top', (_, fixture) => {
      const wrapped = nested(WRAP, fixture);
      const omitted = omitProtoKeys(wrapped);

      expect(leafOf(omitted)).toStrictEqual(omitProtoKeys(fixture));

      if (omitProtoKeys(fixture) === fixture) expect(omitted).toBe(wrapped);
    });

    it.each([
      ['an empty source branch', { a: { x: 'x' } }, { a: {} }],
      ['a list over a branch', { a: { x: 'x' } }, { a: ['y'] }],
      ['a leaf over a branch', { a: { x: 'x' } }, { a: 'y' }],
      ['a list with holes', { a: 'a' }, { l: holed('a', undefined, 'c') }],
      ['a `__proto__` key', { a: 'a' }, JSON.parse('{"__proto__": {"b": "b"}}')],
      ['a branch shared by two keys', { x: shared, y: shared }, { x: { b: 'b' }, y: shared }],
    ])('`mergeTranslations` merges %s as it does at the top', (_, target, source) => {
      const conflicts: string[] = [];
      const deepConflicts: string[] = [];
      const merged = mergeTranslations(target, source, 'ns', (at) => conflicts.push(at));
      const deep = mergeTranslations(nested(WRAP, target), nested(WRAP, source), 'ns', (at) => deepConflicts.push(at));

      expect(leafOf(deep)).toStrictEqual(merged);
      expect(deepConflicts).toEqual(conflicts.map((at) => at.replace(/^ns/, `ns${path}`)));
    });

    it('`mergeReplacing` merges as `mergeTranslations` does and tells of no leaf over a leaf', () => {
      const target = { a: 'a', b: { x: 'x' }, l: ['l'], c: 'c', n: null };
      const source = { a: 'b', b: 'y', l: ['m'], c: { z: 'z' }, n: 'n' };
      const replaced: string[] = [];
      const deepReplaced: string[] = [];
      const merged = mergeReplacing(target, source, 'ns', (at) => replaced.push(at));
      const deep = mergeReplacing(nested(WRAP, target), nested(WRAP, source), 'ns', (at) => deepReplaced.push(at));

      expect(merged).toStrictEqual(mergeTranslations(target, source, 'ns'));
      expect(leafOf(deep)).toStrictEqual(merged);
      expect(replaced).toEqual(['ns.b', 'ns.l', 'ns.c']);
      expect(deepReplaced).toEqual(replaced.map((at) => at.replace(/^ns/, `ns${path}`)));
    });

    it.each([
      ['a key whose source is `undefined`', { a: 'a', b: 'b' }, { a: undefined }],
      ['an empty source branch', { a: { x: 'x' } }, { a: {} }],
      ['a list', { l: ['a', 'b'], a: 'a' }, { l: ['c'] }],
      ['a `__proto__` key', JSON.parse('{"__proto__": {"a": "a"}, "b": "b"}'), JSON.parse('{"__proto__": {"a": "x"}}')],
      ['a branch shared by two keys', { x: shared, y: shared }, { x: { a: 'b' } }],
    ])('`maskTranslations` masks %s as it does at the top', (_, target, source) => {
      expect(leafOf(maskTranslations(nested(WRAP, target), nested(WRAP, source)))).toStrictEqual(maskTranslations(target, source));
    });

    it.each([
      ['`toString`', { toString: 'ts', a: 'a' }],
      ['`__proto__`', JSON.parse('{"__proto__": {"a": "a"}, "a": "a"}')],
    ])('`maskTranslations` keeps %s when only the target holds it', (_, target) => {
      const source = { a: 'b' };
      const masked = maskTranslations(target, source);
      const deep = leafOf(maskTranslations(nested(WRAP, target), nested(WRAP, source))) as object;
      const name = Object.keys(target)[0];

      expect(Object.keys(masked)).toEqual([name]);
      expect(deep).toStrictEqual(masked);
      expect(Object.keys(deep)).toEqual([name]);
    });

    it('`mergeTranslations` returns the target branch itself for an empty source branch', () => {
      const target = { a: { x: 'x' }, b: 'b' };
      const merged = mergeTranslations(target, { a: {}, c: 'c' }, 'ns');
      const deep = leafOf(mergeTranslations(nested(WRAP, target), nested(WRAP, { a: {}, c: 'c' }), 'ns')) as any;

      expect(merged.a).toBe(target.a);
      expect(deep.a).toBe(target.a);
      expect(leafOf(mergeTranslations(nested(WRAP, target), nested(WRAP, {}), 'ns'))).toBe(target);
    });

    it('`omitProtoKeys` keeps a clean branch beside a `__proto__` key as it is', () => {
      const fixture = {
        clean: { a: 'a', l: ['b', { c: 'c' }] },
        dirty: JSON.parse('{"__proto__": "x", "b": "b"}'),
      };
      const omitted = omitProtoKeys(fixture);
      const deep = leafOf(omitProtoKeys(nested(WRAP, fixture))) as any;

      expect(omitted.clean).toBe(fixture.clean);
      expect(deep.clean).toBe(fixture.clean);
      expect(deep.dirty).toStrictEqual({ b: 'b' });
    });

    it.each([
      ['a key in a list item', { l: ['a', { b: 'b', c: 'c' }] }, ['l.1.b']],
      ['a key in a list with holes', { l: holed('a', undefined, { b: 'b' }) }, ['l.2.b']],
      ['an item of a list', { l: ['a', 'b'] }, ['l.0']],
      ['a branch shared by two keys', { x: shared, y: shared }, ['x.a']],
      ['no key it holds', { a: 'a', l: ['b'] }, ['other']],
    ])('`maskOutputKeys` masks %s as it does at the top', (_, target, keys) => {
      for (const preserveArrays of [false, true]) {
        const wrapped = nested(WRAP, target);
        const masked = maskOutputKeys(target, new Set(keys.map((key) => `ns.${key}`)), 'ns', preserveArrays);
        const deep = maskOutputKeys(wrapped, new Set(keys.map((key) => `ns${path}.${key}`)), 'ns', preserveArrays);

        expect(leafOf(deep)).toStrictEqual(masked);

        if (masked === target) expect(deep).toBe(wrapped);
      }
    });

    it('keeps the class of a list it copies, at the top and past it', () => {
      class Items<T> extends Array<T> {}

      const fixture = () => ({ l: Items.from(['a', JSON.parse('{"__proto__": "x", "b": "b"}')]) });

      for (const value of [fixture(), nested(WRAP, fixture())]) {
        expect((leafOf(omitProtoKeys(value)) as any).l).toBeInstanceOf(Items);
      }

      expect((toDotNotation(fixture(), true) as any).l).toBeInstanceOf(Items);
      expect((toDotNotation(nested(WRAP, fixture()), true))[`${'k.'.repeat(WRAP)}l`]).toBeInstanceOf(Items);
    });

    it('`maskOutputKeys` leaves an `undefined` leaf out', () => {
      expect(maskOutputKeys({ u: undefined, a: 'a' }, new Set(), 'ns')).toStrictEqual({ a: 'a' });
      expect(leafOf(maskOutputKeys(nested(WRAP, { u: undefined, a: 'a' }), new Set(), 'ns'))).toStrictEqual({ a: 'a' });
    });
  });

  it('throws a TypeError on a cycle', () => {
    const cyclic: any = { a: 'a' };

    cyclic.self = cyclic;

    const other: any = { b: 'b' };

    other.self = other;

    expect(() => mergeTranslations(cyclic, other, 'ns')).toThrow(TypeError);
    expect(() => maskTranslations(cyclic, other)).toThrow(TypeError);
    expect(() => maskOutputKeys(cyclic, new Set(), 'ns')).toThrow(TypeError);
    expect(() => omitProtoKeys(cyclic)).toThrow(TypeError);
    expect(() => toDotNotation(cyclic)).toThrow(TypeError);
    expect(() => toDotNotation(cyclic, true)).toThrow(TypeError);

    const list: any[] = ['a'];

    list.push({ list });

    expect(() => toDotNotation(list, true)).toThrow(TypeError);
  });

  it('checks a walk for a cycle once per doubling of its depth, however wide a level is', () => {
    const WIDTH = 1_000;
    const wideAt = (depth: number, leaf: string) => nested(depth, Object.fromEntries(Array.from({ length: WIDTH }, (_, index) => [`k${index}`, { a: leaf }])));
    const NativeMap = globalThis.Map;
    let checks = 0;

    globalThis.Map = class extends NativeMap<any, any> {
      constructor(entries?: any) {
        super(entries);
        checks += 1;
      }
    };

    try {
      // Past the depth a walk is handed over at, the level sits where a check
      // once ran on every branch pushed from it.
      for (const depth of [383, 511, 767, 1279]) {
        const target = wideAt(depth, 'x');
        const source = wideAt(depth, 'y');
        const counted = (run: () => unknown) => {
          checks = 0;
          run();

          return checks;
        };

        const counts = [
          counted(() => mergeTranslations(target, source, 'ns')),
          counted(() => maskTranslations(target, source)),
          counted(() => maskOutputKeys(target, new Set(), 'ns')),
          counted(() => toDotNotation(target)),
          counted(() => toDotNotation(target, true)),
          counted(() => omitProtoKeys(target)),
        ];

        expect(Math.max(...counts)).toBeLessThanOrEqual(Math.log2(depth) + 1);
      }
    } finally {
      globalThis.Map = NativeMap;
    }
  });

  it('walks a branch shared by two keys, and a cycle on one side only, as a tree', () => {
    const shared = { a: 'a' };
    const cyclic: any = { a: 'a' };

    cyclic.self = cyclic;

    expect(mergeTranslations({ x: shared, y: shared }, { x: { b: 'b' }, y: shared }, 'ns')).toEqual({ x: { a: 'a', b: 'b' }, y: { a: 'a' } });
    expect(maskTranslations({ x: shared, y: shared }, { x: { a: 'b' } })).toEqual({ x: {}, y: { a: 'a' } });
    expect(maskOutputKeys({ x: shared, y: shared }, new Set(['ns.x.a']), 'ns')).toEqual({ x: {}, y: { a: 'a' } });
    expect(omitProtoKeys({ x: shared, y: [shared, shared] })).toEqual({ x: shared, y: [shared, shared] });
    expect(toDotNotation({ x: shared, y: [shared, shared] }, true)).toEqual({ 'x.a': 'a', y: [{ a: 'a' }, { a: 'a' }] });
    expect(mergeTranslations(cyclic, { self: { self: { a: 'b' } } }, 'ns').self.self.a).toBe('b');
    expect(maskTranslations(cyclic, { self: { self: { a: 'b' } } }).self.self).not.toHaveProperty('a');
  });
});

describe('routePrefix', () => {
  it.each([
    ['/repo/about', '/about', '/repo'],
    ['/about', '/about', ''],
    ['/about/', '/about', ''],
    ['/repo', '/', '/repo'],
    ['/', '/', ''],
    ['/a/b/about', '/about', '/a/b'],
    ['/repo/blog/x', '/blog/[slug]', '/repo'],
    ['/repo/a-1/f.json', '/(group)/a-[x]/[name].json', '/repo'],
    ['/repo/a-/f.json', '/a-[x]/[name].json', undefined],
    ['/repo/docs/a/b', '/docs/[...rest]', '/repo'],
    ['/repo/docs', '/docs/[...rest]', '/repo'],
    ['/repo/x/docs', '/[...rest]/docs', ''],
    ['/repo/opt', '/[[lang]]/opt', ''],
    ['/repo/caf%C3%A9', '/café', '/repo'],
    ['/repo/%E0%A4%A', '/%E0%A4%A', '/repo'],
    ['/x', null, undefined],
    ['/other', '/about', undefined],
  ])('finds the prefix of %j before %j', (pathname, routeId, expected) => {
    expect(routePrefix(pathname, routeId)).toBe(expected);
  });

  it('decides a long pathname against many rest params in work polynomial in its segments, and leaves a longer one alone', () => {
    const routeId = '/[...a]/[...b]/[...c]/[...d]/y';
    // Every pattern the matcher decides is tested with `startsWith`, so its
    // calls count the decisions.
    const decisions = (segments: number) => {
      const startsWith = vi.spyOn(String.prototype, 'startsWith');

      try {
        return { prefix: routePrefix('/x'.repeat(segments), routeId), count: startsWith.mock.calls.length };
      } finally {
        startsWith.mockRestore();
      }
    };
    const [half, full] = [decisions(16), decisions(32)];

    expect([half.prefix, full.prefix]).toEqual([undefined, undefined]);
    expect(full.count).toBeGreaterThan(half.count);
    // At most quadratic when each pair is decided once; deciding them again
    // per path grows with the fourth power of the segments, one per rest param.
    expect(full.count).toBeLessThanOrEqual(4 * half.count);

    const pathname = '/x'.repeat(64);

    expect(routePrefix(pathname, routeId)).toBe(undefined);
    expect(routePrefix(`${pathname}/y`, routeId)).toBe(undefined);
    expect(routePrefix('/x'.repeat(63) + '/y', routeId)).toBe('');
  });

  it('answers undefined for input that is not a string', () => {
    expect(routePrefix(undefined as any, '/')).toBe(undefined);
  });
});

describe('withoutBasePath', () => {
  it.each([
    ['/repo/about', '/repo', '/about'],
    ['/repo', '/repo', '/'],
    ['/repo/', '/repo', '/'],
    ['/repo/about/', '/repo', '/about/'],
    ['/a/b/c', '/a/b', '/c'],
    ['/repo/repo/x', '/repo', '/repo/x'],
    ['/repo/about', '/repo/', '/about'],
    ['/repo/about', '/repo//', '/about'],
    ['/repository', '/repo', '/repository'],
    ['/repo#x', '/repo', '/#x'],
    ['/repo?tab=1', '/repo', '/?tab=1'],
    ['/repo/x?tab=1', '/repo', '/x?tab=1'],
    ['/repo?tab=1', '/repo/', '/?tab=1'],
    ['/repository?tab=1', '/repo', '/repository?tab=1'],
    ['/about', '/repo', '/about'],
    ['', '/repo', ''],
    ['/repo/about', '', '/repo/about'],
    ['/repo/about', '/', '/repo/about'],
    ['/repo/about', undefined, '/repo/about'],
    ['/repo/about', 'repo', '/repo/about'],
  ])('cuts %s under %s to %s', (route, basePath, expected) => {
    expect(withoutBasePath(route, basePath)).toBe(expected);
  });
});

describe('matchLocale', () => {
  it('falls back from a subtag to its base', () => {
    expect(matchLocale('en-GB', ['en', 'cs'])).toBe('en');
    expect(matchLocale('cs-CZ', ['en', 'cs'])).toBe('cs');
    expect(matchLocale('zh-Hant-TW', ['zh', 'en'])).toBe('zh');
    expect(matchLocale('de-AT', ['en', 'cs'])).toBe(undefined);
  });
  it('compares case-insensitively and answers with the configured spelling', () => {
    expect(matchLocale('EN-gb', ['en', 'cs'])).toBe('en');
    expect(matchLocale('en-gb', ['en-GB'])).toBe('en-GB');
    expect(matchLocale('EN', ['En'])).toBe('En');
  });
  it('reads the range as written as a prefix when the configured set is finer', () => {
    expect(matchLocale('en', ['en-GB', 'en-US'])).toBe('en-GB');
    expect(matchLocale('en-GB', ['en-GB-oed'])).toBe('en-GB-oed');

    // An exact hit always wins the level it is on, whatever the config order.
    expect(matchLocale('en', ['en-GB', 'en'])).toBe('en');
  });
  it('never substitutes a sibling for a locale it was not asked for', () => {
    // Widening runs on the range AS WRITTEN and never on a truncated one, so
    // no region or script is ever inferred from another.
    expect(matchLocale('en-AU', ['en-US'])).toBe(undefined);
    expect(matchLocale('pt-BR', ['pt-PT'])).toBe(undefined);
    expect(matchLocale('zh-Hant', ['zh-Hans'])).toBe(undefined);
  });
  it('exhausts the truncation chain before widening', () => {
    // RFC 4647 §3.4 names this case: the range `de-ch` may produce `de`, never
    // `de-CH-1996`. Widening can only turn a miss into a hit, never change
    // what plain lookup already answered.
    expect(matchLocale('de-CH', ['de', 'de-CH-1996'])).toBe('de');
    expect(matchLocale('zh-Hant', ['zh', 'zh-Hant-TW'])).toBe('zh');
  });
  it('never truncates to a bare singleton subtag', () => {
    // RFC 5646 §4.4.2: a one-character subtag introduces an extension or a
    // private-use sequence and never outlives it.
    expect(matchLocale('x-pig-latin', ['x-pig'])).toBe('x-pig');
    expect(matchLocale('x-pig-latin', ['x'])).toBe(undefined);
    expect(matchLocale('en-u-co-phonebk', ['en'])).toBe('en');
  });
  it('takes a preference list in its own order', () => {
    expect(matchLocale(['de', 'cs', 'en'], ['en', 'cs'])).toBe('cs');
    expect(matchLocale(['de-AT', 'en-GB'], ['cs', 'en'])).toBe('en');

    // Range-major: a base hit on the first preference beats an exact hit on a
    // later one, because the visitor asked for English first.
    expect(matchLocale('en, cs', ['cs', 'en-GB'])).toBe('en-GB');
  });
  it('honours q weights, including the spellings a header really carries', () => {
    expect(matchLocale('en;q=0.8, cs;q=0.9', ['en', 'cs'])).toBe('cs');
    expect(matchLocale('en;Q=0.8, cs;q=0.9', ['en', 'cs'])).toBe('cs');
    expect(matchLocale('en ; q=0.8, cs;q=0.9', ['en', 'cs'])).toBe('cs');
    expect(matchLocale('cs;q=0.9;foo=bar, en', ['en', 'cs'])).toBe('en');

    // A weight out of range is clamped, not dropped, so both stay preferences
    // and the field's own order decides.
    expect(matchLocale('en;q=5, cs;q=1', ['en', 'cs'])).toBe('en');
  });
  it('reads `q=0` as a refusal, beaten only by a more specific range', () => {
    expect(matchLocale('en;q=0, *', ['en', 'cs'])).toBe('cs');
    expect(matchLocale('*;q=0, en', ['en', 'cs'])).toBe('en');
    expect(matchLocale('*;q=0.1, en;q=0', ['en', 'cs'])).toBe('cs');
    expect(matchLocale('en;q=0, en-GB;q=0.9', ['en-GB'])).toBe('en-GB');
    expect(matchLocale('en;q=0, en-GB;q=0.9', ['en'])).toBe(undefined);
    expect(matchLocale('en;q=0', ['en', 'cs'])).toBe(undefined);
  });
  it('reads the wildcard as a preference of its own', () => {
    expect(matchLocale('*', ['cs', 'en'])).toBe('cs');

    // At equal weight a concrete range is consulted first; a stronger wildcard
    // is still the stronger preference.
    expect(matchLocale('en, *', ['cs', 'en'])).toBe('en');
    expect(matchLocale('*, en', ['cs', 'en'])).toBe('en');
    expect(matchLocale('cs;q=0.1, *', ['en', 'cs'])).toBe('en');
  });
  it('answers a miss rather than throwing on whatever arrives', () => {
    expect(matchLocale('', ['en'])).toBe(undefined);
    expect(matchLocale(null, ['en'])).toBe(undefined);
    expect(matchLocale(undefined, ['en'])).toBe(undefined);
    expect(matchLocale(42 as any, ['en'])).toBe(undefined);
    expect(matchLocale({} as any, ['en'])).toBe(undefined);

    // Read as a field value, never coerced into one: whatever arrives may
    // carry a `toString` of its own, and a render must not die on it.
    expect(matchLocale({ toString: () => { throw new Error('boom'); } } as any, ['en'])).toBe(undefined);
    expect(matchLocale([{ toString: () => { throw new Error('boom'); } }] as any, ['en'])).toBe(undefined);
    expect(matchLocale('en', [])).toBe(undefined);
    expect(matchLocale('en', null as any)).toBe(undefined);
    expect(matchLocale('en', [null, undefined, ''] as any)).toBe(undefined);
    expect(matchLocale('en', 'en' as any)).toBe(undefined);

    // A list is read member by member, so one unusable entry costs only itself.
    expect(matchLocale([null, 42, 'cs'] as any, ['en', 'cs'])).toBe('cs');
  });
  it('ignores what is not a language range and keeps the rest of the field', () => {
    expect(matchLocale(',,en,,', ['en'])).toBe('en');
    expect(matchLocale('en-, cs', ['en', 'cs'])).toBe('cs');
    expect(matchLocale('-en, cs', ['en', 'cs'])).toBe('cs');
    expect(matchLocale('en--US, cs', ['en', 'cs'])).toBe('cs');
    expect(matchLocale('en_US, cs', ['en', 'cs'])).toBe('cs');

    // An unreadable weight drops its own range: reading it as 1 would promote
    // junk to the strongest preference, and 0 would make it a refusal.
    expect(matchLocale('en;q=abc, cs', ['en', 'cs'])).toBe('cs');
    expect(matchLocale('en;q=0x10, cs', ['en', 'cs'])).toBe('cs');
    expect(matchLocale('en;q=, *', ['en', 'cs'])).toBe('en');
  });
  it('treats a prototype member name as an ordinary range', () => {
    // Neither side is ever used as an object key, so `toString` matches only a
    // locale that is actually configured.
    expect(matchLocale('toString', ['toString'])).toBe('toString');

    // Over the eight characters RFC 4647 §2.1 allows a subtag, so it is not a
    // range at all rather than a range that happens to miss.
    expect(matchLocale('constructor', ['constructor'])).toBe(undefined);
    expect(matchLocale('toString', ['en'])).toBe(undefined);
    expect(matchLocale('__proto__', ['en'])).toBe(undefined);
    expect(({} as any).polluted).toBe(undefined);
  });
  it('costs a bounded amount on a hostile field', () => {
    // Over the range cap, over the length cap, and a range that is all
    // separators — none of which may reach the matcher as work.
    expect(matchLocale(`${'x,'.repeat(5000)}cs`, ['cs'])).toBe(undefined);
    expect(matchLocale(`${'a'.repeat(100000)}, cs`, ['en', 'cs'])).toBe('cs');
    expect(matchLocale(`${'-'.repeat(100000)}, cs`, ['en', 'cs'])).toBe('cs');

    // Every subtag of this one is well formed, so only the length cap stands
    // between the truncation chain and a stack the size of the field.
    expect(matchLocale(`en-${'ab-'.repeat(30000)}gb, cs`, ['en', 'cs'])).toBe('cs');
  });
  it('narrows its result to the locales it was given', () => {
    expectTypeOf(matchLocale('en-GB', ['en', 'cs'])).toEqualTypeOf<'en' | 'cs' | undefined>();
    expectTypeOf(matchLocale('en-GB', ['en', 'cs'] as const)).toEqualTypeOf<'en' | 'cs' | undefined>();

    // A list whose type has already widened cannot narrow back.
    const locales: string[] = ['en', 'cs'];

    expectTypeOf(matchLocale('en-GB', locales)).toEqualTypeOf<string | undefined>();
  });
});

describe('textDirection', () => {
  it.each([
    'ar', 'ar-EG', 'ar-EG-u-nu-latn', 'he', 'fa', 'ur', 'ps', 'ckb', 'sd', 'ug', 'ks', 'dv', 'yi', 'syr', 'nqo', 'rhg',
    'az-Arab', 'pa-Arab', 'ms-Arab', 'ff-Adlm', 'ur-Aran', 'prs-Arab', 'ku-Arab', 'pa-PK', 'az-IR', 'uz-AF',
  ])('reads %s as right to left', (tag) => {
    expect(textDirection(tag)).toBe('rtl');
  });

  it.each(['en', 'en-GB', 'cs', 'uz', 'az', 'pa', 'ku', 'ja', 'zh-Hant', 'sr-Latn', 'az-Latn', 'pa-Guru', 'ff'])('reads %s as left to right', (tag) => {
    expect(textDirection(tag)).toBe('ltr');
  });

  it('lets a script the tag spells win over the language', () => {
    expect(textDirection('he-Latn')).toBe('ltr');
    expect(textDirection('en-Arab')).toBe('rtl');
  });

  it('knows the scripts Unicode writes right to left', () => {
    ['Adlm', 'Arab', 'Aran', 'Hebr', 'Mend', 'Nkoo', 'Rohg', 'Syrc', 'Syrj', 'Thaa', 'Yezi'].forEach((script) => {
      expect(textDirection(`und-${script}`), script).toBe('rtl');
    });
  });

  it('reads no direction the engine reports', () => {
    const saved = (['getTextInfo', 'textInfo'] as const).map((key) => [key, Object.getOwnPropertyDescriptor(Intl.Locale.prototype, key)] as const);
    const wrong = { direction: 'ltr' };

    // What JavaScriptCore answers for `dv` and `az-Arab`.
    Object.defineProperties(Intl.Locale.prototype, {
      getTextInfo: { configurable: true, value: () => wrong },
      textInfo: { configurable: true, get: () => wrong },
    });

    try {
      expect(textDirection('dv')).toBe('rtl');
      expect(textDirection('az-Arab')).toBe('rtl');
    } finally {
      saved.forEach(([key, descriptor]) => {
        Reflect.deleteProperty(Intl.Locale.prototype, key);
        if (descriptor) Object.defineProperty(Intl.Locale.prototype, key, descriptor);
      });
    }
  });

  it('is left to right for a tag `Intl.Locale` rejects, and for no locale', () => {
    ['', 'not a tag', 'en_US', 'x'].forEach((tag) => { expect(textDirection(tag), tag).toBe('ltr'); });
    expect(textDirection(undefined)).toBe('ltr');
    expect(textDirection(42 as any)).toBe('ltr');
  });

  it('types its result for a `dir` attribute', () => {
    expectTypeOf(textDirection).parameter(0).toEqualTypeOf<string | undefined>();
    expectTypeOf(textDirection('ar')).toEqualTypeOf<'ltr' | 'rtl'>();
  });
});
