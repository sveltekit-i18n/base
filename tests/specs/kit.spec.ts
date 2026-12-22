// @vitest-environment happy-dom
import * as devalue from 'devalue';
import { flushSync, mount, unmount } from 'svelte';
import { beforeEach, describe, expect, expectTypeOf, it, onTestFinished, vi } from 'vitest';

import { BROWSER } from '#kit-env';

import { I18n } from '../../src/index.js';
import { defineI18n } from '../../src/kit/define.svelte.js';
import { localeDomains } from '../../src/kit/domains.js';
import * as server from '../../src/kit/backend.js';
import type { Shared } from '../../src/kit/internal.js';
import { translatePathnames } from '../../src/kit/pathnames.js';
import * as stub from '../../src/kit/backend.browser.js';
import type { Kit } from '../../src/kit/types.js';
import { sanitizeLocales } from '../../src/utils.js';
import Layout from '../components/Layout.svelte';
import Outside from '../components/Outside.svelte';
import { effectsRun } from '../utils/effect.svelte.js';
import type * as SvelteKit3 from '../utils/kit3.js';
import { cell, deep } from '../utils/state.svelte.js';

const valueParser = { parse: (text: any, _params: any, _locale: any, key: string) => (text === undefined ? key : String(text)) };

const setup = (extra: Record<string, any> = {}, options: Kit.Options = {}) => {
  const calls: string[] = [];
  const errors: string[] = [];
  const warnings: string[] = [];

  const loader = (locale: string, namespace: string, routes?: string[]) => ({
    locale,
    namespace,
    routes,
    loader: ({ route }: { route: string }) => {
      calls.push(`${locale}:${namespace}:${route}`);

      return Promise.resolve({ greeting: `${namespace} ${locale}` });
    },
  });

  const config = {
    parser: valueParser,
    log: {
      level: 'warn' as const,
      logger: { error: (message: string) => { errors.push(message); }, warn: (message: string) => { warnings.push(message); }, debug: () => {} },
    },
    loaders: [loader('en', 'common'), loader('cs', 'common'), loader('en', 'about', ['/about']), loader('cs', 'about', ['/about'])],
    ...extra,
  };

  return { ...(defineI18n(config, options) as unknown as Kit.T<any>), calls, errors, warnings };
};

const url = (path: string) => new URL(`https://x.test${path}`);

type EventOptions = { lang?: string; isDataRequest?: boolean; cookie?: string; id?: string | null; params?: Record<string, string> };

const serverEvent = (path: string, { lang = 'cs', isDataRequest = false, cookie, id = path, params = {} }: EventOptions = {}) => ({
  url: url(path),
  params,
  route: { id },
  isDataRequest,
  cookies: { get: (name: string) => (name === 'lang' ? cookie : undefined) },
  request: new Request(`https://x.test${path}`, { headers: { 'accept-language': lang } }),
});

const universalEvent = (path: string, data: Record<string, any> | null, params: Record<string, string> = {}) => ({
  url: url(path), params, route: { id: path }, data,
});

// What SvelteKit does to server data between the server and the browser.
const wire = <T>(value: T): T => devalue.parse(devalue.stringify(value)) as T;

const html = async ({ handle }: Pick<Kit.T, 'handle'>, event: ReturnType<typeof serverEvent>, template = '<html lang="%lang%">') => {
  let out = '';

  await handle({
    event,
    resolve: (_event, options) => {
      out = options?.transformPageChunk?.({ html: template, done: true }) ?? '';

      return new Response(out);
    },
  });

  return out;
};

describe('/kit', () => {
  it('runs effects exactly in the client compile, where #kit-env is true', ({ task }) => {
    expect(effectsRun).toBe(task.file.projectName === 'client');
    expect(BROWSER).toBe(task.file.projectName === 'client');
  });

  it('ships a browser stub with the server half\'s exports, which throws', () => {
    expect(Object.keys(stub)).toEqual(Object.keys(server));

    const half = stub.serverHalf({} as Shared);

    expect(() => half.handle({} as any)).toThrow('run on the server only');
    expect(() => half.load({} as any)).toThrow('run on the server only');
    expect(() => half.take({})).toThrow('run on the server only');
  });

  it('throws a named error from use() without the pass of load', () => {
    const { use } = setup();

    expect(() => use(() => ({}))).toThrow('`use()` found no data from `load`');
  });

  it('skips a loader it cannot read, as the instance does', async () => {
    const { load, errors } = setup({
      loaders: [
        { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
        { locale: 'cs', namespace: 'page', loader: () => Promise.resolve({}), get cache() { throw new Error('unreadable'); } },
      ],
    });
    const { i18n } = await load(universalEvent('/', null));

    expect(i18n.t('common.greeting')).toBe('common cs');
    expect(errors).toContain('[i18n]: Skipping a loader that cannot be read.');
  });

  it('hands the core the pathname SvelteKit routes on, spelled as a URL spells it', async () => {
    const routed = async (path: string) => {
      const { load, calls } = setup();
      const { i18n } = await load(universalEvent(path, null));

      return { route: i18n.snapshot({ records: true }).route, calls: calls.map((call) => call.slice(call.indexOf(':') + 1)) };
    };

    for (const path of ['/a%62out', '/%61bou%74', '/abou%74']) {
      expect(await routed(path)).toEqual({ route: '/about', calls: ['common:/about', 'about:/about'] });
    }

    // What the URL standard escapes in a path stays escaped, in upper case;
    // what decodeURI keeps (`%25`, the reserved escapes) stays as it arrived;
    // a malformed escape leaves the pathname alone.
    expect((await routed('/caf%c3%a9')).route).toBe('/caf%C3%A9');
    expect((await routed('/café')).route).toBe('/caf%C3%A9');
    expect((await routed('/a%20b%7Cc')).route).toBe('/a%20b|c');
    expect((await routed('/a%5Eb')).route).toBe('/a%5Eb');
    expect((await routed('/a^b')).route).toBe('/a%5Eb');
    expect((await routed('/a%5Cb%3f%2f')).route).toBe('/a\\b%3f%2f');
    expect((await routed('/a%2Fb/100%25')).route).toBe('/a%2Fb/100%25');
    expect((await routed('/x/%E0%A4%A')).route).toBe('/x/%E0%A4%A');
  });

  it('types its hook and load for SvelteKit 3, whose matchers parse params', () => {
    const { handle, load } = defineI18n({ parser: valueParser });

    expectTypeOf(handle).toExtend<SvelteKit3.Handle>();
    // A wrapper calls it; the server's data it keeps shows the generic
    // overload took the event, which an assignment to `Load` would not.
    expectTypeOf((event: SvelteKit3.ServerLoadEvent) => load(event)).returns.resolves.toEqualTypeOf<{ i18n: Kit.Payload }>();
    expectTypeOf((event: SvelteKit3.LoadEvent & { data: { user: number } }) => load(event)).returns.resolves.toHaveProperty('user');
  });

  it('keeps compiling SvelteKit 2 code that implements a member against string params', async () => {
    const event = serverEvent('/', { params: { lang: 'CS' } });
    // A member implemented by hand, typed by context or by the default event.
    const contextual: Kit.T['handle'] = async ({ event: { params } }) => new Response(params.lang?.toLowerCase());
    const annotated = async ({ event: { params } }: { event: Kit.RequestEvent; resolve: Kit.Resolve }) => new Response(params.lang?.toLowerCase());
    const overridden: Kit.T = { ...defineI18n({ parser: valueParser }), handle: annotated };
    const options: Kit.Options = { preferredLocale: ({ params }) => params.lang?.toLowerCase() };

    for (const handle of [contextual, overridden.handle]) expect(await (await handle({ event, resolve: () => new Response() })).text()).toBe('cs');
    expect(options.preferredLocale?.(event)).toBe('cs');
  });

  describe.skipIf(BROWSER)('server half', () => {
    it('fills %lang% from Accept-Language, then from preferredLocale', async () => {
      expect(await html(setup(), serverEvent('/', { lang: 'cs,en;q=0.5' }))).toBe('<html lang="cs">');
      expect(await html(setup({}, { preferredLocale: (event) => event.cookies?.get('lang') }), serverEvent('/', { cookie: 'en' }))).toBe('<html lang="en">');
      expect(await html(setup(), serverEvent('/', { lang: 'fr' }))).toBe('<html lang="en">');
      expect(await html(setup({ loaders: [] }), serverEvent('/', { lang: 'fr' }))).toBe('<html lang="">');
    });

    it('fills %dir% from the same negotiation', async () => {
      const template = '<html lang="%lang%" dir="%dir%">';
      const arabic = setup({ translations: { ar: { 'common.greeting': 'Marhaban' } } });

      expect(await html(arabic, serverEvent('/', { lang: 'ar-EG,en;q=0.5' }), template)).toBe('<html lang="ar" dir="rtl">');
      expect(await html(setup(), serverEvent('/', { lang: 'cs' }), template)).toBe('<html lang="cs" dir="ltr">');
      expect(await html(setup({ loaders: [] }), serverEvent('/', { lang: 'fr' }), template)).toBe('<html lang="" dir="ltr">');
      expect(await html(arabic, serverEvent('/', { lang: 'ar' }), '<html dir="%dir%">')).toBe('<html dir="rtl">');
    });

    it('negotiates once for both placeholders', async () => {
      const preferredLocale = vi.fn(() => 'en');

      expect(await html(setup({}, { preferredLocale }), serverEvent('/'), '<html lang="%lang%" dir="%dir%">')).toBe('<html lang="en" dir="ltr">');
      expect(preferredLocale).toHaveBeenCalledTimes(1);
    });

    it('fills the <html> start tag only, every placeholder there', async () => {
      const template = (tag: string) => `<!doctype html><!-- %lang% -->${tag}<head><title>%lang% %dir%</title><meta content="%lang%"></head><body><p dir="%dir%">%lang%</p></body></html>`;

      expect(await html(setup(), serverEvent('/'), template('<html lang="%lang%" dir="%dir%" data-x="%lang%">')))
        .toBe(template('<html lang="cs" dir="ltr" data-x="cs">'));
      expect(await html(setup(), serverEvent('/'), template('<HTML LANG="%lang%">'))).toBe(template('<HTML LANG="cs">'));
      expect(await html(setup(), serverEvent('/'), template('<html>'))).toBe(template('<html>'));
    });

    it('fills the first chunk only, and leaves a page without an <html> tag alone', async () => {
      const chunks = ['<head><title>%lang%</title></head>', '<html lang="%lang%">'];
      const out: string[] = [];

      await setup().handle({
        event: serverEvent('/'),
        resolve: (_event, options) => {
          chunks.forEach((html, index) => { out.push(options?.transformPageChunk?.({ html, done: index === chunks.length - 1 }) ?? ''); });

          return new Response(out.join(''));
        },
      });

      expect(out).toEqual(chunks);
      expect(await html(setup(), serverEvent('/'), '<htmlx lang="%lang%"><html lang="%lang%"')).toBe('<htmlx lang="%lang%"><html lang="%lang%"');
    });

    it('negotiates in handle only for a chunk that asks for %lang%', async () => {
      const preferredLocale = vi.fn(() => 'en');
      const { handle } = setup({}, { preferredLocale });

      await handle({
        event: serverEvent('/'),
        resolve: (_event, options) => new Response(options?.transformPageChunk?.({ html: '<body>', done: true })),
      });
      expect(preferredLocale).not.toHaveBeenCalled();
    });

    it('skips a preferred locale nothing serves', async () => {
      const { load } = setup({}, { preferredLocale: () => 'fr' });

      expect((await load(serverEvent('/', { isDataRequest: true }))).i18n.locale).toBe('cs');
    });

    it('logs a throwing preferredLocale once and negotiates without it', async () => {
      const { load, errors } = setup({}, { preferredLocale: () => { throw new Error('cookie'); } });

      expect((await load(serverEvent('/', { isDataRequest: true }))).i18n.locale).toBe('cs');
      expect((await load(serverEvent('/', { isDataRequest: true }))).i18n.locale).toBe('cs');
      expect(errors).toEqual(['[i18n]: `preferredLocale` failed. Negotiating without it.']);
    });

    it('marks a page render whose locale preferredLocale gave', async () => {
      const { load } = setup({}, { preferredLocale: (event) => event.params.lang });
      const page = await load(serverEvent('/cs/about', { lang: 'en', params: { lang: 'cs' } }));

      expect(page.i18n.locale).toBe('cs');
      expect(page.i18n.preferred).toBe(true);
      expect(wire(page).i18n.preferred).toBe(true);
    });

    it('marks a page render whose locale a defaultLocale map gave for what preferredLocale answered', async () => {
      const loaders = ['en', 'cs'].map((locale) => ({ locale, namespace: 'common', loader: async () => ({}) }));
      const { load } = setup({ loaders, defaultLocale: { sk: 'cs', '*': 'en' } }, { preferredLocale: (event) => event.params.lang });
      const page = await load(serverEvent('/sk/about', { lang: 'en', params: { lang: 'sk' } }));

      expect(page.i18n).toMatchObject({ locale: 'cs', preferred: true });

      const other = await load(serverEvent('/fr/about', { lang: 'sk', params: { lang: 'fr' } }));

      expect(other.i18n.locale).toBe('cs');
      expect(other.i18n.preferred).toBeUndefined();
    });

    it('marks no payload whose locale preferredLocale did not give, nor a data request', async () => {
      const unmarked = async (options: Kit.Options, extra: Record<string, any> = {}, event = serverEvent('/', { lang: 'fr' })) => {
        const page = await setup(extra, options).load(event);

        expect(page.i18n).not.toHaveProperty('preferred');

        return page.i18n.locale;
      };

      expect(await unmarked({}, {}, serverEvent('/', { lang: 'cs' }))).toBe('cs');
      expect(await unmarked({ preferredLocale: () => 'fr' })).toBe('en');
      expect(await unmarked({ preferredLocale: () => undefined }, { initLocale: 'en' })).toBe('en');
      expect(await unmarked({ preferredLocale: () => null }, { fallbackLocale: 'en' })).toBe('en');
      expect(await unmarked({ preferredLocale: () => 'de' }, {}, serverEvent('/', { lang: 'cs' }))).toBe('cs');
      expect(await unmarked({ preferredLocale: () => { throw new Error('cookie'); } }, {}, serverEvent('/', { lang: 'cs' }))).toBe('cs');

      // A prerendered page reads no search params: SvelteKit's getter throws.
      const { load, errors } = setup({ initLocale: 'en' }, { preferredLocale: (event) => event.url.searchParams.get('lang') });

      for (let i = 0; i < 2; i += 1) {
        const event = serverEvent('/', { lang: 'fr' });

        Object.defineProperty(event.url, 'searchParams', { get: () => { throw new Error('Cannot access url.searchParams on a page with prerendering enabled'); } });

        const page = await load(event);

        expect(page.i18n.locale).toBe('en');
        expect(page.i18n).not.toHaveProperty('preferred');
      }

      expect(errors).toEqual(['[i18n]: `preferredLocale` failed. Negotiating without it.']);

      const preferred = setup({}, { preferredLocale: (event) => event.params.lang });

      expect(await preferred.load(serverEvent('/cs/', { isDataRequest: true, params: { lang: 'cs' } }))).toEqual({ i18n: { locale: 'cs', route: '/cs/' } });
    });

    it('marks a region of a locale, and a value a custom sanitizeLocales matches', async () => {
      const region = await setup({}, { preferredLocale: () => 'en-GB' }).load(serverEvent('/'));

      expect(region.i18n).toMatchObject({ locale: 'en', preferred: true });

      const custom = await setup({ sanitizeLocales: (locale: string) => locale.toLowerCase() }, { preferredLocale: () => 'EN' }).load(serverEvent('/'));

      expect(custom.i18n).toMatchObject({ locale: 'en', preferred: true });
    });

    it('sends the tables on a page render only, and reads url first', async () => {
      const { load, calls } = setup();
      const page = await load(serverEvent('/about'));

      expect(wire(page)).toEqual(page);
      expect(page.i18n.locale).toBe('cs');
      expect(page.i18n.translations?.cs).toMatchObject({ about: { greeting: 'about cs' } });
      expect(calls).toEqual(['cs:common:/about', 'cs:about:/about']);

      const event = serverEvent('/about', { isDataRequest: true });
      const read = vi.spyOn(event.url, 'pathname', 'get');

      expect(await load(event)).toEqual({ i18n: { locale: 'cs', route: '/about' } });
      expect(read).toHaveBeenCalled();
      expect(calls).toHaveLength(2);
    });

    it('builds an instance per request, so concurrent requests keep their locales', async () => {
      const { load } = setup();
      const [cs, en] = await Promise.all([load(serverEvent('/', { lang: 'cs' })), load(serverEvent('/', { lang: 'en' }))]);

      expect(cs.i18n.locale).toBe('cs');
      expect(en.i18n.locale).toBe('en');
      expect(Object.keys(cs.i18n.translations ?? {})).toEqual(['cs']);
    });

    it('starts no initLocale load of its own, and falls back to initLocale, then fallbackLocale', async () => {
      const init = setup({ initLocale: 'en' });

      expect((await init.load(serverEvent('/', { lang: 'fr' }))).i18n.locale).toBe('en');
      expect(init.calls).toEqual(['en:common:/']);

      const fallback = setup({ fallbackLocale: 'en' });

      expect((await fallback.load(serverEvent('/', { lang: 'fr', isDataRequest: true }))).i18n.locale).toBe('en');

      const both = setup({ initLocale: 'cs', fallbackLocale: 'en' });

      expect((await both.load(serverEvent('/', { lang: 'fr', isDataRequest: true }))).i18n.locale).toBe('cs');
      expect((await init.load(serverEvent('/', { lang: 'cs', isDataRequest: true }))).i18n.locale).toBe('cs');
    });

    it('reports a stated initLocale once per config, not per request, and not for a config without it', async () => {
      const deprecated = (warnings: string[]) => warnings.filter((message) => message.includes("'initLocale' is deprecated"));
      const init = setup({ initLocale: 'en' });

      expect(deprecated(init.warnings)).toEqual([]);

      await init.load(serverEvent('/', { lang: 'fr' }));
      await init.load(serverEvent('/', { lang: 'cs' }));
      await init.load(serverEvent('/', { lang: 'en', isDataRequest: true }));

      expect(deprecated(init.warnings)).toHaveLength(1);

      const stated = setup({ defaultLocale: 'en' });

      await stated.load(serverEvent('/', { lang: 'fr' }));

      expect(deprecated(stated.warnings)).toEqual([]);
    });

    it('falls back to defaultLocale alone where the config states it, and loads nothing for it otherwise', async () => {
      const stated = setup({ defaultLocale: 'en', initLocale: 'cs', fallbackLocale: 'cs' });

      expect((await stated.load(serverEvent('/', { lang: 'fr' }))).i18n.locale).toBe('en');
      expect((await stated.load(serverEvent('/', { lang: 'cs', isDataRequest: true }))).i18n.locale).toBe('cs');

      const alone = setup({ defaultLocale: 'en' });

      expect((await alone.load(serverEvent('/', { lang: 'cs' }))).i18n.locale).toBe('cs');
      expect(alone.calls).toEqual(['cs:common:/']);

      const unserved = setup({ defaultLocale: 'fr', fallbackLocale: 'en', loaders: ['cs', 'en'].map((locale) => ({ locale, namespace: 'common', loader: async () => ({}) })) });

      expect((await unserved.load(serverEvent('/', { lang: 'de', isDataRequest: true }))).i18n.locale).toBe('cs');
    });

    it('selects by a defaultLocale map for what the visitor asks for, then by `*`', async () => {
      const loaders = ['en', 'cs', 'de'].map((locale) => ({ locale, namespace: 'common', loader: async () => ({}) }));
      const config = { loaders, defaultLocale: { sk: ['sk', 'cs'], uk: 'pl', '*': 'de' }, fallbackLocale: 'en' };
      const locale = async (lang: string, cookie?: string) => (await setup(config, { preferredLocale: (event) => event.cookies?.get('lang') }).load(serverEvent('/', { lang, cookie, isDataRequest: true }))).i18n.locale;

      expect(await locale('sk-SK,sk;q=0.9')).toBe('cs');
      expect(await locale('fr,sk;q=0.5')).toBe('cs');
      // The visitor's own order of preference decides between a locale served
      // and one the map selects.
      expect(await locale('sk,en;q=0.5')).toBe('cs');
      expect(await locale('en,sk;q=0.5')).toBe('en');
      expect(await locale('sk;q=0.5,en')).toBe('en');
      // What `preferredLocale` answers comes before the header, through the map too.
      expect(await locale('en', 'sk')).toBe('cs');
      expect(await locale('fr', 'sk')).toBe('cs');
      // `uk` lists nothing served.
      expect(await locale('uk')).toBe('de');
      expect(await locale('fr')).toBe('de');

      const partial = setup({ loaders, defaultLocale: { sk: 'cs' }, initLocale: 'de', fallbackLocale: 'de' });

      expect((await partial.load(serverEvent('/', { lang: 'fr', isDataRequest: true }))).i18n.locale).toBe('en');
    });

    it('reads a defaultLocale map for what preferredLocale answers as for the header', async () => {
      const loaders = ['en', 'cs', 'pt-PT'].map((locale) => ({ locale, namespace: 'common', loader: async () => ({}) }));
      const config = { loaders, defaultLocale: { pt: 'cs', sk: 'cs', '*': 'en' } };
      const locale = async (lang: string, cookie?: string) => (await setup(config, { preferredLocale: (event) => event.cookies?.get('lang') }).load(serverEvent('/', { lang, cookie, isDataRequest: true }))).i18n.locale;

      // A key that spells the range comes before a locale served it only matches by range.
      expect([await locale('pt'), await locale('en', 'pt')]).toEqual(['cs', 'cs']);
      expect([await locale('pt-PT'), await locale('en', 'pt-PT')]).toEqual(['pt-PT', 'pt-PT']);
      // The order of preference of what `preferredLocale` answers decides, as the header's does.
      expect([await locale('en,sk;q=0.5'), await locale('pt-PT', 'en, sk;q=0.5')]).toEqual(['en', 'en']);
      expect([await locale('sk,en;q=0.5'), await locale('pt-PT', 'sk, en;q=0.5')]).toEqual(['cs', 'cs']);
    });

    it('reads no defaultLocale key for a visitor who refused the locale it selects', async () => {
      const loaders = ['en', 'cs', 'cs-CZ'].map((locale) => ({ locale, namespace: 'common', loader: async () => ({}) }));
      const locale = async (defaultLocale: Record<string, string | string[]>, lang: string, cookie?: string) => (await setup({ loaders, defaultLocale }, { preferredLocale: (event) => event.cookies?.get('lang') }).load(serverEvent('/', { lang, cookie, isDataRequest: true }))).i18n.locale;
      const map = { sk: 'cs', '*': 'en' };

      // `*` reaches no key around a refusal: neither served locale is wanted, so `'*'` answers.
      expect(await locale(map, 'en;q=0, cs;q=0, *')).toBe('en');
      expect(await locale(map, 'sk, cs;q=0, en;q=0.5')).toBe('en');
      expect(await locale(map, 'sk, cs;q=0')).toBe('en');
      expect(await locale(map, 'sk, *;q=0')).toBe('en');
      // What `preferredLocale` answers is read the same way.
      expect(await locale(map, 'cs', 'sk, cs;q=0, en;q=0.5')).toBe('en');
      // A refusal of another locale, or one a finer range of the request overrides, keeps no key out.
      expect(await locale(map, 'sk, en;q=0')).toBe('cs');
      expect(await locale({ sk: 'cs-CZ', '*': 'en' }, 'sk, cs;q=0, cs-CZ;q=0.5')).toBe('cs-CZ');
      expect(await locale({ sk: 'cs-CZ', '*': 'en' }, 'sk, cs;q=0')).toBe('en');
      // The refusal is read apart from case, and for a key reached by range.
      expect(await locale({ sk: 'cs-CZ', '*': 'en' }, 'sk, CS-cz;q=0')).toBe('en');
      expect(await locale(map, 'sk-SK, cs;q=0')).toBe('en');
      // A key selects the first locale it lists that the visitor did not refuse.
      expect(await locale({ sk: ['cs', 'cs-CZ', 'en'], '*': 'en' }, 'sk, cs;q=0, cs-CZ;q=0.5')).toBe('cs-CZ');
      expect(await locale({ sk: ['cs', 'cs-CZ'], '*': 'en' }, 'sk, cs-CZ;q=0')).toBe('cs');
      expect(await locale({ sk: ['cs', 'en'] }, 'sk, cs;q=0')).toBe('en');
      // Without `'*'`, the first locale served answers once no key does.
      expect(await locale({ sk: 'cs' }, 'sk, cs;q=0')).toBe('en');
      expect(await locale({ toString: 'cs', '*': 'en' }, 'tostring, cs;q=0')).toBe('en');
      // A key that is left out leaves its range to the next candidate.
      expect(await locale({ 'sk-SK': 'cs', sk: 'en' }, 'sk-SK, cs;q=0')).toBe('en');
      expect(await locale({ cs: 'en' }, 'cs-CZ;q=0.5, cs, en;q=0')).toBe('cs');

      // What `sanitizeLocales` makes of the locales is what a refusal is read against.
      const shouting = setup({ loaders, defaultLocale: map, sanitizeLocales: (candidate: string) => candidate.toUpperCase() });

      expect((await shouting.load(serverEvent('/', { lang: 'sk, cs;q=0', isDataRequest: true }))).i18n.locale).toBe('EN');
    });

    it('passes over a default the visitor refused while another locale stands', async () => {
      const loaders = ['en', 'cs', 'de'].map((locale) => ({ locale, namespace: 'common', loader: async () => ({}) }));
      const answer = async (config: Record<string, any>, lang: string | undefined, cookie?: string) => {
        const { locale, preferred } = (await setup({ loaders, ...config }, { preferredLocale: (event) => event.cookies?.get('lang') }).load(serverEvent('/', { lang, cookie }))).i18n;

        return [locale, preferred];
      };

      // `defaultLocale`, a locale or the `'*'` entry of a map: the next one it lists, then the first one served.
      expect(await answer({ defaultLocale: 'cs' }, 'cs;q=0, fr')).toEqual(['en', undefined]);
      expect(await answer({ defaultLocale: { '*': ['cs', 'de'] } }, 'fr, cs;q=0')).toEqual(['de', undefined]);
      expect(await answer({ defaultLocale: { '*': ['cs', 'de'] } }, 'fr, cs;q=0, de;q=0')).toEqual(['en', undefined]);
      expect(await answer({ defaultLocale: { sk: 'cs', '*': 'cs' } }, 'sk, cs;q=0')).toEqual(['en', undefined]);
      // `initLocale`, `fallbackLocale` and the first locale served.
      expect(await answer({ initLocale: 'cs', fallbackLocale: 'de' }, 'cs;q=0')).toEqual(['de', undefined]);
      expect(await answer({ initLocale: 'cs', fallbackLocale: 'de' }, 'cs;q=0, de;q=0')).toEqual(['en', undefined]);
      expect(await answer({ fallbackLocale: { '*': ['cs', 'de'] } }, 'CS;q=0')).toEqual(['de', undefined]);
      expect(await answer({}, 'en;q=0, fr')).toEqual(['cs', undefined]);
      expect(await answer({}, 'en-US;q=0')).toEqual(['en', undefined]);
      // A refusal in what `preferredLocale` answers counts as the header's does.
      expect(await answer({ defaultLocale: 'cs' }, 'fr', 'cs;q=0')).toEqual(['en', undefined]);
      expect(await answer({ defaultLocale: 'cs' }, 'cs;q=0', 'en;q=0')).toEqual(['de', undefined]);
      // A refusal in one source keeps the other source's `*` and keys from the locale, not a range the other names.
      expect(await answer({}, '*', 'en;q=0')).toEqual(['cs', undefined]);
      expect(await answer({}, 'en;q=0', '*')).toEqual(['cs', true]);
      expect(await answer({ defaultLocale: { sk: 'cs' } }, '*', 'en;q=0')).toEqual(['cs', undefined]);
      expect(await answer({ defaultLocale: { sk: 'cs' } }, 'en;q=0', '*')).toEqual(['cs', true]);
      expect(await answer({ defaultLocale: { sk: 'cs', '*': 'en' } }, 'sk', 'cs;q=0')).toEqual(['en', undefined]);
      expect(await answer({ defaultLocale: { sk: 'cs', '*': 'en' } }, 'cs;q=0', 'sk')).toEqual(['en', undefined]);
      expect(await answer({}, 'cs, de;q=0.5', 'cs;q=0')).toEqual(['cs', undefined]);
      expect(await answer({}, 'en, cs;q=0', 'cs')).toEqual(['cs', true]);
      expect(await answer({ defaultLocale: 'de' }, 'cs;q=0', 'cs')).toEqual(['cs', true]);
      expect(await answer({}, 'en;q=0, cs;q=0, de;q=0', 'cs')).toEqual(['cs', true]);
      expect(await answer({}, 'cs', 'en;q=0, cs;q=0, de;q=0')).toEqual(['cs', undefined]);
      // A finer range of positive weight in the refusing source lifts the refusal for the other one too.
      const finer = [...loaders, { locale: 'cs-CZ', namespace: 'common', loader: async () => ({}) }];

      expect(await answer({ loaders: finer, defaultLocale: { sk: ['cs-CZ', 'en'] } }, 'cs;q=0, cs-CZ;q=0.5', 'sk')).toEqual(['cs-CZ', true]);
      expect(await answer({ loaders: finer }, 'en;q=0, cs;q=0, de;q=0, cs-CZ', '*')).toEqual(['cs-CZ', true]);
      // A range the other source names reaches a locale by prefix too.
      expect(await answer({ loaders: finer, defaultLocale: 'cs' }, 'en;q=0, fr', 'en-GB')).toEqual(['en', true]);
      // A visitor who refused every locale served gets the default, as one who refused none does.
      expect(await answer({ defaultLocale: 'cs' }, 'en;q=0, cs;q=0, de;q=0')).toEqual(['cs', undefined]);
      expect(await answer({ defaultLocale: 'cs' }, 'fr, *;q=0')).toEqual(['cs', undefined]);
      expect(await answer({}, '*;q=0')).toEqual(['en', undefined]);
      expect(await answer({ defaultLocale: 'cs' }, 'fr')).toEqual(['cs', undefined]);
      expect(await answer({ defaultLocale: 'cs' }, undefined)).toEqual(['cs', undefined]);

      // What `sanitizeLocales` makes of the locales is what a refusal is read against.
      expect(await answer({ defaultLocale: 'cs', sanitizeLocales: (candidate: string) => candidate.toUpperCase() }, 'cs;q=0')).toEqual(['EN', undefined]);
    });

    it('reads the locales a defaultLocale lists as spelled, and its keys by range, prototype names included', async () => {
      const loaders = (...locales: string[]) => locales.map((locale) => ({ locale, namespace: 'common', loader: async () => ({}) }));
      const locale = async (config: Record<string, any>, lang: string, cookie?: string) => (await setup(config, { preferredLocale: (event) => event.cookies?.get('lang') }).load(serverEvent('/', { lang, cookie, isDataRequest: true }))).i18n.locale;

      // `en` is not served as spelled, as `new I18n(config)` reads it.
      expect(await locale({ loaders: loaders('cs', 'en-US'), defaultLocale: 'en' }, 'de')).toBe('cs');
      expect(await locale({ loaders: loaders('cs', 'en-US'), defaultLocale: { sk: 'en', '*': ['en', 'en-US'] } }, 'sk')).toBe('en-US');
      // A key finer than the range the visitor sent.
      expect(await locale({ loaders: loaders('en', 'cs'), defaultLocale: { 'sk-SK': 'cs' } }, 'sk')).toBe('cs');

      // A key that lists nothing served is passed over, as the core does.
      const coarser = { loaders: loaders('en', 'cs'), defaultLocale: { 'sk-SK': 'pl', sk: 'cs', '*': 'en' } };
      const core = new I18n({ parser: valueParser, ...coarser });

      await core.loadTranslations('sk-SK', '/');
      expect([await locale(coarser, 'sk-SK'), core.locale]).toEqual(['cs', 'cs']);

      const sanitizeLocales = (value: string) => value.replace('_', '-');

      expect(await locale({ sanitizeLocales, loaders: loaders('en_US', 'cs_CZ'), defaultLocale: { sk_SK: ['pl_PL', 'cs_CZ'] } }, 'sk-SK')).toBe('cs-CZ');

      // Kept as spelled, a prototype name is a key like any other, and no
      // inherited member where the map lacks it.
      const kept = { sanitizeLocales: (value: string) => value, loaders: loaders('en', 'cs') };
      const named = { ...kept, defaultLocale: JSON.parse('{ "__proto__": "cs", "valueOf": "cs", "*": "en" }') as Record<string, string> };

      expect(await locale(named, 'fr', 'toString')).toBe('en');
      expect(await locale(named, 'fr', 'valueOf')).toBe('cs');
      expect(await locale({ ...kept, defaultLocale: { sk: 'cs' } }, 'fr', 'valueOf')).toBe('en');
    });

    it('reads a fallbackLocale map: the tables of the locale\'s list on a page render, and `*` as the default without defaultLocale', async () => {
      const loaders = ['en', 'cs', 'sk', 'de'].map((locale) => ({ locale, namespace: 'common', loader: async () => ({ greeting: locale }) }));
      const config = { loaders, fallbackLocale: { SK: ['cs', 'en'], '*': ['pl', 'cs'] } };

      const page = await setup(config).load(serverEvent('/', { lang: 'sk' }));

      expect(page.i18n.locale).toBe('sk');
      expect(Object.keys(page.i18n.translations ?? {}).sort()).toEqual(['cs', 'en', 'sk']);
      expect((await setup(config).load(serverEvent('/', { lang: 'fr', isDataRequest: true }))).i18n.locale).toBe('cs');
      expect((await setup({ ...config, defaultLocale: 'de' }).load(serverEvent('/', { lang: 'fr', isDataRequest: true }))).i18n.locale).toBe('de');
    });

    it('sanitizes initLocale and fallbackLocale as the config\'s locales are', async () => {
      const loaders = (...locales: string[]) => locales.map((locale) => ({ locale, namespace: 'common', loader: async () => ({ greeting: locale }) }));

      const alias = setup({ initLocale: 'iw', loaders: loaders('iw', 'en') });

      expect((await alias.load(serverEvent('/', { lang: 'fr', isDataRequest: true }))).i18n.locale).toBe('he');

      const custom = { sanitizeLocales: (locale: string) => locale.replace('_', '-'), loaders: loaders('en_US', 'cs_CZ') };

      expect((await setup({ ...custom, initLocale: 'cs_CZ' }).load(serverEvent('/', { lang: 'fr', isDataRequest: true }))).i18n.locale).toBe('cs-CZ');
      expect((await setup({ ...custom, fallbackLocale: 'en_US' }).load(serverEvent('/', { lang: 'fr', isDataRequest: true }))).i18n.locale).toBe('en-US');
    });

    it('runs what preferredLocale returns through a custom sanitizeLocales', async () => {
      const { load } = setup({
        sanitizeLocales: (locale: string) => locale.replace('_', '-'),
        loaders: ['en_US', 'cs_CZ'].map((locale) => ({ locale, namespace: 'common', loader: async () => ({ greeting: locale }) })),
      }, { preferredLocale: (event) => event.cookies?.get('lang') });

      expect((await load(serverEvent('/', { lang: 'en', cookie: 'cs_CZ', isDataRequest: true }))).i18n.locale).toBe('cs-CZ');
    });

    it('reports nothing when a custom sanitizeLocales rejects what preferredLocale returns', async () => {
      const { load, errors, warnings } = setup({
        sanitizeLocales: (locale: string) => new Intl.Locale(locale).baseName,
      }, { preferredLocale: (event) => event.cookies?.get('lang') });

      for (const cookie of ['not a tag!', 'not a tag!']) {
        expect((await load(serverEvent('/', { lang: 'cs', cookie, isDataRequest: true }))).i18n.locale).toBe('cs');
      }

      expect([...errors, ...warnings]).toEqual([]);
    });

    it('reads what a custom sanitizeLocales returns for preferredLocale as a string', async () => {
      const { load } = setup({
        sanitizeLocales: (locale: string) => new Intl.Locale(locale).minimize() as unknown as string,
      }, { preferredLocale: (event) => event.cookies?.get('lang') });

      expect((await load(serverEvent('/', { lang: 'en', cookie: 'cs-Latn-CZ', isDataRequest: true }))).i18n.locale).toBe('cs');
    });

    it('skips a param a SvelteKit 3 matcher parsed to a number, which is no locale', async () => {
      // A page render, which marks a locale preferredLocale gave.
      const event = { ...serverEvent('/1', { lang: 'en' }), params: { id: 1 } };
      const plain = (await setup({}, { preferredLocale: ({ params }) => params.id }).load(event)).i18n;

      expect(plain.locale).toBe('en');
      expect(plain).not.toHaveProperty('preferred');

      // A custom sanitizeLocales gets its string form, which misses too.
      const sanitizeLocales = vi.fn((locale: string) => locale.toLowerCase());
      const custom = (await setup({ sanitizeLocales }, { preferredLocale: ({ params }) => params.id }).load(event)).i18n;

      expect(custom.locale).toBe('en');
      expect(custom).not.toHaveProperty('preferred');
      expect(sanitizeLocales).toHaveBeenCalledWith('1');
    });

    it('hands preferredLocale the params as SvelteKit 3 parsed them, to an event typed for them', async () => {
      const { load } = setup({}, { preferredLocale: ({ params }: Kit.Event<Partial<Record<string, Kit.ParamValue>>>) => (params.id === 1 ? 'cs' : undefined) });

      expect(await load({ ...serverEvent('/1', { lang: 'en', isDataRequest: true }), params: { id: 1 } })).toEqual({ i18n: { locale: 'cs', route: '/1' } });
    });

    it('falls back to the first locale the config serves, the loaders\' before the translations\'', async () => {
      const { load, calls } = setup();

      expect((await load(serverEvent('/about', { lang: 'fr' }))).i18n.locale).toBe('en');
      expect(calls).toEqual(['en:common:/about', 'en:about:/about']);

      const seeded = setup({
        translations: { de: { 'common.greeting': 'Hallo' } },
        loaders: [{ locale: 'cs', namespace: 'common', loader: async () => ({ greeting: 'Ahoj' }) }],
      });

      expect((await seeded.load(serverEvent('/', { lang: 'fr', isDataRequest: true }))).i18n.locale).toBe('cs');
      expect((await setup({ loaders: [], translations: { de: {} } }).load(serverEvent('/', { lang: 'fr', isDataRequest: true }))).i18n.locale).toBe('de');
    });

    it('sets the route alone when the config serves no locale', async () => {
      const { load, calls } = setup({ loaders: [] });
      const page = await load(serverEvent('/about', { lang: 'fr' }));

      expect(page.i18n.locale).toBe(undefined);
      expect(page.i18n.route).toBe('/about');
      expect(calls).toEqual([]);
    });

    it('hands over the route of another spelling of the pathname as SvelteKit routes it', async () => {
      const { load, calls } = setup();

      expect((await load(serverEvent('/a%62out', { isDataRequest: true }))).i18n.route).toBe('/about');
      expect((await load(serverEvent('/a%62out'))).i18n.translations?.cs).toMatchObject({ about: { greeting: 'about cs' } });
      expect(calls).toEqual(['cs:common:/about', 'cs:about:/about']);
    });

    it('strips basePath from the route it hands over', async () => {
      const { load } = setup({ basePath: '/repo' });

      expect((await load(serverEvent('/repo/about', { isDataRequest: true }))).i18n.route).toBe('/about');
      expect((await load(serverEvent('/repo/about'))).i18n.translations?.cs).toMatchObject({ about: { greeting: 'about cs' } });
    });

    it('warns once about a prefix in front of the matched route, naming it', async () => {
      const { load, handle, warnings } = setup();

      await load(serverEvent('/repo/about', { isDataRequest: true, id: '/about' }));
      await load(serverEvent('/repo/', { isDataRequest: true, id: '/' }));
      await html({ handle }, serverEvent('/repo/about', { id: '/about' }));
      expect(warnings).toEqual(['[i18n]: \'/repo\' precedes the route SvelteKit matched. If it is kit.paths.base, set basePath: \'/repo\'.']);
    });

    it('warns from handle too, for an app without a server load', async () => {
      const { handle, warnings } = setup();

      await html({ handle }, serverEvent('/repo/about', { id: '/about' }));
      expect(warnings).toHaveLength(1);
    });

    it('takes a language segment for a locale of that language', async () => {
      const { load, warnings } = setup({ loaders: [{ locale: 'en-US', namespace: 'common', loader: () => Promise.resolve({}) }] });

      await load(serverEvent('/en/about', { isDataRequest: true, id: '/about' }));
      expect(warnings).toEqual([]);
    });

    it('does not warn about a locale segment, a basePath it strips, or a 404', async () => {
      const plain = setup();

      await plain.load(serverEvent('/cs/about', { isDataRequest: true, id: '/about' }));
      await plain.load(serverEvent('/CS/about', { isDataRequest: true, id: '/about' }));
      await plain.load(serverEvent('/en-GB/about', { isDataRequest: true, id: '/about' }));
      await plain.load(serverEvent('/nowhere', { isDataRequest: true, id: null }));
      await plain.load(serverEvent('/about', { isDataRequest: true, id: '/about' }));
      expect(plain.warnings).toEqual([]);

      const configured = setup({ basePath: '/repo' });

      await configured.load(serverEvent('/repo/cs/about', { isDataRequest: true, id: '/about' }));
      expect(configured.warnings).toEqual([]);

      await configured.load(serverEvent('/repo/x/about', { isDataRequest: true, id: '/about' }));
      expect(configured.warnings).toEqual(['[i18n]: \'/repo/x\' precedes the route SvelteKit matched. If it is kit.paths.base, set basePath: \'/repo/x\'.']);
    });

    const counting = () => {
      const count = { preprocessed: 0 };

      return { count, preprocess: (input: any) => { count.preprocessed += 1; return input; } };
    };

    it('renders a page from the instance its server branch loaded, preprocessing once', async () => {
      const { count, preprocess } = counting();
      const { load, calls } = setup({ preprocess });
      const serverData = await load(serverEvent('/about'));
      const loaded = count.preprocessed;
      const data = await load(universalEvent('/about', { ...serverData, user: 'x' }));

      expect(loaded).toBeGreaterThan(0);
      expect(count.preprocessed).toBe(loaded);
      expect(data.i18n.translations.cs).toEqual({ common: { greeting: 'common cs' }, about: { greeting: 'about cs' } });
      expect(data.i18n.snapshot({ records: true })).toEqual(serverData.i18n);
      expect(calls).toEqual(['cs:common:/about', 'cs:about:/about']);
    });

    it('hands the server branch\'s instance to one pass only', async () => {
      const { count, preprocess } = counting();
      const { load, calls } = setup({ preprocess });
      const serverData = await load(serverEvent('/about'));
      const loaded = count.preprocessed;
      const a = await load(universalEvent('/about', serverData));

      expect(count.preprocessed).toBe(loaded);
      expect(a.i18n.snapshot({ records: true })).toEqual(serverData.i18n);

      const b = await load(universalEvent('/about', serverData));

      expect(a.i18n).not.toBe(b.i18n);
      // The second pass hydrates the snapshot and loads nothing.
      expect(count.preprocessed).toBeGreaterThan(loaded);
      expect(b.i18n.translations.cs).toEqual(a.i18n.translations.cs);
      expect(calls).toHaveLength(2);
    });

    it('builds a fresh instance for a payload the server branch did not return', async () => {
      const { count, preprocess } = counting();
      const { load, calls } = setup({ preprocess });
      const serverData = await load(serverEvent('/about'));
      const loaded = count.preprocessed;
      const data = await load(universalEvent('/about', wire(serverData)));

      expect(count.preprocessed).toBeGreaterThan(loaded);
      expect(data.i18n.translations.cs).toEqual({ common: { greeting: 'common cs' }, about: { greeting: 'about cs' } });
      expect(calls).toHaveLength(2);
    });

    it('renders each request from its own instance', async () => {
      const { count, preprocess } = counting();
      const { load } = setup({ preprocess });
      const [cs, en] = await Promise.all([load(serverEvent('/', { lang: 'cs' })), load(serverEvent('/', { lang: 'en' }))]);
      const loaded = count.preprocessed;
      const second = await load(universalEvent('/', en));
      const first = await load(universalEvent('/', cs));

      expect(count.preprocessed).toBe(loaded);
      expect([first.i18n.locale, second.i18n.locale]).toEqual(['cs', 'en']);
      expect(first.i18n.translations.cs.common.greeting).toBe('common cs');
      expect(second.i18n.translations.en.common.greeting).toBe('common en');
    });

    it('holds a loader with cache: false back for the rest of the render', async () => {
      let fetched = 0;
      const { load } = setup({
        loaders: [
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'cs', namespace: 'live', cache: false, loader: () => Promise.resolve({ value: `live ${fetched += 1}` }) },
        ],
      });
      const serverData = await load(serverEvent('/'));
      const { i18n } = await load(universalEvent('/', serverData));

      // A child +page.js, through `(await parent()).i18n`.
      await i18n.loadNamespace('live');
      await i18n.loadTranslations('cs', '/');

      expect(fetched).toBe(1);
      expect(i18n.t('live.value')).toBe('live 1');
    });

    it('holds every loader back for the rest of the render when the config has cache: false', async () => {
      let fetched = 0;
      const { load } = setup({
        cache: false,
        loaders: [{ locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: `common ${fetched += 1}` }) }],
      });
      const serverData = await load(serverEvent('/'));
      const { i18n } = await load(universalEvent('/', serverData));

      await i18n.loadNamespace('common');
      await i18n.loadTranslations('cs', '/');

      expect(fetched).toBe(1);
      expect(i18n.t('common.greeting')).toBe('common 1');
    });

    it('runs a loader again in the render when its config has cache: 0', async () => {
      let fetched = 0;
      const { load } = setup({
        cache: 0,
        loaders: [{ locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: `common ${fetched += 1}` }) }],
      });
      const serverData = await load(serverEvent('/'));
      const { i18n } = await load(universalEvent('/', serverData));

      expect(fetched).toBe(2);
      expect(i18n.t('common.greeting')).toBe('common 2');
    });

    it('retries in the render a loader that failed soft in the server branch', async () => {
      let attempts = 0;
      const { load } = setup({
        log: { level: 'error', logger: { error: () => {}, warn: () => {}, debug: () => {} } },
        loaders: [
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'cs', namespace: 'flaky', loader: () => (attempts += 1) === 1 ? Promise.reject(new Error('down')) : Promise.resolve({ value: 'back' }) },
        ],
      });
      const serverData = await load(serverEvent('/'));
      const { i18n } = await load(universalEvent('/', serverData));

      expect(attempts).toBe(2);
      expect(i18n.t('flaky.value')).toBe('back');
    });

    it('returns the server\'s other data along with the instance, typed', async () => {
      const { load } = setup();
      const serverData = await load(serverEvent('/'));
      const data = await load({ ...universalEvent('/', null), data: { ...serverData, user: 'x' as const } });

      expectTypeOf(data.user).toEqualTypeOf<'x'>();
      expect(data.user).toBe('x');
      expect(data.i18n.locale).toBe('cs');
    });

    it('drives the core and hands out what the extensions make of it', async () => {
      const wrap = (i18n: any) => ({ wrapped: i18n });
      const { load, calls } = setup({ extensions: [wrap] });
      const data = await load(universalEvent('/about', await load(serverEvent('/about'))));

      expect(data.i18n.wrapped.t('about.greeting')).toBe('about cs');
      expect(calls).toHaveLength(2);
    });

    it('does not consult the runtime\'s navigator on the server', async () => {
      // Node and Deno define navigator.languages.
      const languages = vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['cs']);
      const { load } = setup();

      expect((await load(universalEvent('/', null))).i18n.locale).toBe('en');
      expect(languages).not.toHaveBeenCalled();
      languages.mockRestore();
    });
  });

  describe.runIf(effectsRun)('browser', () => {
    // The server half runs in the server project; its output reaches the
    // browser through devalue, as SvelteKit sends it.
    const page = (path: string, locale = 'cs', translations?: Record<string, any>) => wire({
      i18n: { locale, route: path, ...(translations ? { translations } : {}) },
    });

    // A prerendered `__data.json`: the build's page render, with its tables,
    // marked when the build's `preferredLocale` gave the locale.
    const prerendered = (path: string, locale: string, preferred = true) => wire({
      i18n: { locale, route: path, translations: { [locale]: { 'common.greeting': `common ${locale}` } }, ...(preferred ? { preferred: true } : {}) },
    });

    beforeEach(() => {
      document.documentElement.lang = '';
      document.documentElement.dir = '';
    });

    const mountLayout = ({ use, get }: Pick<Kit.T, 'use' | 'get'>, data: { current: object }) => {
      let found: unknown;

      const component = mount(Layout, {
        target: document.body,
        props: { use, get, get data() { return data.current; }, probe: (value: unknown) => { found = value; } },
      });

      flushSync();

      return { component, found: () => found };
    };

    it('hydrates once, keeps the instance, provides it, and fetches nothing handed off', async () => {
      const wiring = setup();
      const first = await wiring.load(universalEvent('/about', page('/about', 'cs', { cs: { 'common.greeting': 'Ahoj' } })));
      const { component, found } = mountLayout(wiring, cell<object>(first));

      expect(found()).toEqual([first.i18n, first.i18n]);
      expect(first.i18n.locale).toBe('cs');
      expect(document.body.innerHTML).toContain('Ahoj');
      expect(document.documentElement.lang).toBe('cs');

      const second = await wiring.load(universalEvent('/', page('/')));

      expect(second.i18n).toBe(first.i18n);
      void unmount(component);
      expect(wiring.calls.filter((call) => call.startsWith('cs:common'))).toEqual([]);
    });

    it('keeps <html dir> in sync with the active locale', async () => {
      const wiring = setup({ translations: { ar: { 'common.greeting': 'Marhaban' } } });
      const data = cell<object>(await wiring.load(universalEvent('/', page('/', 'ar', { ar: { 'common.greeting': 'Marhaban' } }))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      expect(document.documentElement.dir).toBe('rtl');

      await i18n.setLocale('cs');
      flushSync();
      expect(document.documentElement.lang).toBe('cs');
      expect(document.documentElement.dir).toBe('ltr');
      void unmount(component);
    });

    it('provides what the extensions make of the tab\'s instance, and still drives the instance', async () => {
      const wiring = setup({ extensions: [(i18n: any) => ({ t: (key: string) => i18n.t(key), wrapped: i18n })] });
      const first = await wiring.load(universalEvent('/', page('/', 'cs', { cs: { 'common.greeting': 'Ahoj' } })));
      const { component, found } = mountLayout(wiring, cell<object>(first));

      expect(found()).toEqual([first.i18n, first.i18n]);
      expect(first.i18n.wrapped.locale).toBe('cs');
      expect(document.body.innerHTML).toContain('Ahoj');
      expect(document.documentElement.lang).toBe('cs');
      void unmount(component);
    });

    it('throws a named error from get() outside the layout', () => {
      const { get } = setup();

      expect(() => mount(Outside, { target: document.body, props: { get } })).toThrow('`get()` found no instance');
    });

    it('keeps a client setLocale while the answer holds, even through stale preload data', async () => {
      const wiring = setup();
      const data = cell<object>(await wiring.load(universalEvent('/', page('/', 'en'))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('en'));

      const preloaded = await wiring.load(universalEvent('/about', page('/about', 'en')));

      await i18n.setLocale('cs');
      flushSync();
      expect(document.documentElement.lang).toBe('cs');

      data.current = preloaded;
      flushSync();
      await vi.waitFor(() => expect(i18n.snapshot({ records: true }).route).toBe('/about'));
      expect(i18n.locale).toBe('cs');

      data.current = await wiring.load(universalEvent('/', page('/', 'en')));
      flushSync();
      await vi.waitFor(() => expect(i18n.snapshot({ records: true }).route).toBe('/'));
      expect(i18n.locale).toBe('cs');

      // The load warms the active locale's tables too, so the commit finds them.
      const count = () => wiring.calls.filter((call) => call === 'cs:about:/about').length;
      const before = count();

      i18n.invalidate('cs', 'about');
      await wiring.load(universalEvent('/about', page('/about', 'en')));
      expect(count()).toBe(before + 1);
      void unmount(component);
    });

    it('switches at commit when the answer changes, and a preload neither activates nor moves the comparison', async () => {
      const wiring = setup();
      const data = cell<object>(await wiring.load(universalEvent('/', page('/', 'en'))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('en'));

      const preloaded = await wiring.load(universalEvent('/about', page('/about', 'cs')));

      expect(i18n.locale).toBe('en');
      expect(i18n.snapshot({ records: true }).route).toBe('/');
      expect(i18n.translations.cs['about.greeting']).toBe('about cs');

      data.current = await wiring.load(universalEvent('/', page('/', 'en')));
      flushSync();
      await vi.waitFor(() => expect(i18n.snapshot({ records: true }).route).toBe('/'));
      expect(i18n.locale).toBe('en');

      const fetched = wiring.calls.length;

      data.current = preloaded;
      flushSync();
      // The tables are warm: the switch lands in the commit's own flush.
      expect(i18n.locale).toBe('cs');
      expect(document.body.innerHTML).toContain('common cs');
      expect(wiring.calls).toHaveLength(fetched);
      void unmount(component);
    });

    it('shows the new route params in the commit\'s own flush, fetched once by the load', async () => {
      const slugs: string[] = [];
      const wiring = setup({
        loaders: [{
          locale: 'cs',
          namespace: 'common',
          routes: [/^\/blog\/(?<slug>[^/]+)$/],
          loader: ({ params }: { params: Record<string, string> }) => {
            slugs.push(params.slug);

            return Promise.resolve({ greeting: `post ${params.slug}` });
          },
        }],
      });
      const data = cell<object>(await wiring.load(universalEvent('/blog/a', page('/blog/a'))));
      const { component } = mountLayout(wiring, data);

      await vi.waitFor(() => expect(document.body.innerHTML).toContain('post a'));

      data.current = await wiring.load(universalEvent('/blog/b', page('/blog/b')));
      flushSync();
      expect(document.body.innerHTML).toContain('post b');
      expect(slugs).toEqual(['a', 'b']);
      void unmount(component);
    });

    it('takes an answer given while the commit\'s own switch was pending as current', async () => {
      const pending: Array<() => void> = [];
      const wiring = setup({
        loaders: [
          { locale: 'en', namespace: 'common', loader: () => Promise.resolve({ greeting: 'Hello' }) },
          {
            locale: 'cs',
            namespace: 'common',
            cache: false,
            loader: () => new Promise((resolve) => { pending.push(() => resolve({ greeting: 'Ahoj' })); }),
          },
        ],
      });
      const data = cell<object>(await wiring.load(universalEvent('/', page('/', 'en'))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('en'));

      const toCs = wiring.load(universalEvent('/b', page('/b', 'cs')));

      await vi.waitFor(() => expect(pending).toHaveLength(1));
      pending[0]();

      const preloaded = await toCs;

      // The commit shows what the load delivered; an invalidation since makes
      // it fetch again, so the switch waits.
      i18n.invalidate('cs');
      data.current = preloaded;
      flushSync();

      // The switch to cs waits for its loader while the next navigation loads.
      const back = await wiring.load(universalEvent('/c', page('/c', 'en')));

      pending[1]();
      await vi.waitFor(() => expect(i18n.locale).toBe('cs'));

      data.current = back;
      flushSync();
      await vi.waitFor(() => expect(i18n.locale).toBe('en'));
      void unmount(component);
    });

    describe('while the commit\'s own switch is pending', () => {
      // The commit shows what the load delivered; an invalidation since makes
      // it fetch `cs` again, so the switch waits for the test.
      const switching = (extra: any[] = []) => {
        const pending: Array<() => void> = [];
        const calls: string[] = [];
        const plain = (locale: string, namespace = 'common', routes?: string[]) => ({
          locale,
          namespace,
          routes,
          loader: () => {
            calls.push(`${locale}:${namespace}`);

            return Promise.resolve({ greeting: `${namespace} ${locale}` });
          },
        });
        const wiring = setup({
          loaders: [
            plain('en'),
            { locale: 'cs', namespace: 'common', cache: false, loader: () => new Promise((resolve) => { pending.push(() => resolve({ greeting: 'Ahoj' })); }) },
            ...extra.map((args: [string, string?, string[]?]) => plain(...args)),
          ],
        });

        const start = async () => {
          const data = cell<object>(await wiring.load(universalEvent('/', page('/', 'en'))));
          const { component } = mountLayout(wiring, data);
          const { i18n } = data.current as { i18n: any };

          await vi.waitFor(() => expect(i18n.locale).toBe('en'));

          const toCs = wiring.load(universalEvent('/b', page('/b', 'cs')));

          await vi.waitFor(() => expect(pending).toHaveLength(1));
          pending[0]();

          const preloaded = await toCs;

          i18n.invalidate('cs');
          data.current = preloaded;
          flushSync();
          await vi.waitFor(() => expect(pending).toHaveLength(2));

          return { data, component, i18n };
        };

        return { wiring, pending, calls, start };
      };

      it('warms the locale it switches to', async () => {
        const { wiring, pending, calls, start } = switching([['en', 'about', ['/about']], ['cs', 'about', ['/about']]]);
        const { component } = await start();

        const warm = wiring.load(universalEvent('/about', page('/about', 'cs')));

        await vi.waitFor(() => expect(pending).toHaveLength(3));
        pending.forEach((resolve) => resolve());
        await warm;

        expect(calls).toContain('cs:about');
        expect(calls).not.toContain('en:about');
        void unmount(component);
      });

      it('ignores an answer given before a client setLocale that replaced it', async () => {
        const { wiring, pending, start } = switching([['de'], ['fr']]);
        const { data, component, i18n } = await start();

        const toDe = await wiring.load(universalEvent('/c', page('/c', 'de')));

        await i18n.setLocale('fr');
        pending[1]();
        data.current = toDe;
        flushSync();
        await vi.waitFor(() => expect(i18n.snapshot({ records: true }).route).toBe('/c'));
        expect(i18n.locale).toBe('fr');
        void unmount(component);
      });
    });

    it('switches again at the next commit when its own switch failed', async () => {
      const thrown: unknown = { status: 303, location: '/login' };
      let runs = 0;
      const wiring = setup({
        loaders: [
          { locale: 'en', namespace: 'common', loader: () => Promise.resolve({ greeting: 'Hello' }) },
          {
            locale: 'cs',
            namespace: 'common',
            cache: false,
            loader: async () => {
              runs += 1;
              if (runs === 2) throw thrown;

              return { greeting: 'Ahoj' };
            },
          },
        ],
      });
      const data = cell<object>(await wiring.load(universalEvent('/', page('/', 'en'))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('en'));

      const toB = await wiring.load(universalEvent('/b', page('/b', 'cs')));

      // The commit shows what the load delivered; an invalidation since makes
      // it fetch again, which fails.
      i18n.invalidate('cs');
      data.current = toB;
      flushSync();
      await vi.waitFor(() => expect(runs).toBe(2));
      await vi.waitFor(() => expect(i18n.loading).toBe(false));
      expect(i18n.locale).toBe('en');

      data.current = await wiring.load(universalEvent('/c', page('/c', 'cs')));
      flushSync();
      await vi.waitFor(() => expect(i18n.locale).toBe('cs'));
      void unmount(component);
    });

    it('keeps the answer of a failed switch whose locale a later commit activated', async () => {
      const thrown: unknown = { status: 303, location: '/login' };
      let runs = 0;
      let fail: () => void = () => undefined;
      const wiring = setup({
        loaders: [
          { locale: 'en', namespace: 'common', loader: () => Promise.resolve({ greeting: 'Hello' }) },
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'Ahoj' }) },
          {
            locale: 'cs',
            namespace: 'special',
            routes: ['/b'],
            cache: false,
            loader: async () => {
              runs += 1;
              if (runs === 2) {
                await new Promise<void>((resolve) => { fail = resolve; });
                throw thrown;
              }

              return { greeting: 'Speciální' };
            },
          },
        ],
      });
      const data = cell<object>(await wiring.load(universalEvent('/', page('/', 'en'))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('en'));

      const toB = await wiring.load(universalEvent('/b', page('/b', 'cs')));

      // The commit shows what the load delivered; an invalidation since makes
      // it fetch again, which fails.
      i18n.invalidate('cs');
      data.current = toB;
      flushSync();
      await vi.waitFor(() => expect(runs).toBe(2));

      data.current = await wiring.load(universalEvent('/c', page('/c', 'cs')));
      flushSync();
      await vi.waitFor(() => expect(i18n.locale).toBe('cs'));

      fail();
      await vi.waitFor(() => expect(i18n.loading).toBe(false));

      data.current = await wiring.load(universalEvent('/d', page('/d', 'en')));
      flushSync();
      await vi.waitFor(() => expect(i18n.locale).toBe('en'));
      void unmount(component);
    });

    it('ignores an answer given before a client setLocale', async () => {
      const wiring = setup();
      const data = cell<object>(await wiring.load(universalEvent('/', page('/', 'en'))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('en'));
      await i18n.setLocale('cs');

      // Preloaded under the choice the server saw then.
      const preloaded = await wiring.load(universalEvent('/about', page('/about', 'cs')));

      await i18n.setLocale('en');
      data.current = preloaded;
      flushSync();
      await vi.waitFor(() => expect(i18n.snapshot({ records: true }).route).toBe('/about'));
      expect(i18n.locale).toBe('en');
      void unmount(component);
    });

    it('keeps the tab\'s locale on a prerendered page, whose answer is the build\'s', async () => {
      const wiring = setup();
      const data = cell<object>(await wiring.load(universalEvent('/', page('/', 'cs'))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('cs'));

      data.current = await wiring.load(universalEvent('/about', page('/about', 'en', { en: { 'common.greeting': 'Hello' } })));
      flushSync();
      await vi.waitFor(() => expect(i18n.snapshot({ records: true }).route).toBe('/about'));
      expect(i18n.locale).toBe('cs');
      expect(wiring.calls.filter((call) => call.startsWith('en:'))).toEqual([]);
      void unmount(component);
    });

    it('follows the locale the build\'s preferredLocale gave a prerendered page, Back included', async () => {
      const wiring = setup();
      const data = cell<object>(await wiring.load(universalEvent('/cs/', prerendered('/cs/', 'cs'))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('cs'));

      data.current = await wiring.load(universalEvent('/en/about', prerendered('/en/about', 'en')));
      flushSync();
      await vi.waitFor(() => expect(i18n.locale).toBe('en'));
      expect(document.documentElement.lang).toBe('en');

      data.current = await wiring.load(universalEvent('/cs/', prerendered('/cs/', 'cs')));
      flushSync();
      await vi.waitFor(() => expect(i18n.locale).toBe('cs'));
      void unmount(component);
    });

    it('warms a marked prerendered locale on a preload without activating it, and switches once at commit', async () => {
      const wiring = setup();
      const data = cell<object>(await wiring.load(universalEvent('/cs/', prerendered('/cs/', 'cs'))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('cs'));

      const preloaded = await wiring.load(universalEvent('/en/b', prerendered('/en/b', 'en')));

      expect(wiring.calls).toEqual(['en:common:/en/b']);
      expect(i18n.locale).toBe('cs');
      expect(i18n.snapshot({ records: true }).route).toBe('/cs/');

      data.current = preloaded;
      flushSync();
      expect(i18n.locale).toBe('en');
      expect(wiring.calls).toEqual(['en:common:/en/b']);
      void unmount(component);
    });

    it('follows a live answer after an unmarked prerendered page in a mixed app', async () => {
      const wiring = setup();
      const data = cell<object>(await wiring.load(universalEvent('/', page('/', 'cs'))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('cs'));

      data.current = await wiring.load(universalEvent('/docs', prerendered('/docs', 'en', false)));
      flushSync();
      await vi.waitFor(() => expect(i18n.snapshot({ records: true }).route).toBe('/docs'));
      expect(i18n.locale).toBe('cs');

      data.current = await wiring.load(universalEvent('/account', page('/account', 'en')));
      flushSync();
      await vi.waitFor(() => expect(i18n.locale).toBe('en'));
      void unmount(component);
    });

    it('keeps a client setLocale through a marked prerendered page until its answer changes', async () => {
      const wiring = setup({ translations: { de: { 'common.greeting': 'Hallo' } } });
      const data = cell<object>(await wiring.load(universalEvent('/cs/', prerendered('/cs/', 'cs'))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('cs'));
      await i18n.setLocale('de');

      data.current = await wiring.load(universalEvent('/cs/x', prerendered('/cs/x', 'cs')));
      flushSync();
      await vi.waitFor(() => expect(i18n.snapshot({ records: true }).route).toBe('/cs/x'));
      expect(i18n.locale).toBe('de');

      data.current = await wiring.load(universalEvent('/en/', prerendered('/en/', 'en')));
      flushSync();
      await vi.waitFor(() => expect(i18n.locale).toBe('en'));

      await i18n.setLocale('cs');

      // Preloaded under the choice the tab showed then.
      const preloaded = await wiring.load(universalEvent('/cs/about', prerendered('/cs/about', 'cs')));

      await i18n.setLocale('en');
      data.current = preloaded;
      flushSync();
      await vi.waitFor(() => expect(i18n.snapshot({ records: true }).route).toBe('/cs/about'));
      expect(i18n.locale).toBe('en');
      void unmount(component);
    });

    it('does not switch on a reused marked payload whose answer the tab already took', async () => {
      const wiring = setup();
      const payload = prerendered('/cs/', 'cs');
      const data = cell<object>(await wiring.load(universalEvent('/cs/', payload)));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('cs'));
      await i18n.setLocale('en');

      data.current = await wiring.load(universalEvent('/cs/', payload));
      flushSync();
      await vi.waitFor(() => expect(i18n.loading).toBe(false));
      expect(i18n.locale).toBe('en');
      void unmount(component);
    });

    it('switches again at the next commit when its switch to a marked prerendered locale failed', async () => {
      const thrown: unknown = { status: 303, location: '/login' };
      let runs = 0;
      const wiring = setup({
        loaders: [
          { locale: 'en', namespace: 'common', loader: () => Promise.resolve({ greeting: 'Hello' }) },
          {
            locale: 'cs',
            namespace: 'common',
            cache: false,
            loader: async () => {
              runs += 1;
              if (runs === 2) throw thrown;

              return { greeting: 'Ahoj' };
            },
          },
        ],
      });
      const data = cell<object>(await wiring.load(universalEvent('/en/', prerendered('/en/', 'en'))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('en'));

      const toB = await wiring.load(universalEvent('/cs/b', prerendered('/cs/b', 'cs')));

      // The commit shows what the load delivered; an invalidation since makes
      // it fetch again, which fails.
      i18n.invalidate('cs');
      data.current = toB;
      flushSync();
      await vi.waitFor(() => expect(runs).toBe(2));
      await vi.waitFor(() => expect(i18n.loading).toBe(false));
      expect(i18n.locale).toBe('en');

      data.current = await wiring.load(universalEvent('/cs/c', prerendered('/cs/c', 'cs')));
      flushSync();
      await vi.waitFor(() => expect(i18n.locale).toBe('cs'));
      void unmount(component);
    });

    describe('a later prerendered page', () => {
      type Descriptor = Record<string, any>;

      const pair = (namespace: string, extra: Descriptor = {}): Descriptor[] => ['en', 'cs'].map((locale) => ({ locale, namespace, ...extra }));

      // The build and the tab run the same config, whose loaders deliver the
      // name of the side that ran them.
      const site = (descriptors: Descriptor[], extra: Record<string, any> = {}, options: Kit.Options = {}) => {
        const runs: string[] = [];

        const configOf = (side: string, ran: (run: string) => void) => ({
          parser: valueParser,
          ...extra,
          loaders: descriptors.map((descriptor) => ({
            ...descriptor,
            loader: descriptor.loader ?? (({ locale, namespace, params }: any) => {
              const id = Object.values(params).join();

              ran(`${locale}:${namespace}${id && `:${id}`}`);

              return Promise.resolve({ title: `${namespace} ${locale} ${side}${id && ` ${id}`}` });
            }),
          })),
        });

        const wiring = defineI18n(configOf('live', (run) => { runs.push(run); }) as any, options) as unknown as Kit.T<any>;

        const built = async (path: string, locale: string, { preferred = true, seed }: { preferred?: boolean; seed?: Record<string, any> } = {}) => {
          const instance = new I18n({ ...configOf('build', () => {}), extensions: undefined } as any) as any;

          await instance.loadTranslations(locale, path);
          if (seed) instance.addTranslations(seed);

          return universalEvent(path, wire({ i18n: { ...instance.snapshot({ records: true }), ...(preferred ? { preferred: true } : {}) } }));
        };

        const open = async (path = '/en', locale = 'en') => {
          const data = cell<object>(await wiring.load(await built(path, locale)));
          const { component } = mountLayout(wiring, data);

          onTestFinished(() => { void unmount(component); });

          const { i18n } = data.current as { i18n: any };

          await vi.waitFor(() => expect(i18n.locale).toBe(locale));
          runs.length = 0;

          const commit = async (pass: object) => {
            data.current = pass;
            flushSync();
            await vi.waitFor(() => expect(i18n.loading).toBe(false));
          };

          return { i18n, commit };
        };

        return { wiring, runs, built, open };
      };

      it('switches to the locale of its file without running a loader', async () => {
        const { wiring, runs, built, open } = site(pair('common'));
        const { i18n, commit } = await open();
        const pass = await wiring.load(await built('/cs', 'cs'));

        expect(i18n.locale).toBe('en');
        expect(i18n.snapshot({ records: true }).route).toBe('/en');

        await commit(pass);
        expect(i18n.locale).toBe('cs');
        expect(i18n.t('common.title')).toBe('common cs build');
        expect(runs).toEqual([]);
        expect(i18n.snapshot({ records: true }).records).toEqual([{ id: '["cs","common"]' }]);

        await commit(await wiring.load(await built('/cs/about', 'cs')));
        expect(runs).toEqual([]);
      });

      it('takes a namespace of the page, and the params it was built for', async () => {
        const { wiring, runs, built, open } = site([...pair('common'), ...pair('item', { routes: [/^\/en\/item\/(?<id>\d+)$/] })]);
        const { i18n, commit } = await open('/en/item/1');

        await commit(await wiring.load(await built('/en/item/2', 'en')));
        expect(i18n.t('item.title')).toBe('item en build 2');
        expect(runs).toEqual([]);

        const other = await built('/en/item/3', 'en');

        await commit(await wiring.load({ ...await built('/en/item/4', 'en'), data: other.data }));
        expect(i18n.t('item.title')).toBe('item en live 4');
        expect(runs).toEqual(['en:item:4']);
      });

      it('takes the fallback locale\'s tables too', async () => {
        const { wiring, runs, built, open } = site(
          [...pair('common'), ...pair('about', { routes: ['/cs/about'] })],
          { fallbackLocale: 'en' },
        );
        const { i18n, commit } = await open();

        await commit(await wiring.load(await built('/cs/about', 'cs')));
        expect(i18n.l('en', 'about.title')).toBe('about en build');
        expect(i18n.t('about.title')).toBe('about cs build');
        expect(runs).toEqual([]);
      });

      it.each<[string, Descriptor, Record<string, any>, boolean]>([
        ['a number on the loader', { cache: 60_000 }, {}, true],
        ['0 on the loader', { cache: 0 }, {}, true],
        ['false on the loader', { cache: false }, {}, true],
        ['a number in the config', {}, { cache: 60_000 }, true],
        ['false in the config', {}, { cache: false }, true],
        ['Infinity on the loader', { cache: Infinity }, { cache: 60_000 }, false],
        ['Infinity in the config', {}, { cache: Infinity }, false],
      ])('runs a loader exactly when its cache expires: %s', async (_name, own, extra, runsLive) => {
        const { wiring, runs, built, open } = site(pair('common', own), extra);
        const { i18n, commit } = await open();

        await commit(await wiring.load(await built('/cs', 'cs')));
        expect(i18n.t('common.title')).toBe(`common cs ${runsLive ? 'live' : 'build'}`);
        expect(runs).toEqual(runsLive ? ['cs:common'] : []);
      });

      it.each<[string, (i18n: any) => unknown]>([
        ['invalidate()', (i18n) => i18n.invalidate()],
        ['invalidate() of another locale', (i18n) => i18n.invalidate('en')],
        ['loadConfig()', (i18n) => i18n.loadConfig({ parser: valueParser, loaders: ['en', 'cs'].map((locale) => ({ locale, namespace: 'common', loader: () => Promise.resolve({ title: `common ${locale} live` }) })) })],
      ])('runs the loaders once the app asked for newer data: %s', async (_name, act) => {
        const { wiring, built, open } = site(pair('common'));
        const { i18n, commit } = await open();

        await act(i18n);
        await commit(await wiring.load(await built('/cs', 'cs')));
        expect(i18n.t('common.title')).toBe('common cs live');
      });

      it('still takes them when an extension invalidated the instance it was given', async () => {
        const { wiring, runs, built, open } = site(pair('common'), {
          extensions: [(i18n: any) => {
            i18n.invalidate();

            return i18n;
          }],
        });
        const { commit } = await open();

        await commit(await wiring.load(await built('/cs', 'cs')));
        expect(runs).toEqual([]);
      });

      it('runs the loaders of a namespace several of them fill', async () => {
        const { wiring, runs, built, open } = site([...pair('common'), ...pair('common', { routes: ['/cs'] }), ...pair('nav')]);
        const { commit } = await open();

        await commit(await wiring.load(await built('/cs', 'cs')));
        expect(runs).toEqual(['cs:common', 'cs:common']);
      });

      it('runs the loader of a namespace the build seeded', async () => {
        const { wiring, runs, built, open } = site([...pair('common'), ...pair('nav')]);
        const { i18n, commit } = await open();

        await commit(await wiring.load(await built('/cs', 'cs', { seed: { cs: { common: { title: 'seed' } } } })));
        expect(i18n.t('common.title')).toBe('common cs live');
        expect(i18n.t('nav.title')).toBe('nav cs build');
        expect(runs).toEqual(['cs:common']);
      });

      it('runs a loader the file does not record', async () => {
        const failing = { locale: 'cs', namespace: 'nav', loader: vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue({ title: 'nav live' }) };
        const { wiring, built, open } = site([...pair('common'), failing], { log: { level: 'error', logger: { error: () => {} } } });
        const { i18n, commit } = await open();

        await commit(await wiring.load(await built('/cs', 'cs')));
        expect(i18n.t('nav.title')).toBe('nav live');
        expect(i18n.t('common.title')).toBe('common cs build');
      });

      it('joins a fetch in flight rather than replacing it', async () => {
        let deliver!: (data: object) => void;
        const loader = vi.fn(({ route }: { route: string }) => (route === '/cs/slow' ? new Promise((resolve) => { deliver = resolve; }) : Promise.resolve({ title: 'build' })));
        const { wiring, built, open } = site([{ locale: 'en', namespace: 'common', loader: () => Promise.resolve({ title: 'en' }) }, { locale: 'cs', namespace: 'common', loader }]);
        const { i18n, commit } = await open();
        const event = await built('/cs', 'cs');

        loader.mockClear();

        const slow = i18n.preload('cs', '/cs/slow');
        const pass = wiring.load({ ...event, url: url('/cs/slow') });

        deliver({ title: 'live' });
        await slow;
        await commit(await pass);
        expect(i18n.t('common.title')).toBe('live');
        expect(loader).toHaveBeenCalledTimes(1);
      });

      it('leaves the page as it is on a hover, and keeps what the hover read for a later one', async () => {
        const { wiring, runs, built, open } = site(pair('common'));
        const { i18n, commit } = await open();

        await wiring.load(await built('/cs/about', 'cs'));
        expect(i18n.locale).toBe('en');
        expect(i18n.t('common.title')).toBe('common en build');

        // A live page of a hybrid app sends the locale alone.
        await commit(await wiring.load(universalEvent('/cs/app', page('/cs/app', 'cs'))));
        expect(i18n.t('common.title')).toBe('common cs build');
        expect(runs).toEqual([]);
      });

      it('reads the tab\'s own locale from an unmarked file, and no other', async () => {
        const { wiring, runs, built, open } = site([...pair('common'), ...pair('about', { routes: ['/about'] })]);
        const { i18n, commit } = await open();

        await commit(await wiring.load(await built('/about', 'cs', { preferred: false })));
        expect(i18n.locale).toBe('en');
        expect(i18n.t('about.title')).toBe('about en live');
        expect(runs).toEqual(['en:about']);
      });

      it('reads the file of a site under a base path', async () => {
        const { wiring, runs, built, open } = site([...pair('common'), ...pair('about', { routes: ['/about'] })], { basePath: '/repo' });
        const { i18n, commit } = await open('/repo/');

        await commit(await wiring.load(await built('/repo/about', 'cs')));
        expect(i18n.t('about.title')).toBe('about cs build');
        expect(runs).toEqual([]);
      });

      it('applies what it read in the order of the loaders, beside those that run', async () => {
        // Joins the namespaces, so the later loader wins a key both deliver.
        const preprocess = (input: Record<string, object>) => Object.assign({}, ...Object.values(input));
        const { wiring, runs, built, open } = site([...pair('news', { cache: 60_000 }), ...pair('common')], { preprocess });
        const { i18n, commit } = await open();

        await commit(await wiring.load(await built('/cs', 'cs')));
        expect(i18n.t('title')).toBe('common cs build');
        expect(runs).toEqual(['cs:news']);
      });

      it('asks through a `preload()` an extension replaced', async () => {
        const asked: unknown[][] = [];
        const { wiring, runs, built, open } = site(pair('common'), {
          extensions: [(i18n: any) => {
            const { preload } = i18n;

            i18n.preload = (...args: unknown[]) => {
              asked.push(args);

              return preload(...args);
            };

            return i18n;
          }],
        });
        const { i18n, commit } = await open();

        await commit(await wiring.load(await built('/cs', 'cs')));
        expect(asked).toEqual([['cs', '/cs']]);
        expect(i18n.t('common.title')).toBe('common cs live');
        expect(runs).toEqual(['cs:common']);
      });

      it('takes an empty delivery as one, and runs a loader whose namespace the tables lack', async () => {
        const loader = vi.fn(() => Promise.resolve({}));
        const { wiring, runs, built, open } = site([...pair('common'), { locale: 'cs', namespace: 'empty', loader }]);
        const { i18n, commit } = await open();
        const event = await built('/cs', 'cs');
        const { i18n: payload } = event.data as { i18n: any };

        loader.mockClear();
        delete payload.translations.cs.common;

        await commit(await wiring.load(event));
        expect(i18n.t('common.title')).toBe('common cs live');
        expect(runs).toEqual(['cs:common']);
        expect(loader).not.toHaveBeenCalled();
      });

      it('fetches at commit what was invalidated since the pass', async () => {
        const { wiring, runs, built, open } = site(pair('common'));
        const { i18n, commit } = await open();
        const pass = await wiring.load(await built('/cs', 'cs'));

        i18n.invalidate('cs');
        await commit(pass);
        expect(i18n.t('common.title')).toBe('common cs live');
        expect(runs).toEqual(['cs:common']);
      });

      it('keeps what it shows when a fetch of another route lands later', async () => {
        let deliver!: (data: object) => void;
        const loader = vi.fn(({ route }: { route: string }) => (route === '/en/slow' ? new Promise((resolve) => { deliver = resolve; }) : Promise.resolve({ title: 'build' })));
        const { wiring, built, open } = site([...pair('common'), { locale: 'en', namespace: 'item', routes: [/^\/en\/(?:slow|item)$/], loader }]);
        const { i18n, commit } = await open();
        const slow = i18n.preload('en', '/en/slow');

        await commit(await wiring.load(await built('/en/item', 'en')));
        expect(i18n.t('item.title')).toBe('build');

        deliver({ title: 'late' });
        await slow;
        expect(i18n.t('item.title')).toBe('build');
      });

      it('switches at its commit over a client setLocale() still loading', async () => {
        let deliver!: (data: object) => void;
        const { wiring, runs, built, open } = site([...pair('common'), { locale: 'de', namespace: 'common', loader: () => new Promise((resolve) => { deliver = resolve; }) }]);
        const { i18n, commit } = await open();
        const pass = await wiring.load(await built('/cs', 'cs'));
        const switching = i18n.setLocale('de');

        const committed = commit(pass);

        deliver({ title: 'de' });
        await Promise.all([switching, committed]);
        expect(i18n.locale).toBe('cs');
        expect(i18n.t('common.title')).toBe('common cs build');
        expect(runs).toEqual([]);
      });

      it('runs every loader for a file without records', async () => {
        const { wiring, runs, open } = site(pair('common'));
        const { commit } = await open();

        await commit(await wiring.load(universalEvent('/cs', prerendered('/cs', 'cs'))));
        expect(runs).toEqual(['cs:common']);
      });
    });

    it('never runs preferredLocale in the browser on a pass that carries the server\'s data', async () => {
      const preferredLocale = vi.fn((event: Kit.Event) => event.params.lang);
      const wiring = setup({}, { preferredLocale });
      const data = cell<object>(await wiring.load(universalEvent('/cs/', prerendered('/cs/', 'cs'), { lang: 'cs' })));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('cs'));

      data.current = await wiring.load(universalEvent('/en/', page('/en/', 'en'), { lang: 'en' }));
      flushSync();
      data.current = await wiring.load(universalEvent('/cs/x', prerendered('/cs/x', 'cs'), { lang: 'cs' }));
      flushSync();
      data.current = await wiring.load(universalEvent('/en/x', prerendered('/en/x', 'en', false), { lang: 'en' }));
      flushSync();
      await vi.waitFor(() => expect(i18n.loading).toBe(false));
      expect(preferredLocale).not.toHaveBeenCalled();
      void unmount(component);
    });

    it('hydrates a marked prerendered page on the first pass, and keeps the marker out of the state', async () => {
      const wiring = setup();
      const data = cell<object>(await wiring.load(universalEvent('/en/', prerendered('/en/', 'en'))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('en'));
      expect(document.body.innerHTML).toContain('common en');
      expect(i18n.snapshot()).not.toHaveProperty('preferred');
      expect(i18n.snapshot({ records: true })).not.toHaveProperty('preferred');
      void unmount(component);
    });

    it('warms the active locale when the answer turns undefined', async () => {
      const wiring = setup();
      const data = cell<object>(await wiring.load(universalEvent('/', page('/', 'cs'))));
      const { component } = mountLayout(wiring, data);
      const { i18n } = data.current as { i18n: any };

      await vi.waitFor(() => expect(i18n.locale).toBe('cs'));

      data.current = await wiring.load(universalEvent('/about', wire({ i18n: { route: '/about' } })));
      expect(wiring.calls).toContain('cs:about:/about');
      flushSync();
      expect(i18n.locale).toBe('cs');
      void unmount(component);
    });

    it('negotiates in the browser only when no server load exists', async () => {
      const withParam = setup({}, { preferredLocale: (event) => event.params.lang });

      expect((await withParam.load(universalEvent('/', null, { lang: 'cs' }))).i18n.locale).toBe('cs');

      const languages = vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB', 'cs']);
      const plain = setup();

      expect((await plain.load(universalEvent('/', null))).i18n.locale).toBe('en');
      languages.mockReturnValue(['fr']);
      expect((await setup().load(universalEvent('/', null))).i18n.locale).toBe('en');
      languages.mockClear();
      await plain.load(universalEvent('/', page('/', 'cs')));
      expect(languages).not.toHaveBeenCalled();
      languages.mockRestore();
    });

    // A first pass that hydrates nothing: no server load, `ssr = false` with
    // one (a payload without tables), a root error page without its data.
    describe('the first page without a hand-off', () => {
      const firstPage = (routes?: RegExp[], extra: Record<string, any> = {}) => {
        const runs: string[] = [];
        const live = (locale: string) => ({
          locale,
          namespace: 'live',
          routes,
          cache: false,
          loader: ({ route }: { route: string }) => {
            runs.push(`${locale}:${route}`);

            return Promise.resolve({ value: `live ${runs.length}` });
          },
        });
        const wiring = setup({
          loaders: [
            { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'Ahoj' }) },
            { locale: 'en', namespace: 'common', loader: () => Promise.resolve({ greeting: 'Hello' }) },
            live('cs'),
            live('en'),
          ],
          ...extra,
        });

        return { wiring, runs };
      };

      const answering = (locale: string) => {
        const languages = vi.spyOn(navigator, 'languages', 'get').mockReturnValue([locale]);

        onTestFinished(() => languages.mockRestore());
      };

      const opened = (wiring: Kit.T<any>, data: { current: object }) => {
        const { component } = mountLayout(wiring, data);

        onTestFinished(() => unmount(component));
      };

      const settled = async (i18n: any) => {
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => setTimeout(resolve));
      };

      it.each([
        ['without a server load', '/', null, 'cs', undefined],
        ['with ssr off', '/', 'cs', 'cs', undefined],
        ['for an answer other than the first locale', '/', 'en', 'en', undefined],
        ['for route params', '/blog/a', null, 'cs', [/^\/blog\/(?<slug>[^/]+)$/]],
      ])('runs a loader whose source caches once, %s, and mounts what the pass showed', async (_name, path, answer, locale, routes) => {
        answering('cs');

        const { wiring, runs } = firstPage(routes);
        const data = cell<object>(await wiring.load(universalEvent(path, answer ? page(path, answer) : null)));
        const { i18n } = data.current as { i18n: any };

        opened(wiring, data);
        expect(i18n.loading).toBe(false);
        expect(i18n.t('live.value')).toBe('live 1');
        await settled(i18n);
        expect(runs).toEqual([`${locale}:${path}`]);
        expect(i18n.locale).toBe(locale);
        expect(document.documentElement.lang).toBe(locale);
      });

      it('runs every loader of a config with cache: false once, and mounts what the pass showed', async () => {
        answering('cs');

        const runs: string[] = [];
        const wiring = setup({
          cache: false,
          loaders: [{ locale: 'cs', namespace: 'common', loader: () => { runs.push('cs'); return Promise.resolve({ greeting: `Ahoj ${runs.length}` }); } }],
        });
        const data = cell<object>(await wiring.load(universalEvent('/', null)));
        const { i18n } = data.current as { i18n: any };

        opened(wiring, data);
        expect(i18n.t('common.greeting')).toBe('Ahoj 1');
        await settled(i18n);
        expect(runs).toEqual(['cs']);
      });

      it('runs a loader whose source caches once with a fallback locale, whose loaders the pass ran too', async () => {
        answering('cs');

        const { wiring, runs } = firstPage(undefined, { fallbackLocale: 'en' });
        const data = cell<object>(await wiring.load(universalEvent('/', null)));
        const { i18n } = data.current as { i18n: any };

        opened(wiring, data);
        expect(i18n.loading).toBe(false);
        await settled(i18n);
        expect(runs).toEqual(['cs:/', 'en:/']);
      });

      it('runs a loader whose source caches once with a fallbackLocale map, whose loaders of the locale\'s list the pass ran too', async () => {
        answering('cs');

        const { wiring, runs } = firstPage(undefined, { fallbackLocale: { cs: 'en', '*': 'cs' } });
        const data = cell<object>(await wiring.load(universalEvent('/', null)));
        const { i18n } = data.current as { i18n: any };

        opened(wiring, data);
        expect(i18n.loading).toBe(false);
        await settled(i18n);
        expect(runs).toEqual(['cs:/', 'en:/']);
      });

      it('runs a loader whose source caches once under a base path', async () => {
        answering('cs');

        const { wiring, runs } = firstPage(undefined, { basePath: '/repo' });
        const data = cell<object>(await wiring.load(universalEvent('/repo/a', null)));
        const { i18n } = data.current as { i18n: any };

        opened(wiring, data);
        expect(i18n.loading).toBe(false);
        await settled(i18n);
        expect(runs).toEqual(['cs:/a']);
      });

      it('switches back at commit from a locale a child load set before it', async () => {
        answering('cs');

        const { wiring, runs } = firstPage();
        const data = cell<object>(await wiring.load(universalEvent('/', null)));
        const { i18n } = data.current as { i18n: any };

        await i18n.setLocale('en');
        opened(wiring, data);
        await settled(i18n);
        expect(i18n.locale).toBe('cs');
        expect(runs).toEqual(['cs:/', 'en:/', 'cs:/']);
      });

      it('commits its answer over a locale a child load is still switching to', async () => {
        answering('cs');

        const { wiring, runs } = firstPage();
        const data = cell<object>(await wiring.load(universalEvent('/', null)));
        const { i18n } = data.current as { i18n: any };

        void i18n.setLocale('en');
        opened(wiring, data);
        await settled(i18n);
        expect(i18n.locale).toBe('cs');
        expect(runs).toEqual(['cs:/', 'en:/', 'cs:/']);
      });

      it('fetches at commit what a child load invalidated before it', async () => {
        answering('cs');

        const { wiring, runs } = firstPage();
        const data = cell<object>(await wiring.load(universalEvent('/', null)));
        const { i18n } = data.current as { i18n: any };

        i18n.invalidate();
        opened(wiring, data);
        await settled(i18n);
        expect(runs).toEqual(['cs:/', 'cs:/']);
        expect(i18n.t('live.value')).toBe('live 2');
      });

      it('fetches at commit a loader that failed soft in the pass', async () => {
        answering('cs');

        let attempts = 0;
        const runs: string[] = [];
        const wiring = setup({
          log: { level: 'error' as const, logger: { error: () => {}, warn: () => {}, debug: () => {} } },
          loaders: [
            {
              locale: 'cs',
              namespace: 'common',
              loader: () => (++attempts === 1 ? Promise.reject(new Error('down')) : Promise.resolve({ greeting: 'Ahoj' })),
            },
            { locale: 'cs', namespace: 'live', cache: false, loader: () => { runs.push('cs'); return Promise.resolve({ value: 'now' }); } },
          ],
        });
        const data = cell<object>(await wiring.load(universalEvent('/', null)));
        const { i18n } = data.current as { i18n: any };

        opened(wiring, data);
        await settled(i18n);
        expect(attempts).toBe(2);
        expect(document.body.innerHTML).toContain('Ahoj');
        expect(runs).toEqual(['cs', 'cs']);
      });

      it('puts back at commit the route a child load moved before it', async () => {
        answering('cs');

        const { wiring, runs } = firstPage();
        const data = cell<object>(await wiring.load(universalEvent('/', null)));
        const { i18n } = data.current as { i18n: any };

        await i18n.setRoute('/elsewhere');
        opened(wiring, data);
        await settled(i18n);
        expect(i18n.snapshot({ records: true }).route).toBe('/');
        expect(runs).toEqual(['cs:/', 'cs:/elsewhere', 'cs:/']);
      });

      // Loaders of one namespace without routes share their description, so
      // none of them has an id, and no snapshot records what they delivered.
      const chunked = (first: () => Promise<Record<string, string>>) => {
        const runs: string[] = [];
        const wiring = setup({
          log: { level: 'error' as const, logger: { error: () => {}, warn: () => {}, debug: () => {} } },
          loaders: [
            { locale: 'cs', namespace: 'common', loader: first },
            { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ extra: 'navic' }) },
            { locale: 'cs', namespace: 'live', cache: false, loader: () => { runs.push('cs'); return Promise.resolve({ value: 'now' }); } },
          ],
        });

        return { wiring, runs };
      };

      it('fetches at commit a loader without an id that failed soft in the pass', async () => {
        answering('cs');

        let attempts = 0;
        const { wiring, runs } = chunked(() => (++attempts === 1 ? Promise.reject(new Error('down')) : Promise.resolve({ greeting: 'Ahoj' })));
        const data = cell<object>(await wiring.load(universalEvent('/', null)));
        const { i18n } = data.current as { i18n: any };

        opened(wiring, data);
        await settled(i18n);
        expect(attempts).toBe(2);
        expect(document.body.innerHTML).toContain('Ahoj');
        expect(runs).toEqual(['cs', 'cs']);
      });

      it('fetches at commit what a child load invalidated of loaders without an id', async () => {
        answering('cs');

        let version = 0;
        const { wiring } = chunked(() => Promise.resolve({ greeting: `v${++version}` }));
        const data = cell<object>(await wiring.load(universalEvent('/', null)));
        const { i18n } = data.current as { i18n: any };

        i18n.invalidate('cs', 'common');
        opened(wiring, data);
        await settled(i18n);
        expect(version).toBe(2);
        expect(document.body.innerHTML).toContain('v2');
      });

      it('loads at commit what a loadConfig() in between brought for the route', async () => {
        answering('cs');

        const runs: string[] = [];
        const wiring = setup({
          loaders: [
            { locale: 'cs', namespace: 'live', routes: ['/live'], cache: false, loader: () => { runs.push('live'); return Promise.resolve({ value: 'now' }); } },
          ],
        });
        const data = cell<object>(await wiring.load(universalEvent('/', null)));
        const { i18n } = data.current as { i18n: any };

        await i18n.loadConfig({
          parser: valueParser,
          loaders: [
            { locale: 'cs', namespace: 'common', loader: () => { runs.push('common'); return Promise.resolve({ greeting: 'Ahoj' }); } },
          ],
        });
        opened(wiring, data);
        await settled(i18n);
        expect(i18n.locale).toBe('cs');
        expect(runs).toEqual(['common']);
        expect(i18n.t('common.greeting')).toBe('Ahoj');
      });

      it('retries at commit a loader a loadConfig() in between brought and that failed soft', async () => {
        answering('cs');

        let attempts = 0;
        const loaders = [
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'Ahoj' }) },
          { locale: 'cs', namespace: 'live', cache: false, loader: () => Promise.resolve({ value: 'now' }) },
        ];
        const wiring = setup({ loaders });
        const data = cell<object>(await wiring.load(universalEvent('/', null)));
        const { i18n } = data.current as { i18n: any };

        await i18n.loadConfig({
          parser: valueParser,
          log: { level: 'error' as const, logger: { error: () => {} } },
          initLocale: 'cs',
          loaders: [
            ...loaders,
            { locale: 'cs', namespace: 'extra', loader: () => (++attempts === 1 ? Promise.reject(new Error('down')) : Promise.resolve({ more: 'Víc' })) },
          ],
        });
        opened(wiring, data);
        await settled(i18n);
        expect(attempts).toBe(2);
        expect(i18n.t('extra.more')).toBe('Víc');
      });

      it('loads at commit after a setLocale() in between that loaded the same request again', async () => {
        answering('cs');

        const runs: string[] = [];
        const wiring = setup({
          loaders: [
            { locale: 'cs', namespace: 'live', cache: false, loader: () => { runs.push('live'); return Promise.resolve({ value: 'now' }); } },
          ],
        });
        const data = cell<object>(await wiring.load(universalEvent('/', null)));
        const { i18n } = data.current as { i18n: any };

        await i18n.setLocale('cs');
        opened(wiring, data);
        await settled(i18n);
        expect(runs).toEqual(['live', 'live', 'live']);
      });

      it('takes the activation in one commit when the app holds `data` in deep state', async () => {
        answering('cs');

        const runs: string[] = [];
        const wiring = setup({
          loaders: [{ locale: 'cs', namespace: 'live', cache: false, loader: () => { runs.push('live'); return Promise.resolve({ value: 'now' }); } }],
        });
        const data = deep<object>(await wiring.load(universalEvent('/', null)));
        const { i18n } = data.current as { i18n: any };
        const loadTranslations = vi.spyOn(i18n, 'loadTranslations');
        const setRoute = vi.spyOn(i18n, 'setRoute');

        opened(wiring, data);
        await settled(i18n);
        expect(runs).toEqual(['live']);
        expect([loadTranslations.mock.calls, setRoute.mock.calls]).toEqual([[], []]);
      });
    });

    // Every later pass preloads: the commit shows what its request delivered
    // and runs no loader that answered.
    describe('a navigation', () => {
      const items = [/^\/item\/(?<id>\d+)$/];

      const navigation = (loaders: any[], extra: Record<string, any> = {}) => {
        const runs: string[] = [];
        const errors: string[] = [];
        const wiring = defineI18n({
          parser: valueParser,
          log: { level: 'error' as const, logger: { error: (message: string) => { errors.push(message); } } as any },
          loaders: loaders.map(({ loader, ...rest }) => ({
            ...rest,
            loader: (props: any) => {
              runs.push(`${rest.locale}:${rest.namespace}:${props.route}`);

              return loader(props);
            },
          })),
          ...extra,
        }) as unknown as Kit.T<any>;

        return { wiring, runs, errors };
      };

      const text = () => document.body.querySelector('p')?.textContent;

      // Every text the layout shows, sampled whenever the DOM changed.
      const painted = () => {
        const states = [text()];
        const observer = new MutationObserver(() => {
          if (text() !== states.at(-1)) states.push(text());
        });

        observer.observe(document.body, { subtree: true, childList: true, characterData: true });
        onTestFinished(() => observer.disconnect());

        return states;
      };

      // The first page, once its first commit settled.
      const opened = async (wiring: Kit.T<any>, data: { current: object }, shown: string) => {
        const { component } = mountLayout(wiring, data);
        const { i18n } = data.current as { i18n: any };

        onTestFinished(() => unmount(component));
        await vi.waitFor(() => expect(text()).toBe(shown));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));

        return i18n;
      };

      const commit = (data: { current: object }, next: object) => {
        data.current = next;
        flushSync();
      };

      it('switches the locale in the commit\'s own flush, running a loader whose source caches once', async () => {
        const { wiring, runs } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'en', namespace: 'common', cache: false, loader: () => Promise.resolve({ greeting: 'common en' }) },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');
        const next = await wiring.load(universalEvent('/', page('/', 'en')));
        const states = painted();

        commit(data, next);
        expect(i18n.locale).toBe('en');
        expect(text()).toBe('common en');
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        expect(states).toEqual(['common cs', 'common en']);
        expect(runs.filter((run) => run.startsWith('en:'))).toEqual(['en:common:/']);
      });

      it('switches in one flush when the app holds `data` in deep state', async () => {
        const { wiring, runs } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'en', namespace: 'common', cache: false, loader: () => Promise.resolve({ greeting: 'common en' }) },
        ]);
        const data = deep<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/', page('/', 'en'))));
        expect(i18n.locale).toBe('en');
        expect(text()).toBe('common en');
        expect(runs.filter((run) => run.startsWith('en:'))).toHaveLength(1);
      });

      it.each([
        ['caches', {}, {}],
        ['caches at its source', { cache: false }, {}],
        ['caches at its source by its config', {}, { cache: false }],
        ['caches for a window of its own', { cache: 60_000 }, {}],
      ])('shows new params of a loader that %s in the commit\'s own flush, one run per navigation', async (_, cache, extra) => {
        const { wiring, runs } = navigation([{
          locale: 'cs', namespace: 'common', routes: items, ...cache,
          loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id}` }),
        }], extra);
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1'))));
        await opened(wiring, data, 'item 1');

        const before = runs.length;
        const next = await wiring.load(universalEvent('/item/2', page('/item/2')));
        const states = painted();

        commit(data, next);
        expect(text()).toBe('item 2');
        await Promise.resolve();
        expect(states).toEqual(['item 1', 'item 2']);
        expect(runs.slice(before)).toEqual(['cs:common:/item/2']);
      });

      it('shows a hovered link at its click, which reuses the hover\'s data, without loading again', async () => {
        const { wiring, runs } = navigation([
          { locale: 'cs', namespace: 'common', routes: items, loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id}` }) },
          { locale: 'cs', namespace: 'live', cache: false, loader: () => Promise.resolve({ value: 'now' }) },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1'))));
        const i18n = await opened(wiring, data, 'item 1');
        const before = runs.length;
        // The hover: SvelteKit keeps its promise and hands the click its result.
        const hovered = await wiring.load(universalEvent('/item/2', page('/item/2')));

        expect(text()).toBe('item 1');

        commit(data, hovered);
        expect(text()).toBe('item 2');
        expect(i18n.t('live.value')).toBe('now');
        expect(i18n.loading).toBe(false);
        expect(runs.slice(before)).toEqual(['cs:common:/item/2', 'cs:live:/item/2']);
      });

      it('shows nothing a hover fetched for what the page shows until its click', async () => {
        let fetched = 0;
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', routes: items, loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id}` }) },
          { locale: 'cs', namespace: 'live', cache: false, loader: () => Promise.resolve({ value: `live ${fetched += 1}` }) },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1'))));
        const i18n = await opened(wiring, data, 'item 1');
        const shown = i18n.t('live.value');
        const hovered = await wiring.load(universalEvent('/item/2', page('/item/2')));

        expect(text()).toBe('item 1');
        expect(i18n.t('live.value')).toBe(shown);

        commit(data, hovered);
        expect(text()).toBe('item 2');
        expect(i18n.t('live.value')).toBe(`live ${fetched}`);
        expect(i18n.t('live.value')).not.toBe(shown);
        expect(i18n.loading).toBe(false);
      });

      it('shows the clicked link when a sibling hover lands while its load is slow', async () => {
        const held: Record<string, () => void> = {};
        const { wiring, runs } = navigation([{
          locale: 'cs', namespace: 'common', routes: items, cache: false,
          loader: ({ params }: any) => new Promise((resolve) => { held[params.id] = () => resolve({ greeting: `item ${params.id}` }); }),
        }]);
        const first = wiring.load(universalEvent('/item/1', page('/item/1')));

        await vi.waitFor(() => expect(held['1']).toBeDefined());
        held['1']();

        const data = cell<object>(await first);
        const { component } = mountLayout(wiring, data);

        onTestFinished(() => unmount(component));
        // The first commit runs it again: no hand-off holds it back.
        held['1']();
        await vi.waitFor(() => expect((data.current as { i18n: any }).i18n.loading).toBe(false));

        const before = runs.length;
        const clicked = wiring.load(universalEvent('/item/2', page('/item/2')));
        const sibling = wiring.load(universalEvent('/item/3', page('/item/3')));

        await vi.waitFor(() => expect(Object.keys(held)).toEqual(['1', '2', '3']));
        held['3']();
        await sibling;
        expect(text()).toBe('item 1');
        held['2']();
        commit(data, await clicked);
        expect(text()).toBe('item 2');
        expect(runs.slice(before)).toEqual(['cs:common:/item/2', 'cs:common:/item/3']);
      });

      it.each([
        ['caches', {}, {}],
        ['caches at its source', { cache: false }, {}],
        ['caches for no time', {}, { cache: 0 }],
        ['caches for no time of its own', { cache: 0 }, {}],
        ['caches at its source by its config', {}, { cache: false }],
      ])('shows the clicked link of a loader that %s when a sibling hover lands between its load and its commit', async (_, cache, extra) => {
        // SvelteKit awaits `onNavigate` callbacks between the two.
        const { wiring, runs } = navigation([{
          locale: 'cs', namespace: 'common', routes: items, ...cache,
          loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id}` }),
        }], extra);
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1'))));
        await opened(wiring, data, 'item 1');

        const before = runs.length;
        const clicked = await wiring.load(universalEvent('/item/2', page('/item/2')));

        await wiring.load(universalEvent('/item/3', page('/item/3')));
        expect(text()).toBe('item 1');
        commit(data, clicked);
        expect(text()).toBe('item 2');
        expect(runs.slice(before)).toEqual(['cs:common:/item/2', 'cs:common:/item/3']);
      });

      it('loads at the commit for the locale an app setLocale() chose between the hover and the click', async () => {
        const { wiring, runs } = navigation([
          { locale: 'cs', namespace: 'common', cache: false, loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'en', namespace: 'common', cache: false, loader: () => Promise.resolve({ greeting: 'common en' }) },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/a', page('/a'))));
        const i18n = await opened(wiring, data, 'common cs');
        const next = await wiring.load(universalEvent('/b', page('/b')));

        await i18n.setLocale('en');
        flushSync();
        expect(text()).toBe('common en');

        const before = runs.length;

        commit(data, next);
        await vi.waitFor(() => expect(i18n.snapshot({ records: true }).route).toBe('/b'));
        expect(i18n.locale).toBe('en');
        expect(text()).toBe('common en');
        expect(runs.slice(before)).toEqual(['en:common:/b']);
      });

      it('judges an expired window at the load and shows its refetch at the commit, running once', async () => {
        const { wiring, runs } = navigation([
          { locale: 'cs', namespace: 'common', routes: items, loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id}` }) },
        ], { cache: 0 });
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1'))));
        const i18n = await opened(wiring, data, 'item 1');
        const before = runs.length;
        const next = await wiring.load(universalEvent('/item/2', page('/item/2')));

        commit(data, next);
        expect(text()).toBe('item 2');
        expect(i18n.loading).toBe(false);
        expect(runs.slice(before)).toEqual(['cs:common:/item/2']);
      });

      it('loads again at the commit what an invalidate() between the load and the commit covers', async () => {
        let version = 0;
        const { wiring, runs } = navigation([
          { locale: 'cs', namespace: 'common', cache: false, loader: () => Promise.resolve({ greeting: `v${++version}` }) },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/a', page('/a'))));
        const i18n = await opened(wiring, data, 'v1');
        const before = runs.length;
        const next = await wiring.load(universalEvent('/b', page('/b')));

        i18n.invalidate();
        commit(data, next);
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        expect(text()).toBe('v3');
        expect(runs.slice(before)).toEqual(['cs:common:/b', 'cs:common:/b']);
      });

      describe('an invalidateAll() while a load of a loader whose source caches is in flight', () => {
        // Each run answers with the source's version as the run starts; the
        // run `holding()` returns the release of waits for it.
        const moving = () => {
          const source = { version: 1, fail: false, hold: undefined as Promise<void> | undefined };
          const { wiring, runs } = navigation([{
            locale: 'cs', namespace: 'common', routes: items, cache: false,
            loader: async ({ params }: any) => {
              const { version, fail, hold } = source;

              if (fail) throw new Error('down');
              source.hold = undefined;
              await hold;

              return { greeting: `item ${params.id} v${version}` };
            },
          }]);
          const holding = () => {
            let release!: () => void;

            source.hold = new Promise<void>((resolve) => { release = resolve; });

            return release;
          };

          return { wiring, runs, source, holding };
        };

        it('ends on the source after the invalidation, the commit\'s own fetch still in flight', async () => {
          const { wiring, source, holding } = moving();
          const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1'))));
          const i18n = await opened(wiring, data, 'item 1 v1');

          // The navigation's load: the loader fails soft, so the commit fetches it.
          source.fail = true;

          const next = await wiring.load(universalEvent('/item/2', page('/item/2')));

          source.fail = false;

          const release = holding();

          commit(data, next);
          // The source moves, and the app invalidates: SvelteKit runs the load again and commits it.
          source.version = 2;

          const again = wiring.load(universalEvent('/item/2', page('/item/2')));

          release();
          commit(data, await again);
          await vi.waitFor(() => expect(text()).toBe('item 2 v2'));
          await vi.waitFor(() => expect(i18n.loading).toBe(false));
        });

        it('ends on the source after the second of two, the first one\'s load still in flight', async () => {
          const { wiring, source, holding } = moving();
          const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1'))));
          const i18n = await opened(wiring, data, 'item 1 v1');

          commit(data, await wiring.load(universalEvent('/item/2', page('/item/2'))));
          expect(text()).toBe('item 2 v1');

          const release = holding();
          // SvelteKit drops the first one's result once the second one starts.
          const first = wiring.load(universalEvent('/item/2', page('/item/2')));

          source.version = 2;

          const second = wiring.load(universalEvent('/item/2', page('/item/2')));

          release();
          await first;
          commit(data, await second);
          await vi.waitFor(() => expect(text()).toBe('item 2 v2'));
          await vi.waitFor(() => expect(i18n.loading).toBe(false));
        });
      });

      it.each([
        ['invalidateAll()', '/'],
        ['use:enhance\'s invalidateAll() after an action', '/'],
        ['a search-param navigation', '/?q=2'],
      ])('runs a loader whose source caches once on %s of the server-rendered first page', async (_, path) => {
        let version = 0;
        const { wiring, runs } = navigation([
          { locale: 'cs', namespace: 'common', cache: false, loader: () => Promise.resolve({ greeting: `v${++version}` }) },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/', page('/', 'cs', { cs: { common: { greeting: 'server' } } }))));
        const i18n = await opened(wiring, data, 'server');

        expect(runs).toEqual([]);

        // A data request: the server sends the locale and the route, no tables.
        const states = painted();

        commit(data, await wiring.load(universalEvent(path, page('/'))));
        expect(text()).toBe('v1');
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        expect(states).toEqual(['server', 'v1']);
        expect(runs).toEqual(['cs:common:/']);
      });

      it.each([
        ['caches', {}],
        ['caches at its source', { cache: false }],
      ])('shows each page of a loader that %s in its commit\'s flush on back and forward', async (_, cache) => {
        const { wiring, runs } = navigation([{
          locale: 'cs', namespace: 'common', routes: items, ...cache,
          loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id}` }),
        }]);
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1'))));
        await opened(wiring, data, 'item 1');

        const before = runs.length;

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2'))));
        expect(text()).toBe('item 2');
        // Back: SvelteKit runs the load again.
        commit(data, await wiring.load(universalEvent('/item/1', page('/item/1'))));
        expect(text()).toBe('item 1');
        // Forward.
        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2'))));
        expect(text()).toBe('item 2');
        expect(runs.slice(before)).toEqual(['cs:common:/item/2', 'cs:common:/item/1', 'cs:common:/item/2']);
      });

      it.each([
        ['caches', {}],
        ['caches at its source', { cache: false }],
      ])('fetches at the commit only a loader that %s and failed soft in the load', async (_, cache) => {
        let fail = true;
        const { wiring, runs } = navigation([
          {
            locale: 'cs', namespace: 'common', routes: items, ...cache,
            loader: ({ params }: any) => (params.id === '2' && fail ? Promise.reject(new Error('down')) : Promise.resolve({ greeting: `item ${params.id}` })),
          },
          { locale: 'cs', namespace: 'live', cache: false, loader: () => Promise.resolve({ value: 'now' }) },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1'))));
        const i18n = await opened(wiring, data, 'item 1');
        const before = runs.length;
        const next = await wiring.load(universalEvent('/item/2', page('/item/2')));

        fail = false;
        commit(data, next);
        await vi.waitFor(() => expect(text()).toBe('item 2'));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        expect(runs.slice(before)).toEqual(['cs:common:/item/2', 'cs:live:/item/2', 'cs:common:/item/2']);
      });

      it('reports a commit whose data fails to apply, and keeps the page', async () => {
        const { wiring, errors } = navigation([{
          locale: 'cs', namespace: 'common', routes: items, cache: false,
          loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id}` }),
        }], {
          preprocess: (input: any) => {
            if (JSON.stringify(input).includes('item 2')) throw new Error('broken');

            return Object.fromEntries(Object.entries(input).flatMap(([namespace, keys]: [string, any]) => Object.entries(keys).map(([key, value]) => [`${namespace}.${key}`, value])));
          },
        });
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1'))));
        await opened(wiring, data, 'item 1');

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2'))));
        expect(text()).toBe('item 1');
        expect(errors).toContain('[i18n]: Failed to load translations for \'cs\' locale and \'/item/2\' route.');

        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3'))));
        expect(text()).toBe('item 3');
      });

      it('switches back at the next answer after a switch whose data failed to apply', async () => {
        const { wiring, errors, runs } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'en', namespace: 'common', routes: items, loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id} en` }) },
          { locale: 'en', namespace: 'common', routes: ['/about'], loader: () => Promise.resolve({ greeting: 'about en' }) },
        ], {
          preprocess: (input: any) => {
            if (JSON.stringify(input).includes('item 2 en')) throw new Error('broken');

            return Object.fromEntries(Object.entries(input).flatMap(([namespace, keys]: [string, any]) => Object.entries(keys).map(([key, value]) => [`${namespace}.${key}`, value])));
          },
        });
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1', 'en'))));
        const i18n = await opened(wiring, data, 'item 1 en');

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        await vi.waitFor(() => expect(text()).toBe('common cs'));

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        expect(errors).toContain('[i18n]: Failed to load translations for \'en\' locale and \'/item/2\' route.');
        await new Promise((resolve) => { setTimeout(resolve); });

        // The failed switch is over: the preload is one of the locale shown.
        const before = runs.length;

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        expect(i18n.locale).toBe('cs');
        expect(text()).toBe('common cs');
        expect(runs.slice(before)).toEqual([]);
      });

      it('leaves the next commit to switch after a switch whose data failed to apply, though the client set the locale shown', async () => {
        const { wiring, runs } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'en', namespace: 'common', routes: items, loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id} en` }) },
          { locale: 'en', namespace: 'common', routes: ['/about'], loader: () => Promise.resolve({ greeting: 'about en' }) },
        ], {
          preprocess: (input: any) => {
            if (JSON.stringify(input).includes('item 2 en')) throw new Error('broken');

            return Object.fromEntries(Object.entries(input).flatMap(([namespace, keys]: [string, any]) => Object.entries(keys).map(([key, value]) => [`${namespace}.${key}`, value])));
          },
        });
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1', 'en'))));
        const i18n = await opened(wiring, data, 'item 1 en');

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        await vi.waitFor(() => expect(text()).toBe('common cs'));
        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        await i18n.setLocale('cs');
        await new Promise((resolve) => { setTimeout(resolve); });

        const before = runs.length;

        commit(data, await wiring.load(universalEvent('/item/4', page('/item/4', 'en'))));
        expect(i18n.locale).toBe('en');
        expect(text()).toBe('item 4 en');
        expect(runs.slice(before)).toEqual(['en:common:/item/4']);
      });

      const throwsOn = (shown: string) => ({
        preprocess: (input: any) => {
          if (JSON.stringify(input).includes(shown)) throw new Error('broken');

          return Object.fromEntries(Object.entries(input).flatMap(([namespace, keys]: [string, any]) => Object.entries(keys).map(([key, value]) => [`${namespace}.${key}`, value])));
        },
      });

      // Fails soft as a navigation's preload runs it, then waits for the test,
      // so the commit's switch fetches it and stays under way.
      const gated = (greeting: string) => {
        const gates: Array<() => void> = [];
        let calls = 0;
        const loader = () => {
          calls += 1;

          return calls === 1
            ? Promise.reject(new Error('down'))
            : new Promise((resolve) => { gates.push(() => resolve({ greeting })); });
        };

        return { loader, open: () => gates.splice(0).forEach((open) => open()) };
      };

      it('lands the switch still under way when a later switch\'s data failed to apply', async () => {
        const de = gated('common de');
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'de', namespace: 'common', loader: de.loader },
          { locale: 'en', namespace: 'common', routes: items, loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id} en` }) },
          { locale: 'en', namespace: 'common', routes: ['/about'], loader: () => Promise.resolve({ greeting: 'about en' }) },
        ], throwsOn('item 2 en'));
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1', 'en'))));
        const i18n = await opened(wiring, data, 'item 1 en');

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        await vi.waitFor(() => expect(text()).toBe('common cs'));
        commit(data, await wiring.load(universalEvent('/x', page('/x', 'de'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        de.open();
        await vi.waitFor(() => expect(i18n.locale).toBe('de'));

        commit(data, await wiring.load(universalEvent('/y', page('/y', 'de'))));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        expect(i18n.locale).toBe('de');
        expect(text()).toBe('common de');
      });

      it('switches at the next commit answered as a switch to the active locale whose data failed to apply, after the switch under way landed', async () => {
        const cs = gated('common cs');
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: cs.loader },
          { locale: 'en', namespace: 'common', routes: items, loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id} en` }) },
          { locale: 'en', namespace: 'common', routes: ['/about'], loader: () => Promise.resolve({ greeting: 'about en' }) },
        ], throwsOn('item 2 en'));
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1', 'en'))));
        const i18n = await opened(wiring, data, 'item 1 en');

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        cs.open();
        await vi.waitFor(() => expect(i18n.locale).toBe('cs'));

        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'en'))));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        expect(i18n.locale).toBe('en');
        expect(text()).toBe('item 3 en');
      });

      it('keeps the answer a later commit stays on when a switch to the locale it started from fails to apply', async () => {
        const extra = gated('BROKEN');
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'en', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common en' }) },
          {
            locale: 'en', namespace: 'extra', cache: false,
            loader: ({ route }: any) => (route === '/item/2' ? extra.loader() : Promise.resolve({ greeting: 'fine' })),
          },
        ], throwsOn('BROKEN'));
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        await i18n.setLocale('en');
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        extra.open();
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        expect(i18n.locale).toBe('en');

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        await vi.waitFor(() => expect(i18n.locale).toBe('cs'));
        expect(text()).toBe('common cs');
      });

      it.each([
        ['its data fails to apply', (resolve: (data: unknown) => void) => { resolve({ greeting: 'item 2 en' }); }],
        ['a loader throws control flow', (_: unknown, reject: (reason: unknown) => void) => { reject({ status: 404, body: { message: 'Not found' } }); }],
      ])('switches at a commit preloaded while a switch was under way, after that switch failed as %s', async (_, settle) => {
        const gates: Array<() => void> = [];
        let calls = 0;
        const item = ({ params }: any) => {
          if (params.id !== '2') return Promise.resolve({ greeting: `item ${params.id} en` });

          calls += 1;

          return calls === 1
            ? Promise.reject(new Error('down'))
            : new Promise((resolve, reject) => { gates.push(() => settle(resolve, reject)); });
        };
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'en', namespace: 'common', routes: items, loader: item },
        ], throwsOn('item 2 en'));
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });

        const hovered = await wiring.load(universalEvent('/item/3', page('/item/3', 'en')));

        gates.splice(0).forEach((open) => open());
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(i18n.locale).toBe('cs');

        commit(data, hovered);
        await vi.waitFor(() => expect(i18n.locale).toBe('en'));
        expect(text()).toBe('item 3 en');
      });

      it.each([
        ['its data fails to apply', (resolve: (data: unknown) => void) => { resolve({ greeting: 'item 2 en' }); }],
        ['a loader throws control flow', (_: unknown, reject: (reason: unknown) => void) => { reject({ status: 404, body: { message: 'Not found' } }); }],
      ])('switches at a commit preloaded while a switch was under way behind another, after that switch failed as %s', async (_, settle) => {
        const de = gated('common de');
        const gates: Array<() => void> = [];
        let calls = 0;
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'de', namespace: 'common', loader: de.loader },
          {
            locale: 'en', namespace: 'common', routes: items,
            loader: ({ params }: any) => {
              if (params.id !== '2') return Promise.resolve({ greeting: `item ${params.id} en` });

              calls += 1;

              return calls === 1
                ? Promise.reject(new Error('down'))
                : new Promise((resolve, reject) => { gates.push(() => settle(resolve, reject)); });
            },
          },
        ], throwsOn('item 2 en'));
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/de', page('/de', 'de'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });

        const hovered = await wiring.load(universalEvent('/item/3', page('/item/3', 'en')));

        gates.splice(0).forEach((open) => open());
        await new Promise((resolve) => { setTimeout(resolve); });
        de.open();
        await vi.waitFor(() => expect(i18n.locale).toBe('de'));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));

        commit(data, hovered);
        await vi.waitFor(() => expect(i18n.locale).toBe('en'));
        expect(text()).toBe('item 3 en');
      });

      it('keeps a client setLocale() made after a switch failed at a commit preloaded while it was under way', async () => {
        const gates: Array<() => void> = [];
        let calls = 0;
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'de', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common de' }) },
          {
            locale: 'en', namespace: 'common', routes: items,
            loader: ({ params }: any) => {
              if (params.id !== '2') return Promise.resolve({ greeting: `item ${params.id} en` });

              calls += 1;

              return calls === 1
                ? Promise.reject(new Error('down'))
                : new Promise((resolve) => { gates.push(() => resolve({ greeting: 'item 2 en' })); });
            },
          },
        ], throwsOn('item 2 en'));
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });

        const hovered = await wiring.load(universalEvent('/item/3', page('/item/3', 'en')));

        gates.splice(0).forEach((open) => open());
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await i18n.setLocale('de');

        commit(data, hovered);
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        expect(i18n.locale).toBe('de');
        expect(text()).toBe('common de');
      });

      it('switches at a commit preloaded while a switch was under way whose locale a later stay landed before it failed', async () => {
        const gates: Array<() => void> = [];
        let calls = 0;
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          {
            locale: 'en', namespace: 'common', cache: false,
            loader: ({ route }: any) => {
              if (route !== '/item/2') return Promise.resolve({ greeting: 'common en' });

              calls += 1;

              return calls === 1
                ? Promise.reject(new Error('down'))
                : new Promise((resolve) => { gates.push(() => resolve({ greeting: 'BROKEN' })); });
            },
          },
          { locale: 'fr', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common fr' }) },
        ], throwsOn('BROKEN'));
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });

        const hovered = await wiring.load(universalEvent('/fr', page('/fr', 'fr')));

        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'en'))));
        await vi.waitFor(() => expect(i18n.locale).toBe('en'));
        gates.splice(0).forEach((open) => open());
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(i18n.locale).toBe('en');

        commit(data, hovered);
        await vi.waitFor(() => expect(i18n.locale).toBe('fr'));
        expect(text()).toBe('common fr');
      });

      it('keeps the answer a stay committed while a switch was under way lands after a later stay failed', async () => {
        const gates: Record<string, () => void> = {};
        const counts: Record<string, number> = {};
        const notFound: unknown = { status: 404, body: { message: 'Not found' } };
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          {
            locale: 'en', namespace: 'common', routes: items,
            loader: async ({ params }: any) => {
              counts[params.id] = (counts[params.id] ?? 0) + 1;

              if (counts[params.id] === 1) throw new Error('down');
              if (params.id === '4') throw notFound;

              return new Promise((resolve) => { gates[params.id] = () => resolve({ greeting: `item ${params.id} en` }); });
            },
          },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/4', page('/item/4', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        gates['2']();
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(i18n.locale).toBe('cs');
        gates['3']();
        await vi.waitFor(() => expect(i18n.locale).toBe('en'));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        await vi.waitFor(() => expect(i18n.locale).toBe('cs'));
        expect(text()).toBe('common cs');
      });

      it('keeps the answer of a switch still under way after a stay committed meanwhile failed', async () => {
        const gates: Array<() => void> = [];
        const counts: Record<string, number> = {};
        const notFound: unknown = { status: 404, body: { message: 'Not found' } };
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          {
            locale: 'en', namespace: 'common', routes: items,
            loader: async ({ params }: any) => {
              counts[params.id] = (counts[params.id] ?? 0) + 1;

              if (counts[params.id] === 1) throw new Error('down');
              if (params.id === '3') throw notFound;

              return new Promise((resolve) => { gates.push(() => resolve({ greeting: `item ${params.id} en` })); });
            },
          },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(gates).toHaveLength(1);
        commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        gates.splice(0).forEach((open) => open());
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });

        expect(i18n.locale).toBe('cs');
        expect(text()).toBe('common cs');
      });

      it('keeps a client locale set after a switch reached its locale despite a stay that failed meanwhile', async () => {
        const gates: Array<() => void> = [];
        const counts: Record<string, number> = {};
        const notFound: unknown = { status: 404, body: { message: 'Not found' } };
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'de', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common de' }) },
          { locale: 'en', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common en' }) },
          {
            locale: 'en', namespace: 'item', routes: items,
            loader: async ({ params }: any) => {
              counts[params.id] = (counts[params.id] ?? 0) + 1;

              if (counts[params.id] === 1) throw new Error('down');
              if (params.id === '3') throw notFound;

              return new Promise((resolve) => { gates.push(() => resolve({ title: `item ${params.id}` })); });
            },
          },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        gates.splice(0).forEach((open) => open());
        await vi.waitFor(() => expect(i18n.locale).toBe('en'));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });
        await i18n.setLocale('de');

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'en'))));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });

        expect(i18n.locale).toBe('de');
        expect(text()).toBe('common de');
      });

      it('switches at the next commit after a switch, a stay committed while it was under way and a stay committed after it failed all failed', async () => {
        const held: Record<string, Array<(reason: unknown) => void>> = {};
        const counts: Record<string, number> = {};
        const notFound: unknown = { status: 404, body: { message: 'Not found' } };
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'en', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common en' }) },
          {
            locale: 'en', namespace: 'item', routes: items,
            loader: async ({ params }: any) => {
              counts[params.id] = (counts[params.id] ?? 0) + 1;

              if (params.id === '4') throw notFound;
              if (counts[params.id] === 1) throw new Error('down');

              return new Promise((_, reject) => { (held[params.id] ??= []).push(reject); });
            },
          },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        held['2'].shift()!(notFound);
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(i18n.locale).toBe('cs');
        commit(data, await wiring.load(universalEvent('/item/4', page('/item/4', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        held['3'].shift()!(notFound);
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(i18n.locale).toBe('cs');

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'en'))));
        await vi.waitFor(() => expect(i18n.locale).toBe('en'));
        expect(text()).toBe('common en');
      });

      it('keeps a client locale set back to where a switch started after a commit that did not carry that switch on', async () => {
        const held: Record<string, Array<{ resolve: (value: unknown) => void; reject: (reason: unknown) => void }>> = {};
        const counts: Record<string, number> = {};
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'de', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common de' }) },
          { locale: 'en', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common en' }) },
          {
            locale: 'en', namespace: 'item', routes: [/^\/item\//],
            loader: async ({ route }: any) => {
              counts[route] = (counts[route] ?? 0) + 1;

              if (counts[route] === 1) throw new Error('down');

              return new Promise((resolve, reject) => { (held[route] ??= []).push({ resolve, reject }); });
            },
          },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        held['/item/2'].shift()!.reject({ status: 404, body: { message: 'Not found' } });
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(i18n.locale).toBe('cs');

        await i18n.setLocale('de');
        commit(data, await wiring.load(universalEvent('/about', page('/about', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        await i18n.setLocale('cs');
        commit(data, await wiring.load(universalEvent('/about', page('/about', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        held['/item/3'].shift()!.resolve({ title: 'item 3' });
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'en'))));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });

        expect(i18n.locale).toBe('cs');
        expect(text()).toBe('common cs');
      });

      describe('when an undo lands the locale switched to after its switch and stays settled', () => {
        const undoPending = async () => {
          const held: Record<string, Array<{ resolve: (value: unknown) => void; reject: (reason: unknown) => void }>> = {};
          const counts: Record<string, number> = {};
          const { wiring } = navigation([
            { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
            { locale: 'de', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common de' }) },
            { locale: 'en', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common en' }) },
            {
              locale: 'en', namespace: 'item', routes: items,
              loader: async ({ params }: any) => {
                counts[params.id] = (counts[params.id] ?? 0) + 1;

                if (counts[params.id] === 1) throw new Error('down');

                return new Promise((resolve, reject) => { (held[params.id] ??= []).push({ resolve, reject }); });
              },
            },
          ]);
          const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
          const i18n = await opened(wiring, data, 'common cs');

          commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
          await new Promise((resolve) => { setTimeout(resolve); });
          commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'en'))));
          await new Promise((resolve) => { setTimeout(resolve); });
          held['2'].shift()!.reject(new Error('down'));
          await new Promise((resolve) => { setTimeout(resolve); });
          held['3'].shift()!.reject({ status: 404, body: { message: 'Not found' } });
          await vi.waitFor(() => expect(held['2']).toHaveLength(1));
          await new Promise((resolve) => { setTimeout(resolve); });
          expect(i18n.locale).toBe('cs');

          return { data, i18n, wiring, land: () => held['2'].shift()!.resolve({ title: 'item 2' }) };
        };

        const undoLands = async () => {
          const { data, i18n, wiring, land } = await undoPending();

          land();
          await vi.waitFor(() => expect(i18n.locale).toBe('en'));
          await vi.waitFor(() => expect(i18n.loading).toBe(false));

          return { data, i18n, wiring };
        };

        it('switches at a commit whose answer changed', async () => {
          const { data, i18n, wiring } = await undoLands();

          commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
          await vi.waitFor(() => expect(i18n.locale).toBe('cs'));
          expect(text()).toBe('common cs');
        });

        it('switches at a commit whose answer changed after a stale commit in the flush the undo landed in', async () => {
          const { data, i18n, wiring, land } = await undoPending();
          const stale = await wiring.load(universalEvent('/about', page('/about', 'en')));

          land();
          for (let spins = 0; i18n.locale !== 'en' && spins < 100; spins += 1) await Promise.resolve();
          expect(i18n.locale).toBe('en');
          expect(document.documentElement.lang).toBe('cs');
          commit(data, stale);
          await vi.waitFor(() => expect(i18n.loading).toBe(false));

          commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
          await vi.waitFor(() => expect(i18n.locale).toBe('cs'));
          expect(text()).toBe('common cs');
        });

        it('keeps a client locale set afterwards at a commit whose answer did not change', async () => {
          const { data, i18n, wiring } = await undoLands();

          await i18n.setLocale('de');
          commit(data, await wiring.load(universalEvent('/about', page('/about', 'en'))));
          await vi.waitFor(() => expect(i18n.loading).toBe(false));
          await new Promise((resolve) => { setTimeout(resolve); });

          expect(i18n.locale).toBe('de');
          expect(text()).toBe('common de');
        });
      });

      it('switches at a commit whose answer changed while a stay committed during the switch is still under way after another failed', async () => {
        const gates: Record<string, () => void> = {};
        const counts: Record<string, number> = {};
        const notFound: unknown = { status: 404, body: { message: 'Not found' } };
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          {
            locale: 'en', namespace: 'common', routes: items,
            loader: async ({ params }: any) => {
              counts[params.id] = (counts[params.id] ?? 0) + 1;

              if (counts[params.id] === 1) throw new Error('down');
              if (params.id === '4') throw notFound;

              return new Promise((resolve) => { gates[params.id] = () => resolve({ greeting: `item ${params.id} en` }); });
            },
          },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/4', page('/item/4', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        gates['2']();
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(i18n.locale).toBe('cs');

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        gates['3']();
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });

        expect(i18n.locale).toBe('cs');
        expect(text()).toBe('common cs');
      });

      it('keeps a client locale set while a switch was under way when that switch fails after a later commit', async () => {
        const broken = gated('BROKEN');
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'de', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common de' }) },
          { locale: 'en', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common en' }) },
          { locale: 'en', namespace: 'item', routes: [/^\/item\/2$/], loader: broken.loader },
        ], throwsOn('BROKEN'));
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        await i18n.setLocale('de');
        commit(data, await wiring.load(universalEvent('/about', page('/about', 'en'))));
        broken.open();
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });

        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'en'))));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });

        expect(i18n.locale).toBe('de');
        expect(text()).toBe('common de');
      });

      it('keeps a client locale a switch to it failed to apply when the next commit answers the previous one', async () => {
        let calls = 0;
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'de', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common de' }) },
          {
            locale: 'de', namespace: 'item', routes: items,
            loader: () => {
              calls += 1;

              return calls === 1 ? Promise.reject(new Error('down')) : Promise.resolve({ title: 'BROKEN' });
            },
          },
        ], throwsOn('BROKEN'));
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        await i18n.setLocale('de');
        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'de'))));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(calls).toBe(2);

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });

        expect(i18n.locale).toBe('de');
        expect(text()).toBe('common de');
      });

      it('preloads the active locale, not the answer of a switch that failed, for an unmarked prerendered page', async () => {
        let calls = 0;
        const notFound: unknown = { status: 404, body: { message: 'Not found' } };
        const { wiring, runs } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          {
            locale: 'en', namespace: 'common', routes: items,
            loader: async () => {
              calls += 1;

              if (calls === 1) throw new Error('down');

              throw notFound;
            },
          },
          { locale: 'cs', namespace: 'page', routes: ['/p'], loader: () => Promise.resolve({ title: 'p cs' }) },
          { locale: 'en', namespace: 'page', routes: ['/p'], loader: () => Promise.resolve({ title: 'p en' }) },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(i18n.locale).toBe('cs');

        await wiring.load(universalEvent('/p', prerendered('/p', 'cs', false)));

        expect(runs).toContain('cs:page:/p');
        expect(runs).not.toContain('en:page:/p');
      });

      it('switches at a commit preloaded while a switch was under way behind another, after both failed', async () => {
        const gates: Array<() => void> = [];
        const counts: Record<string, number> = {};
        const notFound: unknown = { status: 404, body: { message: 'Not found' } };
        const failing = (data: (key: string) => unknown) => async ({ locale, params }: any) => {
          const key = `${locale} ${params.id}`;

          counts[key] = (counts[key] ?? 0) + 1;

          if (counts[key] === 1) throw new Error('down');
          if (locale === 'de' || params.id === '2') {
            await new Promise<void>((resolve) => { gates.push(resolve); });
            throw notFound;
          }

          return data(key);
        };
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'de', namespace: 'common', loader: failing(() => ({ greeting: 'common de' })) },
          { locale: 'en', namespace: 'common', routes: items, loader: failing((key) => ({ greeting: `item ${key.split(' ')[1]} en` })) },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/de', page('/de', 'de'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });

        const hovered = await wiring.load(universalEvent('/item/3', page('/item/3', 'en')));

        expect(gates).toHaveLength(2);
        gates[1]();
        await new Promise((resolve) => { setTimeout(resolve); });
        gates[0]();
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(i18n.locale).toBe('cs');

        commit(data, hovered);
        await vi.waitFor(() => expect(i18n.locale).toBe('en'));
        expect(text()).toBe('item 3 en');
      });

      it('switches nothing at a prerendered commit preloaded while a switch that failed was under way', async () => {
        const gates: Array<() => void> = [];
        let calls = 0;
        const notFound: unknown = { status: 404, body: { message: 'Not found' } };
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          {
            locale: 'en', namespace: 'common', routes: items,
            loader: ({ params }: any) => {
              if (params.id !== '2') return Promise.resolve({ greeting: `item ${params.id} en` });

              calls += 1;

              return calls === 1
                ? Promise.reject(new Error('down'))
                : new Promise<void>((resolve) => { gates.push(resolve); }).then(() => { throw notFound; });
            },
          },
          { locale: 'en', namespace: 'common', routes: ['/p'], loader: () => Promise.resolve({ greeting: 'p en' }) },
        ]);
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });

        const hovered = await wiring.load(universalEvent('/p', prerendered('/p', 'cs', false)));

        gates.splice(0).forEach((open) => open());
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(i18n.locale).toBe('cs');

        commit(data, hovered);
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(i18n.locale).toBe('cs');
        expect(text()).toBe('common cs');
      });

      it('leaves the answer to the next commit when a stay committed while a switch was under way fails with it', async () => {
        const gates: Array<() => void> = [];
        let calls = 0;
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'en', namespace: 'common', routes: items, loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id} en` }) },
          {
            locale: 'en', namespace: 'extra', cache: false,
            loader: () => {
              calls += 1;

              if (calls > 4) return Promise.resolve({ greeting: 'fine' });

              return calls % 2 === 1
                ? Promise.reject(new Error('down'))
                : new Promise((resolve) => { gates.push(() => resolve({ greeting: 'BROKEN' })); });
            },
          },
        ], throwsOn('BROKEN'));
        const data = cell<object>(await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        const i18n = await opened(wiring, data, 'common cs');

        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(gates).toHaveLength(2);
        gates.splice(0).forEach((open) => open());
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(i18n.locale).toBe('cs');

        commit(data, await wiring.load(universalEvent('/item/4', page('/item/4', 'en'))));
        await vi.waitFor(() => expect(i18n.locale).toBe('en'));
        expect(text()).toBe('item 4 en');
      });

      it('shows the page a switch whose data failed to apply committed to in the locale it switched from', async () => {
        const { wiring } = navigation([
          { locale: 'cs', namespace: 'common', routes: items, loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id} cs` }) },
          { locale: 'en', namespace: 'common', routes: items, loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id} en` }) },
        ], throwsOn('item 2 en'));
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1', 'en'))));
        const i18n = await opened(wiring, data, 'item 1 en');

        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'cs'))));
        await vi.waitFor(() => expect(text()).toBe('item 3 cs'));
        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await vi.waitFor(() => expect(text()).toBe('item 2 cs'));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        expect(i18n.locale).toBe('cs');
      });

      it('switches at the next answer after a switch whose data failed to apply, so a client setLocale() back stands once it lands', async () => {
        const { wiring, runs } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'en', namespace: 'common', routes: items, loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id} en` }) },
          { locale: 'en', namespace: 'common', routes: ['/about'], loader: () => Promise.resolve({ greeting: 'about en' }) },
        ], {
          preprocess: (input: any) => {
            if (JSON.stringify(input).includes('item 2 en')) throw new Error('broken');

            return Object.fromEntries(Object.entries(input).flatMap(([namespace, keys]: [string, any]) => Object.entries(keys).map(([key, value]) => [`${namespace}.${key}`, value])));
          },
        });
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1', 'en'))));
        const i18n = await opened(wiring, data, 'item 1 en');

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        await vi.waitFor(() => expect(text()).toBe('common cs'));
        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        await new Promise((resolve) => { setTimeout(resolve); });
        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'en'))));
        expect(text()).toBe('item 3 en');
        await i18n.setLocale('cs');
        await new Promise((resolve) => { setTimeout(resolve); });

        const before = runs.length;

        commit(data, await wiring.load(universalEvent('/item/4', page('/item/4', 'en'))));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        expect(i18n.locale).toBe('cs');
        expect(text()).toBe('common cs');
        expect(runs.slice(before)).toEqual([]);
      });

      it('preloads the answer of a switch whose data failed to apply at the next navigation, and shows it in that commit\'s flush', async () => {
        const { wiring, runs } = navigation([
          { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'common cs' }) },
          { locale: 'en', namespace: 'common', routes: items, loader: ({ params }: any) => Promise.resolve({ greeting: `item ${params.id} en` }) },
          { locale: 'en', namespace: 'common', routes: ['/about'], loader: () => Promise.resolve({ greeting: 'about en' }) },
        ], {
          preprocess: (input: any) => {
            if (JSON.stringify(input).includes('item 2 en')) throw new Error('broken');

            return Object.fromEntries(Object.entries(input).flatMap(([namespace, keys]: [string, any]) => Object.entries(keys).map(([key, value]) => [`${namespace}.${key}`, value])));
          },
        });
        const data = cell<object>(await wiring.load(universalEvent('/item/1', page('/item/1', 'en'))));
        const i18n = await opened(wiring, data, 'item 1 en');

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        await vi.waitFor(() => expect(text()).toBe('common cs'));
        commit(data, await wiring.load(universalEvent('/item/2', page('/item/2', 'en'))));
        // SvelteKit starts the next load a task later.
        await new Promise((resolve) => { setTimeout(resolve); });

        const before = runs.length;

        commit(data, await wiring.load(universalEvent('/item/3', page('/item/3', 'en'))));
        expect(i18n.locale).toBe('en');
        expect(text()).toBe('item 3 en');
        expect(runs.slice(before)).toEqual(['en:common:/item/3']);

        commit(data, await wiring.load(universalEvent('/about', page('/about', 'cs'))));
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        expect(i18n.locale).toBe('cs');
        expect(text()).toBe('common cs');
      });
    });
  });

  describe('a `required` loader that fails', () => {
    const cause = new Error('offline');

    const failing = (state: { offline: boolean }) => ({
      loaders: [
        { locale: ['en', 'cs'], namespace: 'common', loader: () => Promise.resolve({ greeting: 'Hello' }) },
        {
          locale: 'cs',
          namespace: 'about',
          routes: ['/about'],
          required: true,
          loader: async () => {
            if (state.offline) throw cause;

            return { title: 'O nás' };
          },
        },
      ],
    });

    const failure = expect.objectContaining({ name: 'RequiredLoaderError', locale: 'cs', namespace: 'about', cause });

    it.skipIf(BROWSER)('rejects the server load of a page render with its error, for SvelteKit to answer with a 500, and no data request', async () => {
      const state = { offline: true };
      const { load } = setup(failing(state));

      const thrown: unknown = await load(serverEvent('/about')).then(() => undefined, (reason: unknown) => reason);

      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).toEqual(failure);
      // No `status`: SvelteKit takes it for an unexpected error, which `handleError` receives.
      expect(thrown).not.toHaveProperty('status');
      await expect(load(serverEvent('/about', { isDataRequest: true }))).resolves.toEqual({ i18n: { locale: 'cs', route: '/about' } });
      await expect(load(serverEvent('/'))).resolves.toMatchObject({ i18n: { locale: 'cs' } });

      state.offline = false;
      await expect(load(serverEvent('/about'))).resolves.toMatchObject({ i18n: { locale: 'cs', translations: { cs: { about: { title: 'O nás' } } } } });
    });

    it('rejects the universal load of the pass that builds the instance', async () => {
      const { load } = setup(failing({ offline: true }));

      await expect(load(universalEvent('/about', { i18n: { locale: 'cs', route: '/about' } }))).rejects.toEqual(failure);
    });

    it.runIf(effectsRun)('rejects the universal load of a later navigation, which leaves the instance\'s locale and route as they were, and loads at the next one', async () => {
      const state = { offline: true };
      const wiring = setup(failing(state));
      const page = (path: string) => wire({ i18n: { locale: 'cs', route: path } });
      const data = cell<object>(await wiring.load(universalEvent('/', page('/'))));
      const component = mount(Layout, { target: document.body, props: { use: wiring.use, get: wiring.get, get data() { return data.current; }, probe: () => undefined } });
      const { i18n } = data.current as { i18n: any };

      flushSync();
      await vi.waitFor(() => expect(i18n.locale).toBe('cs'));

      await expect(wiring.load(universalEvent('/about', page('/about')))).rejects.toEqual(failure);
      expect(i18n.locale).toBe('cs');
      expect(i18n.snapshot({ records: true }).route).toBe('/');

      state.offline = false;
      data.current = await wiring.load(universalEvent('/about', page('/about')));
      flushSync();
      await vi.waitFor(() => expect(i18n.t('about.title')).toBe('O nás'));
      void unmount(component);
    });
  });

  describe('translated pathnames', () => {
    const pathnames = {
      '/about': { cs: '/cs/o-nas' },
      '/products/[id]': { cs: '/cs/produkty/[id]' },
      '/products/new': { cs: '/cs/produkty/novy' },
      '/files/[...path]': { cs: '/cs/soubory/[...path]' },
      '/[...rest]': { en: '/[...rest]', cs: '/cs/[...rest]' },
    };

    const loaders = (...locales: string[]) => locales.map((locale) => ({ locale, namespace: 'common', loader: () => Promise.resolve({}) }));
    const translated = (options: Kit.Options = {}, extra: Record<string, any> = {}) => setup(extra, { pathnames: translatePathnames(pathnames), ...options });

    it('passes every path through without a table', () => {
      const { reroute, delocalize, localizePath, warnings } = setup();

      expect(reroute({ url: url('/cs/o-nas') })).toBe(undefined);
      expect(delocalize(url('/cs/o-nas?q=1#top'))).toEqual({ path: '/cs/o-nas?q=1#top' });
      expect(localizePath('/about', 'cs')).toBe('/about');
      expect(warnings).toEqual([]);
    });

    it('leaves out a search or a hash SvelteKit hides, and the base path, without a table', () => {
      const { delocalize } = setup({ basePath: '/repo' });
      const hidden = url('/repo/about?q=1#top');

      for (const property of ['search', 'hash']) {
        Object.defineProperty(hidden, property, { get: () => { throw new Error(`Cannot access url.${property}`); } });
      }

      expect(delocalize(hidden)).toEqual({ path: '/about' });
    });

    it('logs what translatePathnames() did not make through the config\'s logger, once, at first use, and translates nothing', () => {
      const key = Symbol.for('@sveltekit-i18n/base/kit/translation@1');
      const other = Object.freeze({ [Symbol.for('@sveltekit-i18n/base/kit/translation@0')]: () => ({}) });
      // A binding that translates, so that none of it reaches the calls once one of its members is no function.
      const bound = { canonical: () => ({ pathname: '/about', locale: 'cs' }), served: () => '/about', localizePath: () => '/cs/o-nas' };
      const misshapen = Object.keys(bound).flatMap((member) => [undefined, null, true, {}].map((value) => Object.freeze({ [key]: () => ({ ...bound, [member]: value }) })));
      const throwing = Object.freeze({ [key]: () => { throw new Error('bind'); } });

      for (const pathnames of [{ '/about': { cs: '/cs/o-nas' } }, translatePathnames, other, ...misshapen, throwing, Object.freeze({})]) {
        const { reroute, delocalize, localizePath, warnings } = setup({}, { pathnames: pathnames as any });

        expect(warnings).toEqual([]);
        expect(reroute({ url: url('/cs/o-nas') })).toBe(undefined);
        expect(delocalize(url('/cs/o-nas'))).toEqual({ path: '/cs/o-nas' });
        expect(localizePath('/about', 'cs')).toBe('/about');
        expect(warnings).toEqual(['[i18n]: `pathnames` takes what `translatePathnames(table)` of a compatible version of the package returns. No pathname is translated.']);
      }

      for (const pathnames of [undefined, null]) {
        const { reroute, warnings } = setup({}, { pathnames: pathnames as any });

        expect(reroute({ url: url('/cs/o-nas') })).toBe(undefined);
        expect(warnings).toEqual([]);
      }
    });

    it('takes the binding of another copy of the package by its registry key', () => {
      const key = Symbol.for('@sveltekit-i18n/base/kit/translation@1');
      const pathnames = translatePathnames({ '/about': { cs: '/cs/o-nas' } });
      const copied = Object.freeze({ [key]: (pathnames as unknown as Record<symbol, unknown>)[key] }) as unknown as typeof pathnames;
      const { reroute, warnings } = setup({}, { pathnames: copied });

      expect(Object.isFrozen(pathnames)).toBe(true);
      expect(reroute({ url: url('/cs/o-nas') })).toBe('/about');
      expect(warnings).toEqual([]);
    });

    it('compiles a table once per defineI18n(), with that config\'s locales', () => {
      const shared = translatePathnames({ '/about': { cs_CZ: '/cs/o-nas' } });
      const custom = setup({ sanitizeLocales: (locale: string) => locale.replace('_', '-'), loaders: loaders('en', 'cs-CZ') }, { pathnames: shared });
      const plain = setup({ sanitizeLocales: false, loaders: loaders('en', 'cs_CZ') }, { pathnames: shared });

      expect(custom.delocalize(url('/cs/o-nas'))).toEqual({ path: '/about', locale: 'cs-CZ' });
      expect(plain.delocalize(url('/cs/o-nas'))).toEqual({ path: '/about', locale: 'cs_CZ' });
      expect([custom.warnings, plain.warnings]).toEqual([[], []]);
    });

    it('reroutes a translated pathname to its canonical one, the most specific pattern first', () => {
      const { reroute } = translated();

      expect(reroute({ url: url('/cs/o-nas') })).toBe('/about');
      expect(reroute({ url: url('/cs/produkty/42') })).toBe('/products/42');
      expect(reroute({ url: url('/cs/produkty/novy') })).toBe('/products/new');
      expect(reroute({ url: url('/cs/soubory/a/b/c') })).toBe('/files/a/b/c');
      expect(reroute({ url: url('/cs/kontakt') })).toBe('/kontakt');
      expect(reroute({ url: url('/cs') })).toBe('/');
      expect(reroute({ url: url('/cs/') })).toBe('/');
      // English pathnames are canonical ones already.
      expect(reroute({ url: url('/about') })).toBe(undefined);
      expect(reroute({ url: url('/') })).toBe(undefined);
    });

    it('reroutes a pathname only where localizePath leads to it, and delocalizes every one', () => {
      const { reroute, delocalize, localizePath } = translated();

      // The catch-all takes these, though each of their pages has a Czech pathname of its own.
      for (const pathname of ['/cs/about', '/cs/about/', '/cs/products/42', '/cs/produkty/new', '/cs/files/a/b']) {
        expect(reroute({ url: url(pathname) })).toBe(undefined);
      }

      expect(delocalize(url('/cs/about?q=1'))).toEqual({ path: '/about?q=1', locale: 'cs' });
      expect(localizePath(delocalize(url('/cs/produkty/new')).path, 'cs')).toBe('/cs/produkty/novy');

      const based = setup({ basePath: '/repo' }, { pathnames: translatePathnames(pathnames) });

      expect(based.reroute({ url: url('/repo/cs/about') })).toBe(undefined);
      expect(based.reroute({ url: url('/repo/cs/o-nas') })).toBe('/repo/about');
      expect(based.reroute({ url: url('/repo/cs') })).toBe('/repo/');

      // A pathname several locales share serves the page of each of them it leads to.
      const shared = setup({}, { pathnames: translatePathnames({ '/blog': { en: '/weblog', de: '/weblog' }, '/[...rest]': { de: '/de/[...rest]' } }) });

      expect(shared.localizePath('/blog', 'de')).toBe('/de/blog');
      expect(shared.localizePath('/blog', 'en')).toBe('/weblog');
      expect(shared.reroute({ url: url('/de/blog') })).toBe('/blog');
      expect(shared.reroute({ url: url('/weblog') })).toBe('/blog');
      expect(shared.delocalize(url('/weblog'))).toEqual({ path: '/blog' });

      // A pathname a locale reaches through a pattern other locales share.
      const reached = setup({}, { pathnames: translatePathnames({ '/about': { en: '/p/about', de: '/p/about' }, '/[...rest]': { cs: '/p/[...rest]', en: '/e/[...rest]', de: '/d/[...rest]' } }) });

      expect(reached.localizePath('/about', 'cs')).toBe('/p/about');
      expect(reached.reroute({ url: url('/p/about') })).toBe('/about');

      // Of the patterns a locale shares, the one its canonical path matches first.
      const both = setup({}, { pathnames: translatePathnames({ '/x': { de: '/k', cs: '/k' }, '/[...rest]': { de: '/r/[...rest]', cs: '/r/[...rest]' } }) });

      expect(both.localizePath('/x', 'cs')).toBe('/k');
      expect(both.reroute({ url: url('/k') })).toBe('/x');

      // A pathname only a locale without one of its own reaches, the table's or not.
      const fallen = setup({}, { pathnames: translatePathnames({ '/blog/[...rest]': { cs: '/clanky/[...rest]', de: '/clanky/[...rest]' }, '/news/[...rest]': { en: '/blog/[...rest]' }, '/[...rest]': { cs: '/cs/[...rest]', de: '/de/[...rest]', en: '/en/[...rest]' } }) });

      expect(fallen.localizePath('/blog/x', 'fr')).toBe('/clanky/x');
      expect(fallen.reroute({ url: url('/clanky/x') })).toBe('/blog/x');

      const elsewhere = setup({}, { pathnames: translatePathnames({ '/x': { z: '/s', w: '/s', y: '/y' }, '/[a]': { z: '/z/[a]', w: '/w/[a]' }, '/q': { y: '/x' } }) });

      expect(elsewhere.localizePath('/x', 'fr')).toBe('/s');
      expect(elsewhere.reroute({ url: url('/s') })).toBe('/x');
    });

    it('reroutes a pathname of a pattern its locales share unless a pattern of one of them alone outranks it', () => {
      // A catch-all of the same locales ranks below the page and is shared too.
      const served = setup({ loaders: loaders('en', 'en-GB') }, { pathnames: translatePathnames({ '/about': { en: '/about-us', 'en-GB': '/about-us' }, '/[...rest]': { en: '/[...rest]', 'en-GB': '/[...rest]' } }) });

      expect(served.reroute({ url: url('/about-us') })).toBe('/about');
      expect(served.reroute({ url: url('/about-us/') })).toBe('/about/');

      // A catch-all of each locale alone gives the page a pathname under its prefix.
      const outranked = setup({ loaders: loaders('en', 'de', 'cs') }, { pathnames: translatePathnames({ '/contact': { de: '/kontakt', cs: '/kontakt' }, '/[...rest]': { de: '/de/[...rest]', cs: '/cs/[...rest]' } }) });

      expect(outranked.localizePath('/contact', 'de')).toBe('/de/contact');
      expect(outranked.reroute({ url: url('/kontakt') })).toBe(undefined);
      expect(outranked.reroute({ url: url('/de/contact') })).toBe('/contact');
    });

    it('ranks the patterns as SvelteKit ranks routes, whatever the order of the table and its locales', () => {
      const { reroute, delocalize } = setup({}, {
        pathnames: translatePathnames({
          '/[...rest]': { en: '/[...rest]', cs: '/cs/[...rest]' },
          '/products/[id]': { cs: '/cs/produkty/[id]' },
          '/products/new': { cs: '/cs/produkty/novy' },
          '/[section]/new': { cs: '/cs/[section]/novy' },
        }),
      });

      expect(reroute({ url: url('/cs/produkty/novy') })).toBe('/products/new');
      expect(reroute({ url: url('/cs/produkty/7') })).toBe('/products/7');
      expect(reroute({ url: url('/cs/clanky/novy') })).toBe('/clanky/new');
      expect(delocalize(url('/cs/cokoli'))).toEqual({ path: '/cokoli', locale: 'cs' });
      expect(delocalize(url('/cokoli'))).toEqual({ path: '/cokoli', locale: 'en' });
    });

    it('compares segments decoded and copies params as the URL spells them', () => {
      const { reroute } = setup({}, {
        pathnames: translatePathnames({ '/about': { cs: '/cs/o-nás' }, '/products/[id]': { cs: '/cs/produkty/[id]' }, '/[...rest]': { cs: '/cs/[...rest]' } }),
      });

      expect(reroute({ url: url('/cs/o-n%C3%A1s') })).toBe('/about');
      expect(reroute({ url: url('/cs/o-nás') })).toBe('/about');
      expect(reroute({ url: url('/cs/produkty/a%2Fb') })).toBe('/products/a%2Fb');
      expect(reroute({ url: url('/cs/produkty/100%25') })).toBe('/products/100%25');
      expect(reroute({ url: url('/cs/produkty/%E0%A4%A') })).toBe('/products/%E0%A4%A');
      expect(reroute({ url: url('/cs/%E0/x') })).toBe('/%E0/x');
      expect(reroute({ url: url('/cs/100%') })).toBe('/100%');
    });

    it('matches no pathname with an empty segment, so no path it returns starts with //', () => {
      const { reroute, delocalize, localizePath } = translated();

      expect(reroute({ url: url('/cs//evil.com') })).toBe(undefined);
      expect(reroute({ url: url('//cs/o-nas') })).toBe(undefined);
      expect(reroute({ url: url('/cs/o-nas//') })).toBe(undefined);
      expect(delocalize(url('/cs//evil.com'))).toEqual({ path: '/cs//evil.com' });
      expect(localizePath('//evil.com', 'en')).toBe('//evil.com');
      expect(localizePath('/cs//evil.com', 'en')).toBe('/cs//evil.com');
    });

    it('collapses the slashes a pathname starts with into one, so no path delocalize returns reads as protocol-relative', () => {
      const { delocalize, localizePath } = translated();
      const based = translated({}, { basePath: '/repo' });

      expect(delocalize(url('//evil.com/x'))).toEqual({ path: '/evil.com/x' });
      expect(delocalize(url('///evil.com'))).toEqual({ path: '/evil.com' });
      expect(delocalize(url('//evil.com/x?q=1#h'))).toEqual({ path: '/evil.com/x?q=1#h' });
      expect(delocalize(url('//'))).toEqual({ path: '/' });
      // A pathname whose first segment is empty belongs to no locale, whatever it reads as collapsed.
      expect(delocalize(url('//cs/o-nas'))).toEqual({ path: '/cs/o-nas' });
      expect(based.delocalize(url('/repo//evil.com/x'))).toEqual({ path: '/evil.com/x' });
      expect(based.delocalize(url('/repo///evil.com'))).toEqual({ path: '/evil.com' });
      expect(based.delocalize(url('/repo//'))).toEqual({ path: '/' });
      // `..` takes the pathname out of the base path before the base path is stripped.
      expect(based.delocalize(url('/repo/..//evil.com'))).toEqual({ path: '/evil.com' });
      expect(setup().delocalize(url('//evil.com/x'))).toEqual({ path: '/evil.com/x' });

      for (const locale of ['en', 'cs']) expect(localizePath(delocalize(url('//evil.com/x')).path, locale)).toMatch(/^\/(?!\/)/);
    });

    it('links a pathname that reads as a URL scheme through localizeHref, root-absolute and with the base path', () => {
      const { delocalize, localizePath, localizeHref } = translated();
      const based = translated({}, { basePath: '/repo' });

      expect(localizePath('/a:b', 'en')).toBe('/a:b');
      expect(localizePath('/a:b', 'cs')).toBe('/cs/a:b');
      expect(localizeHref(delocalize(new URL('https://h/cs/a:b')).path, 'en')).toBe('/a:b');
      expect(based.localizeHref(based.delocalize(new URL('https://h/repo/cs/a:b')).path, 'en')).toBe('/repo/a:b');
      expect(localizeHref(delocalize(new URL('https://h//a:b')).path, 'en')).toBe('/a:b');

      for (const pathname of ['/mailto:x', '/A:b/c', '//evil.com/x', '/cs//x']) {
        for (const locale of ['en', 'cs']) {
          expect(localizeHref(delocalize(new URL(`https://h${pathname}`)).path, locale)).toMatch(/^\/(?!\/)/);
          expect(based.localizeHref(based.delocalize(new URL(`https://h/repo${pathname}`)).path, locale)).toMatch(/^\/repo\/(?!\/)/);
        }
      }
    });

    it('keeps a trailing slash, in both directions', () => {
      const { reroute, localizePath } = translated();

      expect(reroute({ url: url('/cs/o-nas/') })).toBe('/about/');
      expect(reroute({ url: url('/cs/produkty/42/') })).toBe('/products/42/');
      expect(localizePath('/about/', 'cs')).toBe('/cs/o-nas/');
      expect(localizePath('/', 'cs')).toBe('/cs');
    });

    it('delocalizes a URL to its canonical path, with its search and hash, and the locale of its pattern', () => {
      const { delocalize } = translated();

      expect(delocalize(url('/cs/o-nas?q=1#top'))).toEqual({ path: '/about?q=1#top', locale: 'cs' });
      expect(delocalize(url('/about'))).toEqual({ path: '/about', locale: 'en' });
    });

    it('leaves out a search or a hash SvelteKit hides, as it does while prerendering and in a load', () => {
      const { delocalize } = translated();
      const hidden = url('/cs/o-nas?q=1#top');

      for (const property of ['search', 'hash']) {
        Object.defineProperty(hidden, property, { get: () => { throw new Error(`Cannot access url.${property}`); } });
      }

      expect(delocalize(hidden)).toEqual({ path: '/about', locale: 'cs' });
    });

    it('leaves a path as it is for no locale', () => {
      const { localizePath } = translated();

      expect(localizePath('/about', undefined)).toBe('/about');
      expect(localizePath('/cs/o-nas', null)).toBe('/cs/o-nas');
    });

    it('reads a locale\'s root with its trailing slash as the root, which has none', () => {
      const { delocalize, localizePath } = translated();

      expect(delocalize(url('/cs/'))).toEqual({ path: '/', locale: 'cs' });
      expect(localizePath(delocalize(url('/cs/')).path, 'cs')).toBe('/cs');
    });

    it('never localizes a path to one a more specific pattern takes for another page', () => {
      const { localizePath, reroute } = translated();
      const strict = setup({}, { pathnames: translatePathnames({ '/products/[id]': { cs: '/cs/produkty/[id]' }, '/products/new': { cs: '/cs/produkty/novy' } }) });

      expect(localizePath('/products/novy', 'cs')).toBe('/cs/products/novy');
      expect(reroute({ url: url('/cs/products/novy') })).toBe('/products/novy');
      expect(strict.localizePath('/products/novy', 'cs')).toBe('/products/novy');
      expect(strict.localizePath('/products/7', 'cs')).toBe('/cs/produkty/7');
    });

    it('meets a locale the app spells as the default sanitizer canonicalizes it, silently', () => {
      const { localizePath, delocalize, warnings } = setup({
        loaders: [{ locale: 'en', namespace: 'common', loader: () => Promise.resolve({}) }, { locale: 'iw', namespace: 'common', loader: () => Promise.resolve({}) }],
      }, { pathnames: translatePathnames({ '/about': { en: '/about', iw: '/iw/odot' } }) });

      expect(localizePath('/about', 'iw')).toBe('/iw/odot');
      expect(localizePath('/about', 'he')).toBe('/iw/odot');
      expect(localizePath('/about', 'x-nonstandard')).toBe('/about');
      expect(delocalize(url('/iw/odot'))).toEqual({ path: '/about', locale: 'he' });
      expect(warnings).toEqual([]);
    });

    it('meets a locale as the app spells it under a custom or no sanitizeLocales', () => {
      const custom = setup({ sanitizeLocales: (locale: string) => locale.replace('_', '-'), loaders: loaders('en_US', 'cs_CZ') }, { pathnames: translatePathnames({ '/about': { cs_CZ: '/cs/o-nas' } }) });

      expect(custom.localizePath('/about', 'cs_CZ')).toBe('/cs/o-nas');
      expect(custom.localizePath('/about', 'cs-CZ')).toBe('/cs/o-nas');

      for (const sanitizeLocales of [false, null]) {
        const { localizePath, delocalize, warnings } = setup({ sanitizeLocales, loaders: loaders('en', 'iw') }, { pathnames: translatePathnames({ '/about': { iw: '/iw/odot' } }) });

        expect(localizePath('/about', 'iw')).toBe('/iw/odot');
        expect(delocalize(url('/iw/odot'))).toEqual({ path: '/about', locale: 'iw' });
        expect(warnings).toEqual([]);
      }
    });

    it('asks Intl once of a locale it meets as the sanitizer spells it', () => {
      const supported = vi.spyOn(Intl.Collator, 'supportedLocalesOf');
      const { localizePath } = setup({
        loaders: [{ locale: 'en-gb', namespace: 'common', loader: () => Promise.resolve({}) }, { locale: 'pt-br', namespace: 'common', loader: () => Promise.resolve({}) }],
      }, { pathnames: translatePathnames({ '/about': { 'pt-br': '/pt/sobre' } }) });

      try {
        expect(localizePath('/about', 'pt-BR')).toBe('/pt/sobre');

        const asked = supported.mock.calls.length;

        expect(localizePath('/about', 'pt-BR')).toBe('/pt/sobre');
        expect(localizePath('/team', 'pt-BR')).toBe('/team');
        expect(supported.mock.calls.length).toBe(asked);
      } finally {
        supported.mockRestore();
      }
    });

    it('remembers no locale the table does not name, so a flood of them evicts none of the app\'s', () => {
      const { localizePath } = translated();

      sanitizeLocales('de-at');

      for (let i = 0; i < 1_100; i += 1) expect(localizePath('/about', `x-flood-${i}`)).toBe('/about');

      const supported = vi.spyOn(Intl.Collator, 'supportedLocalesOf');

      try {
        sanitizeLocales('de-at');
        expect(supported).not.toHaveBeenCalled();
      } finally {
        supported.mockRestore();
      }
    });

    it('localizes to a pathname that is the root, with or without a trailing slash', () => {
      const { localizePath, reroute } = setup({ loaders: [{ locale: 'en', namespace: 'common', loader: () => Promise.resolve({}) }, { locale: 'de', namespace: 'common', loader: () => Promise.resolve({}) }] }, { pathnames: translatePathnames({ '/home': { en: '/', de: '/de' } }) });

      expect(reroute({ url: url('/') })).toBe('/home');
      expect(localizePath('/home', 'en')).toBe('/');
      expect(localizePath('/home/', 'en')).toBe('/');
      expect(localizePath('/home/', 'de')).toBe('/de/');
    });

    it('gives no locale for a pattern several locales share', () => {
      const { delocalize, reroute } = setup({}, { pathnames: translatePathnames({ '/team': { en: '/team', cs: '/team' }, '/about': { en: '/info', cs: '/info' } }) });

      expect(delocalize(url('/team'))).toEqual({ path: '/team' });
      expect(delocalize(url('/info'))).toEqual({ path: '/about' });
      expect(reroute({ url: url('/info') })).toBe('/about');
    });

    it('localizes a canonical path, a locale an entry leaves out falling through', () => {
      const { delocalize, localizePath } = translated();

      expect(localizePath('/about', 'cs')).toBe('/cs/o-nas');
      expect(localizePath('/about', 'en')).toBe('/about');
      expect(localizePath('/products/42?ref=x#reviews', 'cs')).toBe('/cs/produkty/42?ref=x#reviews');
      expect(localizePath('/products/new', 'cs')).toBe('/cs/produkty/novy');
      expect(localizePath('/kontakt', 'cs')).toBe('/cs/kontakt');
      expect(localizePath('/files/a/b', 'cs')).toBe('/cs/soubory/a/b');
      // A page of another locale's URL is switched through `delocalize`.
      expect(localizePath(delocalize(url('/cs/produkty/novy')).path, 'en')).toBe('/products/new');
      // A translated path is the canonical path of the page the catch-all serves there.
      expect(localizePath('/cs/o-nas', 'cs')).toBe('/cs/cs/o-nas');
      // A locale the table does not name, and a path that is no absolute one.
      expect(localizePath('/about', 'de')).toBe('/about');
      expect(localizePath('about', 'cs')).toBe('about');
      expect(localizePath('?q=1', 'cs')).toBe('?q=1');
    });

    it('localizes a canonical path that a pattern of another locale matches too', () => {
      const { delocalize, localizePath, reroute } = setup({}, { pathnames: translatePathnames({ '/a/b': { cs: '/b/c' }, '/b/[...r]': { en: '/a/[...r]' } }) });

      expect(delocalize(url('/b/c'))).toEqual({ path: '/a/b', locale: 'cs' });
      expect(localizePath('/a/b', 'cs')).toBe('/b/c');
      expect(reroute({ url: url(localizePath('/b/b', 'en')) })).toBe('/b/b');
    });

    it('prefers a pathname that reads back in the locale it localizes to', () => {
      const { delocalize, localizePath } = setup({}, { pathnames: translatePathnames({ '/a/[x]': { cs: '/[x]/b' }, '/a/[...r]': { en: '/b/[...r]', cs: '/cs/c/[...r]' }, '/b': { cs: '/b/a' } }) });

      expect(delocalize(url('/b/b'))).toEqual({ path: '/a/b', locale: 'en' });
      expect(localizePath('/a/b', 'cs')).toBe('/cs/c/b');
      expect(delocalize(url('/cs/c/b'))).toEqual({ path: '/a/b', locale: 'cs' });
    });

    it('prefers a pathname of the locale alone to one several locales share', () => {
      const { delocalize, localizePath } = setup({}, { pathnames: translatePathnames({ '/c/[...r]': { cs: '/b/[...r]', de: '/b/[...r]' }, '/[x]/b/a': { de: '/c/[x]' } }) });

      expect(localizePath('/c/b/a', 'de')).toBe('/c/c');
      expect(delocalize(url('/c/c'))).toEqual({ path: '/c/b/a', locale: 'de' });
      expect(localizePath('/c/b/a', 'cs')).toBe('/b/b/a');
    });

    it('links a page whose canonical pathname serves another to a pathname of another locale', () => {
      const { delocalize, localizePath } = setup({}, { pathnames: translatePathnames({ '/c': { en: '/' }, '/[...r]': { en: '/c/a/[...r]', de: '/[...r]' } }) });

      expect(delocalize(url('/'))).toEqual({ path: '/c', locale: 'en' });
      expect(localizePath('/', 'cs')).toBe('/c/a');
      expect(delocalize(url('/c/a'))).toEqual({ path: '/', locale: 'en' });
    });

    it('reads an escaped slash as part of its segment when it decides whether a path serves its own page', () => {
      const { reroute, localizePath } = setup({}, { pathnames: translatePathnames({ '/a/b': { cs: '/a%2Fb' }, '/[x]': { de: '/de/[x]' } }) });

      expect(reroute({ url: url('/a%2Fb') })).toBe('/a/b');
      expect(localizePath('/a%2Fb', 'en')).toBe('/de/a%2Fb');
      expect(reroute({ url: url('/de/a%2Fb') })).toBe('/a%2Fb');
    });

    it('stays canonical for a locale no pattern of the path names', () => {
      const { delocalize, localizePath } = setup({}, { pathnames: translatePathnames({ '/about': { cs: '/cs/o-nas' }, '/team': { en: '/team' } }) });

      expect(localizePath(delocalize(url('/cs/o-nas')).path, 'en')).toBe('/about');
      expect(localizePath('/about', 'en')).toBe('/about');
    });

    it('percent-encodes what it returns, so a redirect can carry it', () => {
      const { localizePath } = setup({}, { pathnames: translatePathnames({ '/about': { cs: '/cs/o-nás' }, '/products/[id]': { cs: '/cs/produkty/[id]' } }) });

      expect(localizePath('/about', 'cs')).toBe('/cs/o-n%C3%A1s');
      expect(localizePath('/products/žluť', 'cs')).toBe('/cs/produkty/%C5%BElu%C5%A5');
      expect(localizePath('/products/a%2Fb', 'cs')).toBe('/cs/produkty/a%2Fb');
      expect(() => new Headers({ location: localizePath('/about', 'cs') })).not.toThrow();
      // A lone surrogate cannot be encoded: the path comes back as it is.
      expect(localizePath('/products/\uD800', 'cs')).toBe('/products/\uD800');
    });

    it('meets the table\'s locales as the config sanitizes them', () => {
      const { localizePath, delocalize } = setup({
        loaders: [
          { locale: 'en-US', namespace: 'common', loader: () => Promise.resolve({}) },
          { locale: 'cs-CZ', namespace: 'common', loader: () => Promise.resolve({}) },
        ],
      }, { pathnames: translatePathnames({ '/about': { 'cs-cz': '/cs/o-nas', 'en-us': '/about' } }) });

      expect(localizePath('/about', 'cs-CZ')).toBe('/cs/o-nas');
      expect(localizePath('/about', 'CS-cz')).toBe('/cs/o-nas');
      expect(delocalize(url('/cs/o-nas'))).toEqual({ path: '/about', locale: 'cs-CZ' });
    });

    it('takes prototype keys as plain locales and keys', () => {
      const table = JSON.parse('{"/about": {"__proto__": "/x/about", "constructor": "/y/about"}, "__proto__": {"cs": "/z"}}');
      const { localizePath, reroute } = setup({}, { pathnames: translatePathnames(table) });

      expect(localizePath('/about', 'constructor')).toBe('/y/about');
      expect(localizePath('/about', '__proto__')).toBe('/x/about');
      expect(localizePath('/about', 'toString')).toBe('/about');
      expect(reroute({ url: url('/z') })).toBe(undefined);
      expect(({} as any).cs).toBe(undefined);
    });

    it('keeps the base path, and strips it once', () => {
      const { reroute, delocalize, localizePath } = translated({}, { basePath: '/repo' });

      expect(reroute({ url: url('/repo/cs/o-nas') })).toBe('/repo/about');
      expect(reroute({ url: url('/repo/cs') })).toBe('/repo/');
      expect(reroute({ url: url('/repo') })).toBe(undefined);
      expect(delocalize(url('/repo'))).toEqual({ path: '/', locale: 'en' });
      expect(reroute({ url: url('/cs/o-nas') })).toBe(undefined);
      expect(reroute({ url: url('/repository/cs/o-nas') })).toBe(undefined);
      expect(delocalize(url('/repo/cs/o-nas'))).toEqual({ path: '/about', locale: 'cs' });
      expect(delocalize(url('/repo/repo/x'))).toEqual({ path: '/repo/x', locale: 'en' });
      expect(localizePath('/about', 'cs')).toBe('/cs/o-nas');
    });

    it('warns of what it skips once, at first use, and never throws', () => {
      const { reroute, localizePath, warnings } = setup({}, {
        pathnames: translatePathnames({
          about: { cs: '/cs/o-nas' },
          '/a/[[x]]': { cs: '/cs/a' },
          '/b/[x=int]': { cs: '/cs/b/[x]' },
          '/c/[...x]/d': { cs: '/cs/c' },
          '/team': 'nope' as any,
          '/products/[id]': { cs: '/cs/produkty/[slug]', fr: '/fr/produits/[id]', de: '/de/?x' },
          '/[id]/x': { cs: '/cs/[id]/x' },
          '/[slug]/x': { cs: '/cs/[slug]/y' },
          '/help': { cs: '/cs/pomoc' },
          '/support': { cs: '/cs/pomoc' },
          '/contact': { cs: '/help' },
          '/pair/[x]/[y]': { en: '/paar/[x]/[y]', cs: '/paar/[y]/[x]' },
          '/about-us': { cs: '/cs/o-nas', CS: '/cs/about-us' },
        }),
      });

      expect(warnings).toEqual([]);
      expect(reroute({ url: url('/cs/pomoc') })).toBe('/help');
      expect(reroute({ url: url('/fr/produits/1') })).toBe('/products/1');
      expect(localizePath('/support', 'cs')).toBe('/support');
      expect(localizePath('/pair/1/2', 'cs')).toBe('/pair/1/2');
      expect(reroute({ url: url('/paar/2/1') })).toBe('/pair/2/1');
      expect([localizePath('/about-us', 'cs'), reroute({ url: url('/cs/o-nas') }), reroute({ url: url('/cs/about-us') })]).toEqual(['/cs/o-nas', '/about-us', undefined]);
      expect(warnings).toEqual([
        '[i18n]: `pathnames` skips \'about\': it is no pathname pattern.',
        '[i18n]: `pathnames` skips \'/a/[[x]]\': it is no pathname pattern.',
        '[i18n]: `pathnames` skips \'/b/[x=int]\': it is no pathname pattern.',
        '[i18n]: `pathnames` skips \'/c/[...x]/d\': it is no pathname pattern.',
        '[i18n]: `pathnames` skips \'/team\': its locales are not an object.',
        '[i18n]: `pathnames` skips \'/products/[id]\' in \'cs\': \'/cs/produkty/[slug]\' names other params.',
        '[i18n]: `pathnames` skips \'/products/[id]\' in \'de\': \'/de/?x\' is no pathname pattern.',
        '[i18n]: `pathnames` skips \'/[slug]/x\': \'/[id]/x\' names the same pathnames.',
        '[i18n]: `pathnames` skips \'/support\' in \'cs\': \'/help\' translates to \'/cs/pomoc\' too.',
        '[i18n]: `pathnames` skips \'/pair/[x]/[y]\' in \'cs\': \'/paar/[y]/[x]\' names the params of \'/paar/[x]/[y]\' in another order.',
        '[i18n]: `pathnames` skips \'/about-us\' in \'CS\': \'cs\' names the same locale.',
        ...(BROWSER ? [] : ['[i18n]: `pathnames` serves \'/contact\' in \'cs\' at \'/help\', which takes a pathname of \'/help\'.']),
        '[i18n]: `pathnames` translates to \'fr\', which the config serves no translations for.',
      ]);
    });

    it('skips a locale an entry already names, in any spelling its sanitizer reads alike', () => {
      const touch = (table: Record<string, Record<string, string>>, extra: Record<string, any> = {}) => {
        const { delocalize, localizePath, warnings } = setup(extra, { pathnames: translatePathnames(table) });

        return { delocalize, localizePath, skips: () => warnings.filter((warning) => warning.includes(' skips ')) };
      };

      // A spelling that stood first but compiled nothing names no locale.
      const invalid = touch({ '/x': { cs: 'nope', CS: '/cs/b' } });

      expect([invalid.localizePath('/x', 'cs'), invalid.delocalize(url('/cs/b')), invalid.skips()]).toEqual(['/cs/b', { path: '/x', locale: 'cs' }, ['[i18n]: `pathnames` skips \'/x\' in \'cs\': \'nope\' is no pathname pattern.']]);

      // The skipped spelling's pattern stays out of the table, so another entry may take it.
      const taken = touch({ '/x': { CS: '/cs/a', cs: '/cs/b' }, '/y': { de: '/cs/b' } });

      expect([taken.localizePath('/x', 'cs'), taken.localizePath('/y', 'de'), taken.delocalize(url('/cs/b')), taken.skips()]).toEqual(['/cs/a', '/cs/b', { path: '/y', locale: 'de' }, ['[i18n]: `pathnames` skips \'/x\' in \'cs\': \'CS\' names the same locale.']]);

      const claimed = touch({ '/y': { de: '/cs/b' }, '/x': { CS: '/cs/a', cs: '/cs/b' } });

      expect([claimed.localizePath('/x', 'cs'), claimed.skips()]).toEqual(['/cs/a', ['[i18n]: `pathnames` skips \'/x\' in \'cs\': \'CS\' names the same locale.']]);

      // A pattern a second spelling repeats keeps its locale.
      const repeated = touch({ '/x': { en: '/x', cs: '/cs/x', CS: '/x' } });

      expect([repeated.localizePath('/x', 'cs'), repeated.delocalize(url('/x'))]).toEqual(['/cs/x', { path: '/x', locale: 'en' }]);

      // Alike once sanitized and lowercased, never by their spelling alone.
      const alias = touch({ '/x': { he: '/he/a', iw: '/iw/b' } });

      expect([alias.localizePath('/x', 'he'), alias.delocalize(url('/iw/b')), alias.skips()]).toEqual(['/he/a', { path: '/iw/b' }, ['[i18n]: `pathnames` skips \'/x\' in \'iw\': \'he\' names the same locale.']]);

      const raw = touch({ '/x': { de: '/de/a', DE: '/de/b' } }, { sanitizeLocales: false });

      expect([raw.localizePath('/x', 'de'), raw.delocalize(url('/de/b')), raw.skips()]).toEqual(['/de/a', { path: '/de/b' }, ['[i18n]: `pathnames` skips \'/x\' in \'DE\': \'de\' names the same locale.']]);
    });

    it.skipIf(BROWSER)('warns of a localized pattern that takes a pathname of another page, on the server', () => {
      const touch = (table: Record<string, Record<string, string>>) => {
        const { reroute, warnings } = setup({}, { pathnames: translatePathnames(table) });

        reroute({ url: url('/') });

        return warnings.filter((warning) => warning.includes('which takes'));
      };

      expect(touch({ '/a/b': { cs: '/b/c' }, '/b/[...r]': { en: '/a/[...r]' } })).toEqual([
        '[i18n]: `pathnames` serves \'/b/[...r]\' in \'en\' at \'/a/[...r]\', which takes a pathname of \'/a/b\'.',
      ]);
      expect(touch({ '/pair/[x]/[y]': { cs: '/pair/[y]/[x]', de: '/paar/[x]/[y]' } })).toEqual([
        '[i18n]: `pathnames` serves \'/pair/[x]/[y]\' in \'cs\' at \'/pair/[y]/[x]\', which takes a pathname of \'/pair/[x]/[y]\'.',
      ]);
      expect(touch({ '/c': { en: '/' }, '/[...r]': { en: '/c/a/[...r]', de: '/[...r]' } })).toEqual([
        '[i18n]: `pathnames` serves \'/c\' in \'en\' at \'/\', which takes a pathname of \'/[...r]\'.',
      ]);
      expect(touch({ '/a/b': { cs: '/b/c' }, '/[...r]': { cs: '/cs/[...r]' } })).toEqual([]);
      // `reroute` leaves `/cs/about` to its own page, which `delocalize` still reads as `/about` in Czech.
      expect(touch({ '/about': { cs: '/cs/o-nas' }, '/[...r]': { cs: '/cs/[...r]' }, '/cs/about': {}, '/cs/kontakt': {} })).toEqual([
        '[i18n]: `pathnames` serves \'/[...r]\' in \'cs\' at \'/cs/[...r]\', which takes pathnames of \'/cs/about\' and \'/cs/kontakt\'.',
      ]);
      expect(touch(pathnames)).toEqual([]);
      expect(touch({ '/a': {}, '/b': {}, '/x/[...r]': { cs: '/[...r]' } })).toEqual([
        '[i18n]: `pathnames` serves \'/x/[...r]\' in \'cs\' at \'/[...r]\', which takes pathnames of \'/a\', \'/b\' and \'/x/[...r]\'.',
      ]);
      expect(touch({ '/[c]/a': {}, '/[c]/b': {}, '/[c]/c': {}, '/[c]/d': {}, '/x/[...r]': { cs: '/[...r]' } })).toEqual([
        '[i18n]: `pathnames` serves \'/x/[...r]\' in \'cs\' at \'/[...r]\', which takes pathnames of \'/x/[...r]\', \'/[c]/a\', \'/[c]/b\' and 2 more.',
      ]);
      // A param takes a pathname wherever no static segment of the pattern beside it fills it.
      expect(touch({ '/[...r]': { en: '/_1/[...r]' }, '/_3/_2/[...r]': { de: '/_3/[...r]' }, '/[p0]/[p1]/[...r]': {} })).toEqual([
        '[i18n]: `pathnames` serves \'/[...r]\' in \'en\' at \'/_1/[...r]\', which takes a pathname of \'/[p0]/[p1]/[...r]\'.',
        '[i18n]: `pathnames` serves \'/_3/_2/[...r]\' in \'de\' at \'/_3/[...r]\', which takes pathnames of \'/[p0]/[p1]/[...r]\' and \'/_3/_2/[...r]\'.',
      ]);
      expect(touch({ '/q/[x]/[y]': { cs: '/[x]/[y]' }, '/[a]/[b]': {}, '/[a]/_2': {} })).toEqual([
        '[i18n]: `pathnames` serves \'/q/[x]/[y]\' in \'cs\' at \'/[x]/[y]\', which takes pathnames of \'/[a]/_2\' and \'/[a]/[b]\'.',
      ]);
      expect(touch({ '/_0/[...r]': { cs: '/[...r]' }, '/[p0]/_2/[...r]': {} })).toEqual([
        '[i18n]: `pathnames` serves \'/_0/[...r]\' in \'cs\' at \'/[...r]\', which takes pathnames of \'/_0/[...r]\' and \'/[p0]/_2/[...r]\'.',
      ]);
    });

    it.skipIf(BROWSER)('warns of a pattern locales share that localizePath ranks below a pattern of one of them alone, on the server', () => {
      const touch = (table: Record<string, Record<string, string>>) => {
        const { reroute, warnings } = setup({}, { pathnames: translatePathnames(table) });

        reroute({ url: url('/') });

        return warnings.filter((warning) => warning.includes('ranks below'));
      };
      const deep = (segments: number) => `/${Array.from({ length: segments }, (_, index) => `s${index}`).join('/')}`;

      expect(touch({ '/contact': { de: '/kontakt', cs: '/kontakt' }, '/[...rest]': { de: '/de/[...rest]', cs: '/cs/[...rest]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/contact\' in \'de\', \'cs\' to \'/kontakt\', which localizePath ranks below \'/de/[...rest]\' in \'de\' and \'/cs/[...rest]\' in \'cs\'.',
      ]);
      expect(touch({ '/p/[id]': { de: '/x/[id]', cs: '/x/[id]', en: '/x/[id]' }, '/[...rest]': { de: '/de/[...rest]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/p/[id]\' in \'de\' to \'/x/[id]\', which localizePath ranks below \'/de/[...rest]\' in \'de\'.',
      ]);
      // A pattern that takes another page's pathname is still checked for its own.
      expect(touch({ '/p/[id]': { de: '/x/[id]', cs: '/x/[id]' }, '/x/new': {}, '/[...rest]': { de: '/de/[...rest]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/p/[id]\' in \'de\' to \'/x/[id]\', which localizePath ranks below \'/de/[...rest]\' in \'de\'.',
      ]);
      // A param meets the static segments of other entries, a rest every segment below it.
      expect(touch({ '/p/[id]': { de: '/x/[id]', cs: '/x/[id]' }, '/[a]/new': { de: '/de/[a]/neu' } })).toEqual([
        '[i18n]: `pathnames` translates \'/p/[id]\' in \'de\' to \'/x/[id]\', which localizePath ranks below \'/de/[a]/neu\' in \'de\'.',
      ]);
      expect(touch({ '/blog/[...rest]': { de: '/b/[...rest]', cs: '/b/[...rest]' }, '/[a]/[b]': { cs: '/cs/[a]/[b]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/blog/[...rest]\' in \'cs\' to \'/b/[...rest]\', which localizePath ranks below \'/cs/[a]/[b]\' in \'cs\'.',
      ]);
      expect(touch({ '/blog/[...rest]': { de: '/b/[...rest]', cs: '/b/[...rest]' }, '/blog/[slug]': { de: '/de/blog/[slug]' }, '/[...rest]': { de: '/de/[...rest]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/blog/[...rest]\' in \'de\' to \'/b/[...rest]\', which localizePath ranks below \'/de/[...rest]\' in \'de\'.',
      ]);
      // A pattern of one locale that spells the shared one reads as it, so the other locales alone lose.
      expect(touch({ '/legal': { en: '/legal', cs: '/legal' }, '/[...rest]': { en: '/[...rest]', cs: '/cs/[...rest]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/legal\' in \'cs\' to \'/legal\', which localizePath ranks below \'/cs/[...rest]\' in \'cs\'.',
      ]);
      // A rest loses at the length where the pathname leaves an entry above.
      expect(touch({ '/a/[...r]': { en: '/a/[...r]', cs: '/a/[...r]' }, '/[x]/[...r]': { en: '/en/[x]/[...r]' }, '/a': { en: '/en-a', cs: '/cs-a' } })).toEqual([
        '[i18n]: `pathnames` translates \'/a/[...r]\' in \'en\' to \'/a/[...r]\', which localizePath ranks below \'/en/[x]/[...r]\' in \'en\'.',
      ]);
      expect(touch({ '/a/[...r]': { en: '/a/[...r]', cs: '/a/[...r]' }, '/[x]/[...r]': { en: '/en/[x]/[...r]' }, '/a/[p]/[...q]': { en: '/en-a/[p]/[...q]', cs: '/cs-a/[p]/[...q]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/a/[...r]\' in \'en\' to \'/a/[...r]\', which localizePath ranks below \'/en/[x]/[...r]\' in \'en\'.',
      ]);
      // A rest left empty meets a pathname that ends.
      expect(touch({ '/docs': { de: '/docs', cs: '/docs' }, '/docs/[...slug]': { de: '/de/docs/[...slug]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/docs\' in \'de\' to \'/docs\', which localizePath ranks below \'/de/docs/[...slug]\' in \'de\'.',
      ]);
      expect(touch({ [`${deep(200)}/[...rest]`]: { de: '/d/[...rest]', cs: '/d/[...rest]' }, '/[...rest]': { de: '/de/[...rest]' } })).toHaveLength(1);
      // A table too deep for one search is searched by the others.
      const params = `/${Array.from({ length: 6_000 }, (_, index) => `[p${index}]`).join('/')}`;

      expect(touch({ [params]: { de: `/de${params}` }, '/contact': { de: '/kontakt', cs: '/kontakt' }, '/[...rest]': { de: '/de/[...rest]', cs: '/cs/[...rest]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/contact\' in \'de\', \'cs\' to \'/kontakt\', which localizePath ranks below \'/de/[...rest]\' in \'de\' and \'/cs/[...rest]\' in \'cs\'.',
      ]);
      // So is a table too wide at one level.
      const wide = Object.fromEntries(Array.from({ length: 200_000 }, (_, index) => [`/s${index}`, {}]));

      expect(touch({ ...wide, '/contact': { de: '/kontakt', cs: '/kontakt' }, '/[...rest]': { de: '/de/[...rest]', cs: '/cs/[...rest]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/contact\' in \'de\', \'cs\' to \'/kontakt\', which localizePath ranks below \'/de/[...rest]\' in \'de\' and \'/cs/[...rest]\' in \'cs\'.',
      ]);
      // Each loses where a param, a rest or a pattern of a locale the others lack leads its pathname elsewhere.
      expect(touch({ '/p/[id]': { de: '/x/[id]', cs: '/x/[id]' }, '/p/[...r]': { de: '/de/[...r]' }, '/p/_1': { de: '/de/one' } })).toEqual([
        '[i18n]: `pathnames` translates \'/p/[id]\' in \'de\' to \'/x/[id]\', which localizePath ranks below \'/de/[...r]\' in \'de\'.',
      ]);
      expect(touch({ '/b/[p0]': { 'en-US': '/b/[p0]' }, '/b/[p0]/[...r]': { en: '/w/[p0]/[...r]', de: '/w/[p0]/[...r]' }, '/[p0]/[...r]': { de: '/[p0]/[...r]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/b/[p0]/[...r]\' in \'de\' to \'/w/[p0]/[...r]\', which localizePath ranks below \'/[p0]/[...r]\' in \'de\'.',
      ]);
      expect(touch({ '/x/[p0]/[...r]': { en: '/cs/[p0]/[...r]', cs: '/cs/[p0]/[...r]' }, '/[p0]/[...r]': { en: '/[p0]/[...r]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/x/[p0]/[...r]\' in \'en\' to \'/cs/[p0]/[...r]\', which localizePath ranks below \'/[p0]/[...r]\' in \'en\'.',
      ]);
      expect(touch({ '/[p0]/x/[...r]': { cs: '/[p0]/[...r]' }, '/b/[p0]/[...r]': { de: '/b/[p0]/[...r]', cs: '/b/[p0]/[...r]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/b/[p0]/[...r]\' in \'cs\' to \'/b/[p0]/[...r]\', which localizePath ranks below \'/[p0]/[...r]\' in \'cs\'.',
      ]);
      expect(touch({ '/[...r]': { en: '/a/[...r]' }, '/[p0]/b/[...r]': { en: '/[p0]/b/[...r]', cs: '/[p0]/b/[...r]' }, '/[p0]/[p1]/[...r]': { en: '/[p0]/[p1]/[...r]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/[p0]/b/[...r]\' in \'en\' to \'/[p0]/b/[...r]\', which localizePath ranks below \'/a/[...r]\' in \'en\'.',
      ]);
      expect(touch({ '/b': { en: '/de', de: '/de' }, '/b/[...r]': { en: '/b/[...r]', de: '/b/[...r]' }, '/[p0]': { en: '/cs/[p0]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/b\' in \'en\' to \'/de\', which localizePath ranks below \'/cs/[p0]\' in \'en\'.',
      ]);
      expect(touch({ '/[p0]/[p1]': { cs: '/cs/[p0]/[p1]' }, '/[p0]': { cs: '/[p0]' }, '/[p0]/[...r]': { de: '/a/[p0]/[...r]', cs: '/a/[p0]/[...r]' }, '/[...r]': { cs: '/[...r]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/[p0]/[...r]\' in \'cs\' to \'/a/[p0]/[...r]\', which localizePath ranks below \'/[...r]\' in \'cs\'.',
      ]);
      expect(touch({ '/a/[p0]/[p1]/[...r]': { en: '/[p0]/[p1]/[...r]', de: '/[p0]/[p1]/[...r]' }, '/[p0]/[...r]': { de: '/cs/[p0]/[...r]' }, '/[p0]/[p1]': { cs: '/[p0]/[p1]' }, '/a/[p0]/[p1]/[p2]/[p3]/[...r]': { en: '/[p0]/[p1]/[p2]/[p3]/[...r]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/a/[p0]/[p1]/[...r]\' in \'de\' to \'/[p0]/[p1]/[...r]\', which localizePath ranks below \'/cs/[p0]/[...r]\' in \'de\'.',
      ]);
      expect(touch({ '/b/[...r]': { de: '/a/b/[...r]', cs: '/a/b/[...r]' }, '/[p0]/b': { de: '/[p0]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/b/[...r]\' in \'de\' to \'/a/b/[...r]\', which localizePath ranks below \'/[p0]\' in \'de\'.',
      ]);
      expect(touch({ '/[p0]/[p1]': { en: '/w/[p0]/[p1]', de: '/w/[p0]/[p1]' }, '/[p0]/[...r]': { de: '/a/[p0]/[...r]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/[p0]/[p1]\' in \'de\' to \'/w/[p0]/[p1]\', which localizePath ranks below \'/a/[p0]/[...r]\' in \'de\'.',
      ]);
      expect(touch({ '/a': { cs: '/de/a', 'en-US': '/de/a' }, '/[...r]': { 'en-US': '/de/a/[...r]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/a\' in \'en-US\' to \'/de/a\', which localizePath ranks below \'/de/a/[...r]\' in \'en-US\'.',
      ]);
      expect(touch({ '/f/[...r]': { de: '/s/[...r]', cs: '/s/[...r]' }, '/[a]/[...r]': { de: '/de/[a]/[...r]' }, '/f': { de: '/de/x' }, '/f/[b]/[c]/[...d]': { de: '/de/f/[b]/[c]/[...d]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/f/[...r]\' in \'de\' to \'/s/[...r]\', which localizePath ranks below \'/de/[a]/[...r]\' in \'de\'.',
      ]);
      // Where no pattern reads as one of them alone, the shared one serves them all.
      expect(touch({ '/contact': { de: '/kontakt', cs: '/kontakt' }, '/[...rest]': { en: '/en/[...rest]' } })).toEqual([]);
      expect(touch({ '/contact': { de: '/kontakt', cs: '/kontakt' }, '/[...rest]': { de: '/r/[...rest]', cs: '/r/[...rest]' } })).toEqual([]);
      expect(touch({ '/files/[...path]': { de: '/w/[...path]', cs: '/w/[...path]' }, '/item/[id]': { en: '/w/[id]' }, '/[...rest]': { en: '/[...rest]' } })).toEqual([]);
      // A pattern that outranks the shared one, or ranks only on pathnames it does not match, wins nothing from it.
      expect(touch({ '/files/[...path]': { de: '/dateien/[...path]', cs: '/dateien/[...path]' }, '/files/[a]': { de: '/de/files/[a]' } })).toEqual([]);
      expect(touch({ '/[x]': { de: '/k/[x]', cs: '/k/[x]' }, '/p': { de: '/de/p' }, '/[x]/[y]': { de: '/de/[x]/[y]' } })).toEqual([]);
      expect(touch({ '/blog/[slug]': { de: '/de/blog/[slug]', cs: '/cs/blog/[slug]' }, '/blog/[...rest]': { de: '/b/x/[...rest]', cs: '/b/x/[...rest]' } })).toEqual([]);
      // With its rest empty, a pattern that spells the shared one reads as it.
      expect(touch({ '/blog/[slug]': { en: '/blog/[slug]', 'en-GB': '/blog/[slug]' }, '/[...rest]': { en: '/[...rest]' } })).toEqual([]);
      expect(touch({ '/news': { de: '/de/news', 'de-CH': '/de/news' }, '/[section]/[...path]': { de: '/de/[section]/[...path]' } })).toEqual([]);
      expect(touch({ '/p/[id]': { de: '/x/[id]', cs: '/x/[id]' }, '/p/[n]/[...r]': { de: '/x/[n]/[...r]', en: '/en/x/[n]/[...r]' } })).toEqual([]);
      expect(touch(pathnames)).toEqual([]);
    });

    it.skipIf(BROWSER)('warns of a pattern with a rest whose pathnames a pattern ranked above it reads, on the server', () => {
      const touch = (table: Record<string, Record<string, string>>, path?: string, locale?: string) => {
        const { reroute, localizePath, warnings } = setup({}, { pathnames: translatePathnames(table) });

        reroute({ url: url('/') });

        return [...warnings.filter((warning) => warning.includes('outranks where')), ...(path ? [localizePath(path, locale)] : [])];
      };

      expect(touch({ '/files/[...path]': { de: '/w/[...path]' }, '/item/[id]/[...rest]': { en: '/w/[id]/[...rest]' } }, '/files/a/b', 'de')).toEqual([
        '[i18n]: `pathnames` translates \'/files/[...path]\' in \'de\' to \'/w/[...path]\', which \'/w/[id]/[...rest]\' outranks where \'[...path]\' holds 1 segment.',
        '/files/a/b',
      ]);
      expect(setup({}, { pathnames: translatePathnames({ '/files/[...path]': { de: '/w/[...path]' }, '/item/[id]/[...rest]': { en: '/w/[id]/[...rest]' } }) }).reroute({ url: url('/w/a/b') })).toBe('/item/a/b');
      // An entry above that leaves the locale out falls through to the pattern's.
      expect(touch({ '/files/[...path]': { de: '/w/[...path]' }, '/files/[id]/[...rest]': { en: '/en/f/[id]/[...rest]' }, '/item/[id]/[...rest]': { de: '/w/[id]/[...rest]' } }, '/files/a/b', 'de')).toEqual([
        '[i18n]: `pathnames` translates \'/files/[...path]\' in \'de\' to \'/w/[...path]\', which \'/w/[id]/[...rest]\' outranks where \'[...path]\' holds 1 segment.',
        '/files/a/b',
      ]);
      expect(touch({ '/about': { de: '/de/w' }, '/files/[...path]': { de: '/de/w/[...path]' } }, '/files', 'de')).toEqual([
        '[i18n]: `pathnames` translates \'/files/[...path]\' in \'de\' to \'/de/w/[...path]\', which \'/de/w\' outranks where \'[...path]\' is empty.',
        '/files',
      ]);
      expect(touch({ '/[...rest]': { en: '/[...rest]', de: '/de/[...rest]' }, '/users/[id]': { en: '/[id]', de: '/de/benutzer/[id]' } }, '/impressum', 'en')).toEqual([
        '[i18n]: `pathnames` translates \'/[...rest]\' in \'en\' to \'/[...rest]\', which \'/[id]\' outranks where \'[...rest]\' holds 1 segment.',
        '/de/impressum',
      ]);
      expect(touch({ '/[...rest]': { de: '/de/[...rest]' }, '/shop/[category]/[product]': { de: '/de/[category]/[product]' } }, '/a/b', 'de')).toEqual([
        '[i18n]: `pathnames` translates \'/[...rest]\' in \'de\' to \'/de/[...rest]\', which \'/de/[category]/[product]\' outranks where \'[...rest]\' holds 2 segments.',
        '/a/b',
      ]);
      // A pattern that reads the pathname as the same page, but as another locale's, leaves the locale without it too.
      expect(touch({ '/[slug]': { cs: '/cs/w/[slug]' }, '/[...rest]': { de: '/cs/w/[...rest]' } }, '/x', 'de')).toEqual([
        '[i18n]: `pathnames` translates \'/[...rest]\' in \'de\' to \'/cs/w/[...rest]\', which \'/cs/w/[slug]\' outranks where \'[...rest]\' holds 1 segment.',
        '/x',
      ]);
      // Each locale is named at the first length that leaves it without a pathname.
      expect(touch({ '/files/[...path]': { de: '/w/[...path]', cs: '/w/[...path]' }, '/files/[x]': { cs: '/cs/f/[x]' }, '/item/[id]/[...rest]': { en: '/w/[id]/[...rest]' } }, '/files/a/b', 'cs')).toEqual([
        '[i18n]: `pathnames` translates \'/files/[...path]\' in \'de\' to \'/w/[...path]\', which \'/w/[id]/[...rest]\' outranks where \'[...path]\' holds 1 segment.',
        '[i18n]: `pathnames` translates \'/files/[...path]\' in \'cs\' to \'/w/[...path]\', which \'/w/[id]/[...rest]\' outranks where \'[...path]\' holds 2 segments.',
        '/files/a/b',
      ]);
      // A shared pattern below outranks a pattern of one locale alone above it, where that pattern's pathname reads as another page.
      expect(touch({ '/files/[id]/[...r]': { de: '/s/[id]/[...r]', cs: '/s/[id]/[...r]' }, '/files/[...path]': { de: '/w/[...path]' }, '/f/[x]': { de: '/w/[x]' } }, '/files/a', 'de')).toEqual([
        '[i18n]: `pathnames` translates \'/files/[...path]\' in \'de\' to \'/w/[...path]\', which \'/w/[x]\' outranks where \'[...path]\' holds 1 segment.',
        '/s/a',
      ]);
      // What the ranking alone costs a locale is logged as that, never as the reader's.
      expect(touch({ '/a/[slug]': { en: '/x/[slug]', at: '/x/[slug]' }, '/a/[...rest]': { de: '/x/[...rest]', cs: '/x/[...rest]' }, '/[...all]': { de: '/d/[...all]' } })).toEqual([]);
      // Each pattern of the chains below ranks at its own depth: the deepest rest before the one that ends.
      expect(touch({ '/files/[...path]': { de: '/w/[...path]' }, '/files/[x]': { de: '/de/f/[x]' }, '/files/[x]/[y]': { de: '/de/f/[x]/[y]' }, '/item/[id]/[...rest]': { en: '/w/[id]/[...rest]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/files/[...path]\' in \'de\' to \'/w/[...path]\', which \'/w/[id]/[...rest]\' outranks where \'[...path]\' holds 3 segments.',
      ]);
      expect(touch({ '/files/[...path]': { de: '/w/[...path]' }, '/files/[x]': { de: '/de/f/[x]' }, '/item/[id]/[...rest]': { en: '/w/[id]/[...rest]' }, '/thing/[a]/[b]/[...r]': { en: '/w/[a]/[b]/[...r]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/files/[...path]\' in \'de\' to \'/w/[...path]\', which \'/w/[a]/[b]/[...r]\' outranks where \'[...path]\' holds 2 segments.',
        '[i18n]: `pathnames` translates \'/item/[id]/[...rest]\' in \'en\' to \'/w/[id]/[...rest]\', which \'/w/[a]/[b]/[...r]\' outranks where \'[...rest]\' holds 1 segment.',
      ]);
      expect(touch({ '/files/[...path]': { de: '/w/[...path]' }, '/files/[x]': { de: '/de/f/[x]' }, '/item/[id]/[...rest]': { en: '/w/[id]/[...rest]' }, '/one/[a]/[b]': { en: '/w/[a]/[b]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/files/[...path]\' in \'de\' to \'/w/[...path]\', which \'/w/[a]/[b]\' outranks where \'[...path]\' holds 2 segments.',
        '[i18n]: `pathnames` translates \'/item/[id]/[...rest]\' in \'en\' to \'/w/[id]/[...rest]\', which \'/w/[a]/[b]\' outranks where \'[...rest]\' holds 1 segment.',
      ]);
      // A rest entry the page reaches is read where its targets lead, filled as localizePath fills them.
      expect(touch({ '/a/[...r]': { de: '/w/[...r]', cs: '/w/[...r]' }, '/i/[x]/[...s]': { en: '/w/[x]/[...s]' }, '/[...q]': { de: '/z/[...q]' }, '/c/[x]/[y]/[z]/[t]': { de: '/z/[x]/[y]/[z]/[t]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/a/[...r]\' in \'cs\' to \'/w/[...r]\', which \'/w/[x]/[...s]\' outranks where \'[...r]\' holds 1 segment.',
        '[i18n]: `pathnames` translates \'/a/[...r]\' in \'de\' to \'/w/[...r]\', which \'/w/[x]/[...s]\' outranks where \'[...r]\' holds 3 segments.',
        '[i18n]: `pathnames` translates \'/[...q]\' in \'de\' to \'/z/[...q]\', which \'/z/[x]/[y]/[z]/[t]\' outranks where \'[...q]\' holds 4 segments.',
      ]);
      expect(touch({ '/a/[...r]': { de: '/w/[...r]', cs: '/w/[...r]' }, '/i/[x]/[...s]': { en: '/w/[x]/[...s]' }, '/[p]/[...q]': { de: '/z/[p]/[...q]' }, '/c/[x]/[y]/[z]': { de: '/z/a/[x]/[y]/[z]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/a/[...r]\' in \'cs\' to \'/w/[...r]\', which \'/w/[x]/[...s]\' outranks where \'[...r]\' holds 1 segment.',
        '[i18n]: `pathnames` translates \'/a/[...r]\' in \'de\' to \'/w/[...r]\', which \'/w/[x]/[...s]\' outranks where \'[...r]\' holds 3 segments.',
      ]);
      expect(touch({ '/a/[...r]': { de: '/w/[...r]', cs: '/w/[...r]' }, '/i/[x]/[...s]': { en: '/w/[x]/[...s]' }, '/a/[x]/[...q]': { de: '/z/[x]/[...q]' }, '/c/[x]/[y]/[z]/[t]': { de: '/z/[x]/[y]/[z]/[t]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/a/[...r]\' in \'cs\' to \'/w/[...r]\', which \'/w/[x]/[...s]\' outranks where \'[...r]\' holds 1 segment.',
        '[i18n]: `pathnames` translates \'/a/[...r]\' in \'de\' to \'/w/[...r]\', which \'/w/[x]/[...s]\' outranks where \'[...r]\' holds 4 segments.',
        '[i18n]: `pathnames` translates \'/a/[x]/[...q]\' in \'de\' to \'/z/[x]/[...q]\', which \'/z/[x]/[y]/[z]/[t]\' outranks where \'[...q]\' holds 3 segments.',
      ]);
      expect(touch({ '/d/[...r]': { en: '/u/[...r]' }, '/a/[...r]': { de: '/w/[...r]', cs: '/w/[...r]' }, '/i/[x]/[y]/[...s]': { en: '/w/[x]/[y]/[...s]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/a/[...r]\' in \'de\', \'cs\' to \'/w/[...r]\', which \'/w/[x]/[y]/[...s]\' outranks where \'[...r]\' holds 2 segments.',
      ]);
      expect(touch({ '/ü/[...r]': { de: '/w/[...r]', cs: '/w/[...r]' }, '/i/[x]/[...s]': { en: '/w/[x]/[...s]' }, '/ü/[y]': { de: '/de/[y]' }, '/ü/[y]/[z]': { de: '/de/[y]/[z]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/ü/[...r]\' in \'cs\' to \'/w/[...r]\', which \'/w/[x]/[...s]\' outranks where \'[...r]\' holds 1 segment.',
        '[i18n]: `pathnames` translates \'/ü/[...r]\' in \'de\' to \'/w/[...r]\', which \'/w/[x]/[...s]\' outranks where \'[...r]\' holds 3 segments.',
      ]);
      expect(touch({ '/a/[...r]': { de: '/w/[...r]', cs: '/w/[...r]' }, '/a/[x]/[...s]': { de: '/z/[x]/[...s]', fr: '/w/[x]/[...s]' }, '/y/[q]/[m]/[n]': { en: '/z/[q]/[m]/[n]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/a/[...r]\' in \'cs\' to \'/w/[...r]\', which \'/w/[x]/[...s]\' outranks where \'[...r]\' holds 1 segment.',
        '[i18n]: `pathnames` translates \'/a/[...r]\' in \'de\' to \'/w/[...r]\', which \'/w/[x]/[...s]\' outranks where \'[...r]\' holds 3 segments.',
        '[i18n]: `pathnames` translates \'/a/[x]/[...s]\' in \'de\' to \'/z/[x]/[...s]\', which \'/z/[q]/[m]/[n]\' outranks where \'[...s]\' holds 2 segments.',
      ]);
      // Where nothing translates the page to the locale, localizePath gives the pathname the localized trie reads it at.
      expect(touch({ '/a/[...r]': { de: '/w/[...r]' }, '/a/[x]/[...s]': { en: '/w/[x]/[...s]' }, '/k1/[x]': { en: '/a/[x]' }, '/k2/[x]/[y]': { en: '/a/[x]/[y]' }, '/k3/[x]/[y]/[z]': { en: '/a/[x]/[y]/[z]' } }, '/a/v', 'de')).toEqual([
        '[i18n]: `pathnames` translates \'/a/[...r]\' in \'de\' to \'/w/[...r]\', which \'/w/[x]/[...s]\' outranks where \'[...r]\' holds 4 segments.',
        '/w/v',
      ]);
      // Each locale is named at its first such length, counted from the rest and never below empty, with a value of its own in each param.
      expect(touch({ '/[p0]/[p1]/b/[...r]': { en: '/[p0]/[p1]/[...r]' }, '/[...r]': { cs: '/[...r]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/[...r]\' in \'cs\' to \'/[...r]\', which \'/[p0]/[p1]/[...r]\' outranks where \'[...r]\' holds 2 segments.',
      ]);
      expect(touch({ '/[...r]': { de: '/cs/[...r]' }, '/[p0]/[...r]': { cs: '/cs/[p0]/[...r]' }, '/x/[p0]': { de: '/cs/[p0]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/[...r]\' in \'de\' to \'/cs/[...r]\', which \'/cs/[p0]\' outranks where \'[...r]\' holds 1 segment.',
        '[i18n]: `pathnames` translates \'/[p0]/[...r]\' in \'cs\' to \'/cs/[p0]/[...r]\', which \'/cs/[p0]\' outranks where \'[...r]\' is empty.',
      ]);
      expect(touch({ '/[p0]/[...r]': { en: '/[p0]/[...r]' }, '/[p0]/[p1]/[p2]/[p3]/[p4]': { de: '/[p0]/[p1]/[p3]/[p2]/[p4]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/[p0]/[...r]\' in \'en\' to \'/[p0]/[...r]\', which \'/[p0]/[p1]/[p3]/[p2]/[p4]\' outranks where \'[...r]\' holds 4 segments.',
      ]);
      expect(touch({ '/[p0]/[...r]': { en: '/[p0]/[...r]' }, '/[p0]/[p1]/[p2]/[p3]/[p4]': { cs: '/[p1]/[p0]/[p2]/[p3]/[p4]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/[p0]/[...r]\' in \'en\' to \'/[p0]/[...r]\', which \'/[p1]/[p0]/[p2]/[p3]/[p4]\' outranks where \'[...r]\' holds 4 segments.',
      ]);
      expect(touch({ '/[p0]/[p1]/[...r]': { en: '/[p0]/[p1]/[...r]' }, '/[p0]/[p1]/[p2]': { de: '/[p1]/[p0]/[p2]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/[p0]/[p1]/[...r]\' in \'en\' to \'/[p0]/[p1]/[...r]\', which \'/[p1]/[p0]/[p2]\' outranks where \'[...r]\' holds 1 segment.',
      ]);
      // Each locale the reader leaves without a pathname is named, and no other.
      expect(touch({ '/[p0]/[...r]': { cs: '/[p0]/[...r]' }, '/[...r]': { cs: '/x/[...r]' }, '/[p0]': { de: '/[p0]', cs: '/[p0]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/[p0]/[...r]\' in \'cs\' to \'/[p0]/[...r]\', which \'/[p0]\' outranks where \'[...r]\' is empty.',
      ]);
      expect(touch({ '/[p0]': { en: '/[p0]/cs', de: '/[p0]/cs' }, '/a/[p0]/[...r]': { cs: '/[p0]/cs/[...r]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/a/[p0]/[...r]\' in \'cs\' to \'/[p0]/cs/[...r]\', which \'/[p0]/cs\' outranks where \'[...r]\' is empty.',
      ]);
      expect(touch({ '/files/[...path]': { de: '/w/[...path]', cs: '/w/[...path]' }, '/files/[id]': { de: '/w/[id]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/files/[...path]\' in \'cs\' to \'/w/[...path]\', which \'/w/[id]\' outranks where \'[...path]\' holds 1 segment.',
      ]);
      expect(touch({ '/b': { en: '/' }, '/[...r]': { en: '/[...r]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/[...r]\' in \'en\' to \'/[...r]\', which \'/\' outranks where \'[...r]\' is empty.',
      ]);
      expect(touch({ '/[p0]/b': { de: '/[p0]' }, '/[p0]/[p1]': { de: '/de/[p0]/[p1]' }, '/[p0]/x/[...r]': { de: '/[p0]/[...r]', cs: '/[p0]/[...r]' } })).toEqual([
        '[i18n]: `pathnames` translates \'/[p0]/x/[...r]\' in \'cs\' to \'/[p0]/[...r]\', which \'/[p0]\' outranks where \'[...r]\' is empty.',
      ]);
      // An entry off the pattern's own chains, which outranks it where it ends, ranks it first past its end.
      expect(touch({ '/a/[...r]': { de: '/w/[...r]', cs: '/w/[...r]' }, '/i/[x]/[...s]': { en: '/w/[x]/[...s]' }, '/[x]/[y]': { de: '/de/[x]/[y]' }, '/[x]/[y]/[z]': { de: '/de/[x]/[y]/[z]' } }, '/a/b/c/d', 'de')).toEqual([
        '[i18n]: `pathnames` translates \'/a/[...r]\' in \'cs\' to \'/w/[...r]\', which \'/w/[x]/[...s]\' outranks where \'[...r]\' holds 1 segment.',
        '[i18n]: `pathnames` translates \'/a/[...r]\' in \'de\' to \'/w/[...r]\', which \'/w/[x]/[...s]\' outranks where \'[...r]\' holds 3 segments.',
        '/a/b/c/d',
      ]);
      // An entry above that translates the page to the locale gives it its pathname, in any spelling of the locale.
      expect(touch({ '/files/[...path]': { de: '/w/[...path]' }, '/files/[id]/[...r]': { de: '/de/f/[id]/[...r]' }, '/item/[id]/[...rest]': { en: '/w/[id]/[...rest]' } })).toEqual([]);
      expect(touch({ '/files/[...path]': { 'en-US': '/w/[...path]' }, '/files/[x]': { 'en-US': '/de/f/[x]' }, '/item/[id]': { en: '/w/[id]' } })).toEqual([]);
      expect(touch({ '/a/[slug]': { en: '/x/[slug]', at: '/x/[slug]' }, '/a/[...rest]': { 'en-US': '/x/[...rest]' } })).toEqual([]);
      // A pattern that reads the pathname as a page the locale has a pathname of its own of takes nothing.
      expect(touch({ '/': { de: '/de' }, '/[...rest]': { de: '/de/[...rest]' } })).toEqual([]);
      expect(touch({ '/blog/[...slug]': { de: '/de/blog/[...slug]' }, '/blog/[id]': { de: '/de/blog/[id]' } })).toEqual([]);
      expect(touch({ '/docs/[...path]': { de: '/de/doku/[...path]' }, '/docs/api/[...path]': { de: '/de/doku/api/[...path]' } })).toEqual([]);
      expect(touch(pathnames)).toEqual([]);
    });

    it.skipIf(BROWSER)('searches a table whose patterns start with a param beside many static ones without a blow-up', () => {
      const table: Record<string, Record<string, string>> = {};

      for (let i = 0; i < 3_000; i += 1) {
        table[`/page${i}`] = { en: `/en-strana${i}`, cs: `/cs-strana${i}`, de: `/de-strana${i}` };
        table[`/[city]/service${i}`] = { en: `/[city]/en-sluzba${i}`, cs: `/[city]/cs-sluzba${i}`, de: `/[city]/de-sluzba${i}` };
      }

      const { reroute, warnings } = setup({}, { pathnames: translatePathnames(table) });
      const start = performance.now();

      expect(reroute({ url: url('/cs-strana7') })).toBe('/page7');
      // Pairing each param-led pattern with every static took seconds; the walk takes a fraction of one.
      expect(performance.now() - start).toBeLessThan(4_000);
      expect(warnings.filter((warning) => warning.includes('which takes'))).toEqual([]);
    });

    it('skips a pattern it cannot encode or name, and compiles the table once', () => {
      const { reroute, localizePath, warnings } = setup({}, {
        pathnames: translatePathnames({
          '/blog': { cs: '/cs/blog-\uD83D' },
          '/news': { cs: Object.create(null) },
          '/about': { cs: '/cs/o-nas' },
        }),
      });

      expect(reroute({ url: url('/cs/o-nas') })).toBe('/about');
      expect(reroute({ url: url('/cs/kontakt') })).toBe(undefined);
      expect(localizePath('/about', 'cs')).toBe('/cs/o-nas');
      expect(warnings).toEqual([
        '[i18n]: `pathnames` skips \'/blog\' in \'cs\': \'/cs/blog-\uD83D\' is no pathname pattern.',
        '[i18n]: `pathnames` skips \'/news\' in \'cs\': \'[object Object]\' is no pathname pattern.',
      ]);
    });

    it('warns once of a table it cannot read', () => {
      const { reroute, localizePath, warnings } = setup({}, {
        pathnames: translatePathnames({
          get '/about'(): never {
            throw new Error('nope');
          },
        }),
      });

      expect(reroute({ url: url('/cs/o-nas') })).toBe(undefined);
      expect(reroute({ url: url('/cs/kontakt') })).toBe(undefined);
      expect(localizePath('/about', 'cs')).toBe('/about');
      expect(warnings).toEqual(['[i18n]: `pathnames` cannot be read. No pathname is translated.']);
    });

    it('warns of a table that is no object', () => {
      const { reroute, warnings } = setup({}, { pathnames: translatePathnames('nope' as any) });

      expect(reroute({ url: url('/cs') })).toBe(undefined);
      expect(warnings).toEqual(['[i18n]: `pathnames` is not an object. No pathname is translated.']);
    });

    it('visits as many nodes for a table of a thousand entries as for one of ten', () => {
      const visits = (entries: number) => {
        const table = Object.fromEntries(Array.from({ length: entries }, (_, index) => [
          `/page-${index}/[id]`,
          Object.fromEntries(['cs', 'de', 'fr', 'it', 'pl'].map((locale) => [locale, `/${locale}/stranka-${index}/[id]`])),
        ]));
        const { reroute } = setup({}, { pathnames: translatePathnames({ ...table, '/[...rest]': { cs: '/cs/[...rest]' } }) });

        reroute({ url: url('/warm') });

        const get = vi.spyOn(Map.prototype, 'get');
        const results = ['/cs/stranka-5/1', '/cs/missing/1', '/de/stranka-5/1/x'].map((path) => reroute({ url: url(path) }));
        const count = get.mock.calls.length;

        get.mockRestore();

        return { results, count };
      };

      const small = visits(10);

      expect(small.results).toEqual(['/page-5/1', '/missing/1', undefined]);
      expect(visits(1000)).toEqual(small);
    });

    it('walks a pathname of ten thousand segments as it walks one of ten', () => {
      const { reroute } = translated();

      reroute({ url: url('/warm') });

      const lookups = (segments: number) => {
        const get = vi.spyOn(Map.prototype, 'get');

        expect(reroute({ url: url(`/cs${'/x'.repeat(segments)}`) })).toBe(`${'/x'.repeat(segments)}`);

        const count = get.mock.calls.length;

        get.mockRestore();

        return count;
      };

      expect(lookups(10_000)).toBe(lookups(10));
    });

    it('reroutes a pathname another of its page serves at a cost the locales of the table do not raise', () => {
      const lookups = (count: number) => {
        const locales = ['cs', ...Array.from({ length: count - 1 }, (_, index) => `l${index}`)];
        const { reroute } = setup({}, {
          pathnames: translatePathnames({
            '/about': Object.fromEntries(locales.map((locale) => [locale, `/${locale}/o-${locale}`])),
            '/[...rest]': Object.fromEntries(locales.map((locale) => [locale, `/${locale}/[...rest]`])),
          }),
        });

        reroute({ url: url('/warm') });

        const get = vi.spyOn(Map.prototype, 'get');

        expect(reroute({ url: url('/cs/about') })).toBe(undefined);
        expect(reroute({ url: url('/cs/o-cs') })).toBe('/about');

        const calls = get.mock.calls.length;

        get.mockRestore();

        return calls;
      };

      expect(lookups(50)).toBe(lookups(5));
    });

    it('types the locale of Kit.T by the instance by default', () => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- read for its type: `get()` needs a component.
      const make = () => defineI18n({
        parser: valueParser,
        loaders: [{ locale: 'en', namespace: 'common', loader: () => Promise.resolve({}) }, { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({}) }],
      }).get();

      expectTypeOf<Kit.LocaleOf<ReturnType<typeof make>>>().toEqualTypeOf<'en' | 'cs' | (string & {})>();
      expectTypeOf<Kit.T<ReturnType<typeof make>>['localizePath']>().parameter(1).toEqualTypeOf<'en' | 'cs' | (string & {}) | null | undefined>();
    });

    it('types the locale of localizePath and delocalize by the config', () => {
      const { localizePath, delocalize } = defineI18n({
        parser: valueParser,
        loaders: [{ locale: 'en', namespace: 'common', loader: () => Promise.resolve({}) }, { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({}) }],
      }, { pathnames: translatePathnames(pathnames) });

      expectTypeOf(localizePath).parameter(1).toEqualTypeOf<'en' | 'cs' | (string & {}) | null | undefined>();
      expectTypeOf(delocalize(url('/')).locale).toEqualTypeOf<'en' | 'cs' | (string & {}) | undefined>();
      // SvelteKit 3's `page.url`: its `searchParams` is no `URLSearchParams`.
      const pageUrl: Readonly<Omit<URL, 'searchParams'> & { searchParams: Omit<URLSearchParams, 'set' | 'append' | 'delete' | 'sort'> }> = url('/');

      expectTypeOf(delocalize).toBeCallableWith(pageUrl);
    });

    it('hands the core the canonical path in the form an untranslated pathname takes', async () => {
      const routed = async (path: string, table: Record<string, Record<string, string>> = pathnames) => {
        const { load } = setup({}, { pathnames: translatePathnames(table) });

        return (await load(universalEvent(path, null))).i18n.snapshot({ records: true }).route;
      };

      expect(await routed('/cs/o-n%61s')).toBe('/about');
      expect(await routed('/cs/produkty/%c5%bElu%C5%a5')).toBe('/products/%C5%BElu%C5%A5');
      expect(await routed('/cs/ab', { '/a|b': { cs: '/cs/ab' } })).toBe('/a|b');
      expect(await routed('/a%7Cb', { '/a|b': { cs: '/cs/ab' } })).toBe('/a|b');
      expect(await routed('/cs/produkty/%E0%A4%A')).toBe('/products/%E0%A4%A');
    });

    describe.skipIf(BROWSER)('server half', () => {
      it('hands the core the canonical path, so a loader\'s routes name it once', async () => {
        const { load, calls } = translated();
        const { i18n } = await load(serverEvent('/cs/o-nas', { lang: 'en', id: '/about' }));

        expect(i18n.locale).toBe('cs');
        expect(i18n.route).toBe('/about');
        expect(i18n.preferred).toBe(true);
        expect(calls).toContain('cs:about:/about');
        expect(await load(serverEvent('/cs/o-nas', { isDataRequest: true, id: '/about' }))).toEqual({ i18n: { locale: 'cs', route: '/about' } });
      });

      it('hands the core the pathname reroute leaves, in the locale of its pattern', async () => {
        const { load, calls } = translated();
        const { i18n } = await load(serverEvent('/cs/about', { lang: 'en', id: null as unknown as string }));

        expect(i18n.locale).toBe('cs');
        expect(i18n.route).toBe('/cs/about');
        expect(calls).not.toContain('cs:about:/about');
      });

      it('takes the locale of a translated pathname before preferredLocale', async () => {
        const wiring = translated({ preferredLocale: (event) => event.cookies?.get('lang') });

        expect(await html(wiring, serverEvent('/cs/o-nas', { cookie: 'en', lang: 'en' }))).toBe('<html lang="cs">');
        expect(await html(wiring, serverEvent('/about', { cookie: 'cs', lang: 'cs' }))).toBe('<html lang="en">');
        expect((await wiring.load(serverEvent('/x', { cookie: 'cs', lang: 'en' }))).i18n.locale).toBe('en');

        const shared = setup({}, { pathnames: translatePathnames({ '/team': { en: '/team', cs: '/team' } }), preferredLocale: (event) => event.cookies?.get('lang') });

        expect((await shared.load(serverEvent('/team', { cookie: 'cs', lang: 'en' }))).i18n.locale).toBe('cs');
      });

      it('checks the base path against the canonical pathname', async () => {
        const { load, warnings } = translated();

        await load(serverEvent('/cs/o-nas', { id: '/about' }));
        await load(serverEvent('/cs/produkty/1', { id: '/products/[id]' }));
        expect(warnings).toEqual([]);

        const based = translated({}, { basePath: '/repo' });

        await based.load(serverEvent('/repo/cs/o-nas', { id: '/about' }));
        expect(based.warnings).toEqual([]);
      });
    });

    describe.runIf(effectsRun)('browser', () => {
      it('loads the canonical route in the universal load, and negotiates the locale of the pathname', async () => {
        const languages = vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']);

        onTestFinished(() => languages.mockRestore());

        const { load, calls } = translated();
        const { i18n } = await load(universalEvent('/cs/o-nas', null));

        expect(i18n.locale).toBe('cs');
        expect(i18n.snapshot({ records: true }).route).toBe('/about');
        expect(calls).toContain('cs:about:/about');
      });

      it('takes the activation of the first page as its commit\'s on a translated pathname', async () => {
        const languages = vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en']);

        onTestFinished(() => languages.mockRestore());

        const runs: string[] = [];
        const wiring = setup({
          loaders: [
            { locale: 'cs', namespace: 'common', loader: () => Promise.resolve({ greeting: 'Ahoj' }) },
            {
              locale: 'cs',
              namespace: 'live',
              routes: ['/about'],
              cache: false,
              loader: ({ route }: { route: string }) => { runs.push(route); return Promise.resolve({ value: 'now' }); },
            },
          ],
        }, { pathnames: translatePathnames(pathnames) });
        const data = cell<object>(await wiring.load(universalEvent('/cs/o-nas', null)));
        const { i18n } = data.current as { i18n: any };
        const component = mount(Layout, {
          target: document.body,
          props: { use: wiring.use, get: wiring.get, get data() { return data.current; }, probe: () => {} },
        });

        onTestFinished(() => unmount(component));
        flushSync();
        await vi.waitFor(() => expect(i18n.loading).toBe(false));
        await new Promise((resolve) => setTimeout(resolve));
        expect(runs).toEqual(['/about']);
        expect(i18n.locale).toBe('cs');
      });

      it('reroutes alike before and after a switch of the locale', async () => {
        const { load, reroute } = translated();
        const before = reroute({ url: url('/cs/o-nas') });
        const { i18n } = await load(universalEvent('/about', wire({ i18n: { locale: 'en', route: '/about' } })));

        await i18n.setLocale('cs');
        expect(reroute({ url: url('/cs/o-nas') })).toBe(before);
        expect(reroute({ url: url('/about') })).toBe(undefined);
      });
    });
  });

  describe('domains', () => {
    const loaders = (...locales: string[]) => locales.map((locale) => ({ locale, namespace: 'common', loader: () => Promise.resolve({}) }));
    const map = { 'https://example.com': ['en', 'de'], 'https://example.cz': 'cs' };
    const hosted = (options: Kit.Options = {}, extra: Record<string, any> = {}) => setup({ loaders: loaders('en', 'cs', 'de'), ...extra }, { domains: localeDomains(map), ...options });
    const at = (href: string, options: EventOptions = {}) => {
      const { pathname } = new URL(href);

      return { ...serverEvent(pathname, options), url: new URL(href) };
    };

    it('serves no locale at a domain without a map', () => {
      const { delocalize, localizeHref, warnings } = setup();
      const based = setup({ basePath: '/repo/' });

      expect(delocalize(new URL('https://example.cz/about'))).toEqual({ path: '/about' });
      expect(localizeHref('/about', 'cs')).toBe('/about');
      expect(localizeHref('/about', 'cs', new URL('https://example.com/'))).toBe('/about');
      expect(based.localizeHref('/', 'cs')).toBe('/repo/');
      expect(warnings).toEqual([]);
    });

    it.skipIf(BROWSER)('reads no defaultLocale map on a host it lists', async () => {
      const { load } = hosted({}, { defaultLocale: { sk: 'de', '*': 'de' } });
      const locale = async (href: string, lang: string) => (await load(at(href, { lang, isDataRequest: true }))).i18n.locale;

      expect(await locale('https://example.com/', 'sk')).toBe('en');
      expect(await locale('https://example.cz/', 'sk')).toBe('cs');
      expect(await locale('https://preview.test/', 'sk')).toBe('de');
    });

    it.skipIf(BROWSER)('reads a fallbackLocale map on a host it lists: the host\'s first in place of `*`, and the list of the locale it negotiated', async () => {
      const tables: Record<string, Record<string, string>> = { en: { a: 'en a', b: 'en b', c: 'en c' }, cs: { a: 'cs a', b: 'cs b' }, de: { a: 'de a' } };
      const { load } = hosted({}, {
        loaders: Object.keys(tables).map((locale) => ({ locale, namespace: 'common', loader: () => Promise.resolve(tables[locale]) })),
        fallbackLocale: { de: ['cs', 'en'], '*': 'de' },
      });
      const locale = async (href: string, lang: string) => (await load(at(href, { lang, isDataRequest: true }))).i18n.locale;

      expect(await locale('https://example.com/', 'fr')).toBe('en');
      expect(await locale('https://example.cz/', 'fr')).toBe('cs');
      expect(await locale('https://preview.test/', 'fr')).toBe('de');

      const page = await load(at('https://example.com/', { lang: 'de' }));

      expect(page.i18n.locale).toBe('de');
      expect(Object.keys(page.i18n.translations ?? {}).sort()).toEqual(['cs', 'de', 'en']);

      const { i18n } = await load({ ...universalEvent('/', wire(page)), url: new URL('https://example.com/') });

      expect(['a', 'b', 'c', 'd'].map((key) => i18n.t(`common.${key}`))).toEqual(['de a', 'cs b', 'en c', 'common.d']);
    });

    it('reads no hostname in delocalize without a map', () => {
      const { delocalize } = setup();
      const url = new URL('https://example.cz/about');
      let reads = 0;
      const counted = new Proxy(url, {
        get: (target, property) => {
          if (property === 'hostname') reads += 1;

          return Reflect.get(target, property, target);
        },
      });

      expect(delocalize(counted)).toEqual({ path: '/about' });
      expect(reads).toBe(0);
    });

    it('logs what localeDomains() did not make through the config\'s logger, once, at first use, and serves no locale at a domain', () => {
      const key = Symbol.for('@sveltekit-i18n/base/kit/domains@1');
      const other = Object.freeze({ [Symbol.for('@sveltekit-i18n/base/kit/domains@0')]: () => ({}) });
      const bound = { locales: () => ['cs'], origin: () => 'https://example.cz' };
      const misshapen = Object.keys(bound).flatMap((member) => [undefined, null, true, {}].map((value) => Object.freeze({ [key]: () => ({ ...bound, [member]: value }) })));
      const throwing = Object.freeze({ [key]: () => { throw new Error('bind'); } });

      for (const domains of [map, localeDomains, other, ...misshapen, throwing, Object.freeze({}), translatePathnames({})]) {
        const { delocalize, localizeHref, warnings } = setup({ loaders: loaders('en', 'cs') }, { domains: domains as any });

        expect(warnings).toEqual([]);
        expect(delocalize(new URL('https://example.cz/about'))).toEqual({ path: '/about' });
        expect(localizeHref('/about', 'cs')).toBe('/about');
        expect(warnings).toEqual(['[i18n]: `domains` takes what `localeDomains(map)` of a compatible version of the package returns. No locale is served at a domain.']);
      }

      for (const domains of [undefined, null]) {
        const { localizeHref, warnings } = setup({}, { domains: domains as any });

        expect(localizeHref('/about', 'cs')).toBe('/about');
        expect(warnings).toEqual([]);
      }
    });

    it('takes the binding of another copy of the package by its registry key', () => {
      const key = Symbol.for('@sveltekit-i18n/base/kit/domains@1');
      const domains = localeDomains({ 'https://example.cz': 'cs', 'https://example.com': 'en' });
      const copied = Object.freeze({ [key]: (domains as unknown as Record<symbol, unknown>)[key] }) as unknown as typeof domains;
      const { localizeHref, warnings } = setup({}, { domains: copied });

      expect(Object.isFrozen(domains)).toBe(true);
      expect(localizeHref('/about', 'cs')).toBe('https://example.cz/about');
      expect(warnings).toEqual([]);
    });

    it('compiles a map once per defineI18n(), with that config\'s locales', () => {
      const shared = localeDomains({ 'https://example.cz': 'cs_CZ', 'https://example.com': 'en' });
      const custom = setup({ sanitizeLocales: (locale: string) => locale.replace('_', '-'), loaders: loaders('en', 'cs-CZ') }, { domains: shared });
      const plain = setup({ sanitizeLocales: false, loaders: loaders('en', 'cs_CZ') }, { domains: shared });

      expect(custom.delocalize(new URL('https://example.cz/'))).toEqual({ path: '/', domain: 'cs-CZ' });
      expect(plain.delocalize(new URL('https://example.cz/'))).toEqual({ path: '/', domain: 'cs_CZ' });
      expect(custom.localizeHref('/', 'cs-cz')).toBe('https://example.cz/');
      expect([custom.warnings, plain.warnings]).toEqual([[], []]);
    });

    it('matches a host by its name, whatever its case, a trailing dot, its scheme and its port', () => {
      const { delocalize } = hosted();

      for (const href of ['https://example.cz/', 'http://EXAMPLE.cz:5173/', 'https://example.cz./']) {
        expect(delocalize(new URL(href)).domain).toBe('cs');
      }

      expect(delocalize({ pathname: '/', search: '', hash: '', hostname: 'Example.CZ.' }).domain).toBe('cs');
      expect(delocalize(new URL('https://www.example.cz/')).domain).toBe(undefined);
      expect(delocalize(new URL('https://__proto__/')).domain).toBe(undefined);
      expect(delocalize({ pathname: '/', search: '', hash: '' })).toEqual({ path: '/' });
    });

    it('reads an internationalized domain name as URL does', () => {
      const { delocalize, localizeHref, warnings } = setup({ loaders: loaders('en', 'cs') }, { domains: localeDomains({ 'https://příklad.cz': 'cs', 'https://example.com': 'en' }) });

      expect(delocalize(new URL('https://příklad.cz/')).domain).toBe('cs');
      expect(delocalize(new URL('https://xn--pklad-zsa96e.cz/')).domain).toBe('cs');
      expect(localizeHref('/', 'cs')).toBe('https://xn--pklad-zsa96e.cz/');
      expect(warnings).toEqual([]);
    });

    it('gives the first locale of a host, beside the locale of its pathname', () => {
      const { delocalize } = hosted({ pathnames: translatePathnames({ '/about': { cs: '/cs/o-nas' } }) });

      expect(delocalize(new URL('https://example.com/cs/o-nas?q=1'))).toEqual({ path: '/about?q=1', locale: 'cs', domain: 'en' });
      expect(delocalize(new URL('https://example.cz/about'))).toEqual({ path: '/about', domain: 'cs' });
      expect(delocalize(new URL('https://localhost:5173/cs/o-nas'))).toEqual({ path: '/about', locale: 'cs' });
    });

    it('links a locale to the origin of its host where the link leaves the host it is on', () => {
      const { localizeHref } = hosted({}, { basePath: '/repo' });
      const com = new URL('https://example.com/repo/x');
      const cz = new URL('https://example.cz/repo/x');

      expect(localizeHref('/about?q=1#top', 'cs')).toBe('https://example.cz/repo/about?q=1#top');
      expect(localizeHref('/about', 'de')).toBe('https://example.com/repo/about');
      expect(localizeHref('/about', 'cs', com)).toBe('https://example.cz/repo/about');
      expect(localizeHref('/about', 'cs', cz)).toBe('/repo/about');
      expect(localizeHref('/about', 'de', cz)).toBe('https://example.com/repo/about');
      expect(localizeHref('/about', 'de', com)).toBe('/repo/about');
      expect(localizeHref('/about', 'CS', com)).toBe('https://example.cz/repo/about');
      // A host the map does not list stays where it is: a dev server, a preview.
      expect(localizeHref('/about', 'cs', new URL('http://localhost:5173/'))).toBe('/repo/about');
      expect(localizeHref('/about', 'cs', null)).toBe('https://example.cz/repo/about');
      // A locale no host serves, or none.
      expect(localizeHref('/about', 'fr', com)).toBe('/repo/about');
      expect(localizeHref('/about', 'fr')).toBe('/repo/about');
      expect(localizeHref('/about', undefined)).toBe('/repo/about');
      // What is no path of the app.
      for (const path of ['//evil.test/x', 'https://evil.test/x', 'about', '']) expect(localizeHref(path, 'cs')).toBe(path);
    });

    it('keeps the links off a pathname that starts with several slashes on the hosts of the map', () => {
      const hosts = new Set(['example.com', 'example.cz']);

      for (const basePath of [undefined, '/repo']) {
        const { delocalize, localizeHref } = hosted({ pathnames: translatePathnames({ '/about': { en: '/about', cs: '/o-nas', de: '/ueber-uns' } }) }, { basePath });

        for (const [host, pathname] of [['example.com', '//evil.com/x'], ['example.com', '///evil.com'], ['example.cz', '//evil.com/cs/o-nas'], ['example.com', '//']]) {
          const at = new URL(`https://${host}${basePath ?? ''}${pathname}`);

          for (const locale of ['en', 'cs', 'de']) {
            for (const href of [localizeHref(delocalize(at).path, locale, at), localizeHref(delocalize(at).path, locale)]) expect(hosts.has(new URL(href, at).hostname)).toBe(true);
          }
        }
      }
    });

    it('translates the path of a link to another host', () => {
      const { delocalize, localizeHref } = hosted({ pathnames: translatePathnames({ '/about': { en: '/about', cs: '/o-nas', de: '/ueber-uns' } }) });
      const switched = (from: string, locale: string) => localizeHref(delocalize(new URL(from)).path, locale, new URL(from));

      expect(localizeHref('/about', 'cs', new URL('https://example.com/'))).toBe('https://example.cz/o-nas');
      expect(switched('https://example.com/ueber-uns', 'cs')).toBe('https://example.cz/o-nas');
      expect(switched('https://example.cz/o-nas', 'de')).toBe('https://example.com/ueber-uns');
      expect(switched('https://example.com/o-nas', 'en')).toBe('/about');
    });

    it('reroutes a pathname only where localizePath gives it in a locale of its host', () => {
      const { reroute } = hosted({ pathnames: translatePathnames({ '/about': { de: '/ueber-uns', cs: '/o-nas' } }) });
      const served = (href: string) => reroute({ url: new URL(href) });

      expect(served('https://example.cz/o-nas')).toBe('/about');
      expect(served('https://example.com/o-nas')).toBe(undefined);
      expect(served('https://example.com/ueber-uns')).toBe('/about');
      expect(served('https://example.cz/ueber-uns')).toBe(undefined);
      // A host the map does not list serves every locale's pathname, as without `domains`.
      expect(served('http://localhost:5173/o-nas')).toBe('/about');
      expect(served('http://localhost:5173/ueber-uns')).toBe('/about');
      // And so does a URL without a hostname.
      expect(reroute({ url: { pathname: '/o-nas' } })).toBe('/about');

      // A pathname only a locale without one of its own reaches is served on that locale's host alone.
      const fallen = setup({ loaders: loaders('en', 'cs', 'de', 'fr') }, {
        pathnames: translatePathnames({ '/blog/[...rest]': { cs: '/clanky/[...rest]', de: '/clanky/[...rest]' }, '/news/[...rest]': { en: '/blog/[...rest]' }, '/[...rest]': { cs: '/cs/[...rest]', de: '/de/[...rest]', en: '/en/[...rest]' } }),
        domains: localeDomains({ 'https://example.com': ['en', 'fr'], 'https://example.cz': 'cs', 'https://example.de': 'de' }),
      });

      expect(fallen.localizePath('/blog/x', 'fr')).toBe('/clanky/x');
      expect(fallen.reroute({ url: new URL('https://example.com/clanky/x') })).toBe('/blog/x');
      expect(fallen.reroute({ url: new URL('https://example.cz/clanky/x') })).toBe(undefined);
      expect(fallen.reroute({ url: new URL('https://example.de/clanky/x') })).toBe(undefined);
      expect(fallen.reroute({ url: new URL('https://example.cz/cs/blog/x') })).toBe('/blog/x');
    });

    it('reads a pathname as the one locale of its host it is served in', () => {
      const { delocalize, localizeHref } = hosted({ pathnames: translatePathnames({ '/about': { de: '/de/ueber-uns', cs: '/about' } }) });
      const at = (href: string) => delocalize(new URL(href));

      expect(at('https://example.com/about')).toEqual({ path: '/about', locale: 'en', domain: 'en' });
      expect(at('https://example.com/de/ueber-uns')).toEqual({ path: '/about', locale: 'de', domain: 'en' });
      expect(at('https://example.cz/about')).toEqual({ path: '/about', locale: 'cs', domain: 'cs' });
      expect(at('http://localhost:5173/about')).toEqual({ path: '/about', locale: 'cs' });
      // So the domain recipe keeps a host's own page where it is.
      expect(localizeHref(at('https://example.com/about').path, at('https://example.com/about').locale, new URL('https://example.com/about'))).toBe('/about');
      // A pathname no locale of its host is served at keeps the locale it pins, which the recipe sends to its host.
      expect(at('https://example.cz/de/ueber-uns')).toEqual({ path: '/about', locale: 'de', domain: 'cs' });

      // A pathname several locales of the host are served at belongs to none of them.
      const shared = hosted({ pathnames: translatePathnames({ '/blog': { en: '/weblog', de: '/weblog', cs: '/blog' } }) });

      expect(shared.delocalize(new URL('https://example.com/weblog'))).toEqual({ path: '/blog', domain: 'en' });
      expect(shared.delocalize(new URL('https://example.cz/weblog'))).toEqual({ path: '/blog', domain: 'cs' });
    });

    it('serves no pathname of a locale no domain lists on a host the map lists', () => {
      const { reroute, localizeHref, warnings } = setup({ loaders: loaders('en', 'cs', 'de') }, {
        pathnames: translatePathnames({ '/about': { cs: '/cs/o-nas', de: '/de/ueber-uns' } }),
        domains: localeDomains({ 'https://example.com': ['en', 'de'] }),
      });

      expect(localizeHref('/about', 'cs', new URL('https://example.com/'))).toBe('/cs/o-nas');
      expect(reroute({ url: new URL('https://example.com/cs/o-nas') })).toBe(undefined);
      expect(reroute({ url: new URL('http://localhost:5173/cs/o-nas') })).toBe('/about');
      expect(warnings).toEqual(['[i18n]: `domains` leaves out \'cs\', which no domain serves.']);
    });

    it('loads the route reroute serves on the host of the universal load', async () => {
      const visit = async (href: string, locale: string) => {
        const runs: string[] = [];
        const about = ['cs', 'de'].map((code) => ({ locale: code, namespace: 'about', routes: ['/about'], loader: () => { runs.push(code); return Promise.resolve({}); } }));
        const { load } = hosted({ pathnames: translatePathnames({ '/about': { de: '/ueber-uns', cs: '/o-nas' } }) }, { loaders: [...loaders('en', 'cs', 'de'), ...about] });
        const { pathname } = new URL(href);

        await load({ ...universalEvent(pathname, { i18n: { locale, route: pathname } }), url: new URL(href) });

        return runs;
      };

      expect(await visit('https://example.cz/o-nas', 'cs')).toEqual(['cs']);
      expect(await visit('https://example.com/o-nas', 'de')).toEqual([]);
      expect(await visit('http://localhost:5173/o-nas', 'cs')).toEqual(['cs']);
    });

    it('logs what is wrong with the map once, at first use, and serves the rest', () => {
      const { delocalize, localizeHref, warnings } = setup({ loaders: loaders('en', 'cs', 'de', 'sk') }, {
        domains: localeDomains({
          'example.org': 'en',
          'https://example.org/path': 'en',
          'https://example.org/?q': 'en',
          'https://example.org/#h': 'en',
          'https://user@example.org': 'en',
          'ftp://example.org': 'en',
          'https://example.com': ['en', 'de'],
          'http://EXAMPLE.com:8080': 'sk',
          'https://example.cz': ['cs', 'en', 'fr'],
          'https://example.de': ['it'],
          'https://example.at': [],
          'https://example.ch': [1 as any],
          'https://example.it': '',
          // eslint-disable-next-line no-sparse-arrays
          'https://example.pl': [, 'cs'] as any,
        }),
      });

      expect(warnings).toEqual([]);
      expect(delocalize(new URL('https://example.cz/')).domain).toBe('cs');

      expect(warnings).toEqual([
        ...['example.org', 'https://example.org/path', 'https://example.org/?q', 'https://example.org/#h', 'https://user@example.org', 'ftp://example.org'].map((key) => `[i18n]: \`domains\` skips '${key}': it is no origin.`),
        '[i18n]: `domains` skips \'http://EXAMPLE.com:8080\': \'https://example.com\' serves its host.',
        '[i18n]: `domains` skips \'en\' at \'https://example.cz\': \'https://example.com\' serves it.',
        ...['https://example.at', 'https://example.ch', 'https://example.it', 'https://example.pl'].map((key) => `[i18n]: \`domains\` skips '${key}': its value is no locale or list of locales.`),
        '[i18n]: `domains` lists \'fr\', \'it\', which the config serves no translations for.',
        '[i18n]: `domains` leaves out \'sk\', which no domain serves.',
      ]);

      expect(delocalize(new URL('https://example.de/')).domain).toBe(undefined);
      expect(localizeHref('/', 'sk')).toBe('/');
      expect(localizeHref('/', 'en')).toBe('https://example.com/');
      expect(warnings).toHaveLength(14);
    });

    it('logs a map that is no object or cannot be read, once', () => {
      const throwing = new Proxy({}, { ownKeys: () => { throw new Error('read'); } });

      for (const [value, message] of [['nope', 'is not an object. No locale is served at a domain'], [throwing, 'cannot be read. No locale is served at a domain']] as const) {
        const { localizeHref, delocalize, warnings } = setup({}, { domains: localeDomains(value as any) });

        expect(localizeHref('/', 'cs')).toBe('/');
        expect(delocalize(new URL('https://example.cz/'))).toEqual({ path: '/' });
        expect(warnings).toEqual([`[i18n]: \`domains\` ${message}.`]);
      }
    });

    it('types the locales of the map by the config it goes to', () => {
      const config = { parser: valueParser, loaders: loaders('en', 'cs') as [{ locale: 'en'; namespace: 'common'; loader: () => Promise<object> }, { locale: 'cs'; namespace: 'common'; loader: () => Promise<object> }] };

      defineI18n(config, { domains: localeDomains({ 'https://example.cz': 'cs', 'https://example.com': ['en', 'fr'] }) });

      const { localizeHref, delocalize } = defineI18n(config, { domains: localeDomains({ 'https://example.cz': 'cs' }) });

      expectTypeOf(localizeHref).parameter(1).toEqualTypeOf<'en' | 'cs' | (string & {}) | null | undefined>();
      expectTypeOf(delocalize(url('/')).domain).toEqualTypeOf<'en' | 'cs' | (string & {}) | undefined>();
      expectTypeOf(localeDomains({ 'https://example.cz': 'cs' })).toEqualTypeOf<Kit.Domains>();

      // Options annotated without a locale still fit.
      const options: Kit.Options = { domains: localeDomains({ 'https://example.cz': 'cs' }) };

      defineI18n(config, options);

      // And so do options and domains annotated with the config's locales.
      const closed: Kit.Options<'en' | 'cs'> = { domains: localeDomains({ 'https://example.cz': 'cs' }) };

      defineI18n(config, closed);
      defineI18n(config, { domains: localeDomains<'en' | 'cs'>({ 'https://example.cz': 'cs', 'https://example.com': 'en' }) });
      // @ts-expect-error a locale is a string
      localeDomains({ 'https://example.cz': 1 });
    });

    describe.skipIf(BROWSER)('server half', () => {
      it('negotiates among the locales of the host, and falls back to its first, which no visitor preferred', async () => {
        const wiring = hosted({ preferredLocale: (event) => event.cookies?.get('lang') }, { initLocale: 'cs', fallbackLocale: 'cs' });
        const answer = async (href: string, options: EventOptions) => {
          const { locale, preferred } = (await wiring.load(at(href, options))).i18n;

          return { locale, preferred };
        };

        expect(await answer('https://example.cz/', { lang: 'en' })).toEqual({ locale: 'cs', preferred: undefined });
        expect(await answer('https://example.com/', { lang: 'de, en;q=0.5' })).toEqual({ locale: 'de', preferred: undefined });
        expect(await answer('https://example.com/', { lang: 'cs' })).toEqual({ locale: 'en', preferred: undefined });
        expect(await answer('https://example.com/', { lang: 'cs', cookie: 'de' })).toEqual({ locale: 'de', preferred: true });
        expect(await answer('https://example.com/', { lang: 'de', cookie: 'cs' })).toEqual({ locale: 'de', preferred: undefined });
        expect(await answer('https://example.cz/', { lang: 'de', cookie: 'de' })).toEqual({ locale: 'cs', preferred: undefined });
        expect(await answer('https://example.com/', { lang: 'de-AT' })).toEqual({ locale: 'de', preferred: undefined });
        // The host's first locale is passed over for a visitor who refused it, while another of its locales stands.
        expect(await answer('https://example.com/', { lang: 'cs, en;q=0' })).toEqual({ locale: 'de', preferred: undefined });
        expect(await answer('https://example.com/', { lang: 'cs', cookie: 'en;q=0' })).toEqual({ locale: 'de', preferred: undefined });
        expect(await answer('https://example.com/', { lang: 'en;q=0, de;q=0' })).toEqual({ locale: 'en', preferred: undefined });
        expect(await answer('https://example.com/', { lang: '*', cookie: 'en;q=0' })).toEqual({ locale: 'de', preferred: undefined });
        expect(await answer('https://example.com/', { lang: 'en;q=0', cookie: 'en' })).toEqual({ locale: 'en', preferred: true });
        expect(await answer('https://example.cz/', { lang: 'cs;q=0, en' })).toEqual({ locale: 'cs', preferred: undefined });
        // A host the map does not list negotiates among every locale, as without `domains`.
        expect(await answer('http://localhost:5173/', { lang: 'cs' })).toEqual({ locale: 'cs', preferred: undefined });
        expect(await answer('http://sveltekit-prerender/', { lang: '' })).toEqual({ locale: 'cs', preferred: undefined });
        expect(await answer('https://www.example.com/', { lang: 'fr', cookie: 'de' })).toEqual({ locale: 'de', preferred: true });
        expect(await html(wiring, at('https://example.cz/', { lang: 'en' }))).toBe('<html lang="cs">');
        expect(await wiring.load(at('https://example.cz/x', { lang: 'en', isDataRequest: true }))).toEqual({ i18n: { locale: 'cs', route: '/x' } });
      });

      it('takes the locale of a translated pathname only where its host serves it', async () => {
        const wiring = hosted({
          pathnames: translatePathnames({
            '/about': { en: '/about', de: '/de/ueber-uns', cs: '/o-nas' },
            '/[...rest]': { en: '/[...rest]', de: '/de/[...rest]', cs: '/[...rest]' },
          }),
        });
        const answer = async (href: string, options: EventOptions = {}) => {
          const { locale, route, preferred } = (await wiring.load(at(href, options))).i18n;

          return { locale, route, preferred };
        };

        expect(await answer('https://example.cz/about', { lang: 'en' })).toEqual({ locale: 'cs', route: '/about', preferred: undefined });
        expect(await answer('https://example.cz/o-nas', { lang: 'en' })).toEqual({ locale: 'cs', route: '/about', preferred: true });
        expect(await answer('https://example.com/de/ueber-uns', { lang: 'en' })).toEqual({ locale: 'de', route: '/about', preferred: true });
        expect(await answer('https://example.com/about', { lang: 'de' })).toEqual({ locale: 'en', route: '/about', preferred: true });
        expect(await answer('https://example.com/o-nas', { lang: 'de' })).toEqual({ locale: 'de', route: '/o-nas', preferred: undefined });
        expect(await answer('http://localhost:5173/de/ueber-uns', { lang: 'cs' })).toEqual({ locale: 'de', route: '/about', preferred: true });
      });

      it('takes the locale of its host a pathname is served in', async () => {
        const wiring = hosted({ pathnames: translatePathnames({ '/about': { de: '/de/ueber-uns', cs: '/about' }, '/contact': { de: '/kontakt', cs: '/kontakt' } }) });
        const answer = async (href: string, options: EventOptions = {}) => {
          const { locale, route, preferred } = (await wiring.load(at(href, options))).i18n;

          return { locale, route, preferred };
        };

        // The same prerendered file answers on every host, so a locale the host gives is no visitor's choice.
        expect(await answer('https://example.com/about', { lang: 'de' })).toEqual({ locale: 'en', route: '/about', preferred: undefined });
        expect(await answer('https://example.cz/about', { lang: 'en' })).toEqual({ locale: 'cs', route: '/about', preferred: true });
        expect(await answer('http://localhost:5173/about', { lang: 'en' })).toEqual({ locale: 'cs', route: '/about', preferred: true });
        expect(await answer('https://example.com/kontakt', { lang: 'en' })).toEqual({ locale: 'de', route: '/contact', preferred: undefined });
        expect(await answer('https://example.cz/kontakt', { lang: 'en' })).toEqual({ locale: 'cs', route: '/contact', preferred: undefined });
      });
    });

    describe.runIf(effectsRun)('browser', () => {
      it('negotiates among the locales of the host in an app without a server load', async () => {
        const languages = vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['cs', 'de']);

        onTestFinished(() => languages.mockRestore());

        const { load } = hosted();
        const { i18n } = await load({ ...universalEvent('/', null), url: new URL('https://example.com/') });

        expect(i18n.locale).toBe('de');
      });
    });
  });
});
