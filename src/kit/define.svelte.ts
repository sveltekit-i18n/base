import { getContext, setContext, untrack } from 'svelte';

import { BROWSER } from '#kit-env';
import { serverHalf } from '#kit-server';

import { I18n, pagePreload } from '../I18n.svelte.js';
import { logError, logger, loggerFactory, setLogger } from '../logger.js';
import type { Config, Loader, Snapshot } from '../types.js';
import type { LocaleRequest } from '../utils.js';
import { cachedBy, configLocales, DEFAULT_OF_ALL, fallbackLocalesOf, listedForAll, localeLoaders, matchLocale, matchRequest, oneLeadingSlash, paramsSignature, quietlySanitized, readRequest, refusedBy, refusesLocale, reportInitLocale, resolveLoaders, routedPathname, routeLoaders, sanitizeSelection, sanitizeLocales, sanitizerFactory, textDirection, withoutBasePath } from '../utils.js';
import { HOSTING, TRANSLATION, type Hosting, type Negotiated, type Params, type Setup, type Shared, type Translation } from './internal.js';
import type { Kit } from './types.js';

// Registry-wide, so two copies of this package meet: the context key, and the
// key of the pass the universal branch hands `use()` in `data`.
const KEY = Symbol.for('@sveltekit-i18n/base/kit');

/**
 * A commit's switch of the locale: the locale active as it started, the one
 * the tab was heading for then, the one it switches to, the answer it
 * replaced, whether it landed, once it settles, whether each stay committed
 * while it was under way landed, and whether the tab has shown the locale
 * it switches to since it started.
 */
type Switching = {
  from?: string;
  back?: string;
  to: string;
  previous?: string;
  landed: Promise<boolean>;
  failed: boolean;
  stays: Array<Promise<boolean>>;
  reached: boolean;
};

/** What a commit waits on while a switch is under way, and how each landed, once all settled. */
type Lapse = { commit: number; switching: Switching; outcomes?: boolean[] };

/**
 * What one run of the universal branch saw: the instance, what its extensions
 * made of it, the server's answer, whether it takes the tab's answer at commit
 * instead, the route, the locale the tab was heading for as it started, with
 * the switch under way that gave it, and the token of its preload.
 */
type Pass = { i18n: I18n; surface: unknown; locale: string | undefined; follows: boolean; route: string; seen: string | undefined; via?: Switching; preloaded?: Loader.Preloaded };

/** What the config's loaders and tables settle for the wiring, read once. */
type Configured = { locales: string[]; handOver: boolean; loaders: Loader.Resolved[] };

const passOf = (data: unknown): Pass | undefined => (data as Record<PropertyKey, Pass | undefined> | null | undefined)?.[KEY];

const UNTRANSLATED: Translation = { canonical: (pathname) => ({ pathname }), served: (pathname) => pathname, localizePath: (path) => path };
const UNHOSTED: Hosting = { locales: () => undefined, origin: () => undefined };

/** `url[property]`, or nothing where SvelteKit hides it: the search while prerendering, the hash in a `load`. */
const visible = (url: Pick<URL, 'search' | 'hash'>, property: 'search' | 'hash'): string => {
  try {
    return url[property];
  } catch {
    return '';
  }
};

const isServerEvent = (event: Kit.ServerLoadEvent<Params> | Kit.UniversalLoadEvent<Params>): event is Kit.ServerLoadEvent<Params> => 'cookies' in event;

/**
 * Wires SvelteKit to an instance of `config`: a `handle` hook, the root
 * layout's `load`, `use()` / `get()` for components, the translated
 * pathnames of `options.pathnames` and the domains of `options.domains`. The
 * server builds an instance per request; the browser keeps one per tab.
 */
export const defineI18n = <const C extends Config.T<any, any> = Config.T<any, any>>(
  config: C,
  options: Kit.Options<Config.LocaleInput<Config.LocalesFromConfig<C>>> = {},
): Kit.T<InstanceType<typeof I18n<C>>, Config.LocaleInput<Config.LocalesFromConfig<C>>> => {
  // The constructor would start an `initLocale` load of its own, next to the
  // negotiated one; here `initLocale` is a negotiation candidate instead. The
  // wiring drives the core itself, whatever the extensions make of it.
  const create = (): I18n => new I18n({ ...config, initLocale: undefined, extensions: undefined }) as unknown as I18n;

  const pipe = (i18n: I18n): unknown => (config.extensions ?? []).reduce<unknown>((acc, extension) => extension(acc), i18n);

  const sanitize = sanitizerFactory(config.sanitizeLocales);
  const sanitized = (locale: string | null | undefined): string | undefined => (locale ? sanitize(locale)[0] : undefined);

  let configured: Configured | undefined;
  // The negotiation's last candidates in a config without `defaultLocale`,
  // and `fallbackLocale`, each spelled as the config's locales are and so
  // sanitized alike.
  let defaults: Array<string | undefined> = [];
  let fallback: Config.FallbackLocale;
  // What `defaultLocale` selects for each locale it names and, under `'*'`,
  // for every other: the locales served of those it lists.
  let selection: Record<string, string[]> = {};
  // The locales a `defaultLocale` map names.
  let keys: string[] = [];

  // Resolved on first use, never at import, and once: resolving the loaders
  // and sanitizing reports what is wrong with them.
  const resolved = (): Configured => {
    if (configured) return configured;

    if (config.log) setLogger(loggerFactory(config.log));

    // The instances it builds leave `initLocale` out, so the config reports it here.
    reportInitLocale(config);

    try {
      const loaders = cachedBy(resolveLoaders(config.loaders, config.sanitizeLocales), config.cache);

      configured = { locales: configLocales(config, loaders), handOver: !loaders.some(({ cache }) => cache === false), loaders };
    } catch {
      // The instance reports a malformed config itself.
      configured = { locales: [], handOver: false, loaders: [] };
    }

    const stated = sanitizeSelection(config.defaultLocale, sanitize);

    selection = Object.fromEntries(Object.entries(typeof stated === 'string' ? { [DEFAULT_OF_ALL]: stated } : stated ?? {}).flatMap(([key, listed]) => {
      // As spelled, which is how the core reads it.
      const served = [listed].flat().filter((candidate) => configured?.locales.includes(candidate));

      return served.length ? [[key, served]] : [];
    }));
    keys = Object.keys(selection).filter((key) => key !== DEFAULT_OF_ALL);
    fallback = sanitizeSelection(config.fallbackLocale, sanitize, true);
    // A config that states `defaultLocale` selects by it alone.
    defaults = stated ? [] : [sanitized(config.initLocale), ...listedForAll(fallback)];

    return configured;
  };

  const locales = (): string[] => resolved().locales;

  let reported = false;

  const preferred = (event: Kit.Event<Params>): string | null | undefined => {
    try {
      // Typed for string params; a param a matcher parsed misses as no locale.
      return options.preferredLocale?.(event as Kit.Event);
    } catch (error) {
      if (!reported) logError('`preferredLocale` failed. Negotiating without it.', error);

      reported = true;

      return undefined;
    }
  };

  // What `preferredLocale` returns is the visitor's, so it goes through a
  // custom sanitizer silently — a value it rejects is matched as it is — and
  // never through the default one, which warns on every tag `Intl` does not
  // know: either would turn a visitor's cookie into a report per request.
  const visitorSanitized = (locale: string | null | undefined): string | null | undefined => {
    const { sanitizeLocales: custom } = config;

    if (!locale || typeof custom !== 'function') return locale;

    try {
      const result = custom(`${locale}`);

      return result ? `${result}` : locale;
    } catch {
      return locale;
    }
  };

  const setup = (name: string): Setup => ({
    basePath: config.basePath,
    sanitize: (locale) => sanitize(locale)[0] ?? locale,
    normalize: (locale) => (sanitize === sanitizeLocales ? quietlySanitized(locale) : visitorSanitized(locale) ?? locale),
    served: locales,
    warn: (message) => logger.warn(`\`${name}\` ${message}.`),
  });

  // What a factory of this package made for `options[name]`, bound on first
  // use, after the config's logger is set, so what is wrong with it reports
  // through it.
  const binding = <T extends object>(name: 'pathnames' | 'domains', key: symbol, members: ReadonlyArray<keyof T>, none: T, fallback: string): () => T => {
    let bound: T | undefined;

    return () => {
      if (bound) return bound;

      const value = (options as Record<string, unknown>)[name];

      if (value === undefined || value === null) return (bound = none);

      locales();

      const given = setup(name);

      try {
        const bind = typeof value === 'object' ? (value as Record<symbol, unknown>)[key] : undefined;
        const result = typeof bind === 'function' ? (bind as (setup: Setup) => Partial<T> | undefined)(given) : undefined;

        if (result && members.every((member) => typeof result[member] === 'function')) return (bound = result as T);
      } catch { /* reported below */ }

      given.warn(fallback);

      return (bound = none);
    };
  };

  const translation = binding<Translation>('pathnames', TRANSLATION, ['canonical', 'served', 'localizePath'], UNTRANSLATED, 'takes what `translatePathnames(table)` of a compatible version of the package returns. No pathname is translated');
  const hosting = binding<Hosting>('domains', HOSTING, ['locales', 'origin'], UNHOSTED, 'takes what `localeDomains(map)` of a compatible version of the package returns. No locale is served at a domain');

  // What a visitor's request selects: the locale it names among those served,
  // or the one `defaultLocale` selects for it, whichever the request prefers.
  // A key selects the first locale it lists that the request does not refuse,
  // nor `admits` keeps out; so does `*`.
  const requested = (asked: LocaleRequest, available: readonly string[], admits: (locale: string) => boolean): string | undefined => {
    const named = keys.filter((key) => !available.includes(key));

    if (!named.length) return matchRequest(asked, available, admits);

    const first = matchRequest(asked, [...available, ...named]);

    // Leaving candidates out never makes a request select one.
    if (first === undefined) return undefined;

    const known = new Map<string, boolean>();
    const stands = (locale: string): boolean => {
      const standing = known.get(locale) ?? (!(asked.refusals.length && refusesLocale(asked, locale)) && admits(locale));

      known.set(locale, standing);

      return standing;
    };
    // Leaving out a key or what `*` reaches changes nothing the request
    // selected by another range, so its first answer stands when it holds.
    if (available.includes(first)) {
      if (!asked.preferred.some(({ range }) => range === '*') || admits(first)) return first;
    } else {
      const listed = selection[first].find(stands);

      if (listed !== undefined) return listed;
    }

    const match = matchRequest(asked, [...available, ...named.filter((key) => selection[key].some(stands))], admits);

    return match === undefined || available.includes(match) ? match : selection[match].find(stands);
  };

  const negotiate = (event: Kit.Event<Params>, ranges: string | readonly string[] | null | undefined): Negotiated => {
    // First: it sets the config's logger, which `preferred`, the pathnames
    // and the domains report through.
    const served = locales();
    // A host `domains` lists serves its own locales alone, and falls back to
    // its first, which no visitor chose: it never counts as `preferred`.
    const hosted = hosting().locales(event.url.hostname);
    const available = hosted ?? served;
    // A translated pathname of one locale is the visitor's choice of it. One
    // the host serves in another of its locales is that locale's page there,
    // but no visitor's choice: a prerendered file answers on every host.
    const read = translation().canonical(event.url.pathname, hosted).locale;
    const pageLocale = read === undefined ? undefined : matchLocale(read, available);

    if (pageLocale !== undefined) return { locale: pageLocale, preferred: !hosted || read === translation().canonical(event.url.pathname).locale };

    // A locale the visitor refused (`q=0`) in one source keeps the other
    // source's `*` and keys from it, but not a range the other names.
    // The header is read once a step needs it: what `preferredLocale` names
    // need not wait on it.
    const visitor = readRequest(visitorSanitized(preferred(event)));
    let parsedHeader: LocaleRequest | undefined;
    const header = (): LocaleRequest => (parsedHeader ??= readRequest(ranges));
    const refusing = (request: () => LocaleRequest): ((locale: string) => boolean) => {
      const known = new Map<string, boolean>();

      return (locale) => {
        const admitted = known.get(locale) ?? !(request().refusals.length && refusesLocale(request(), locale));

        known.set(locale, admitted);

        return admitted;
      };
    };
    // A host `domains` lists reads no key.
    const select = (request: LocaleRequest, other: () => LocaleRequest): string | undefined => {
      if (!request.preferred.length) return undefined;

      const admits = refusing(other);

      return hosted ? matchRequest(request, available, admits) : requested(request, available, admits);
    };
    const chosen = select(visitor, header);

    if (chosen !== undefined) return { locale: chosen, preferred: true };

    const sent = select(header(), () => visitor);

    if (sent !== undefined) return { locale: sent, preferred: false };

    // A default passes over a locale the visitor refused while another one
    // stands: no range of positive weight selected a locale, so none
    // overrides a refusal.
    const refusals = [...visitor.refusals, ...header().refusals];
    const standing = refusals.length ? available.filter((locale) => !refusedBy(refusals, locale)) : available;
    const pool = standing.length ? standing : available;

    return {
      // Last, the host's first locale, or the first locale served: a config
      // that serves one never renders a page without a locale.
      locale: (hosted
        ? undefined
        : defaults.reduce<string | undefined>((found, candidate) => found ?? matchLocale(candidate, pool), undefined)
          ?? selection[DEFAULT_OF_ALL]?.find((locale) => pool.includes(locale)))
        ?? pool[0],
      preferred: false,
    };
  };

  // The locales of the URL's host, which a translated pathname is read
  // among; no hostname is read without `domains`.
  const hostOf = (url: Partial<Pick<URL, 'hostname'>>): string[] | undefined => {
    const hosted = hosting();

    return hosted !== UNHOSTED && typeof url.hostname === 'string' ? hosted.locales(url.hostname) : undefined;
  };

  // The pathname `reroute` serves.
  const served = (url: Parameters<Shared['canonical']>[0]): string => {
    const translated = translation();

    return translated === UNTRANSLATED ? url.pathname : translated.served(url.pathname, hostOf(url));
  };

  // The route the core loads: the one SvelteKit renders, in one spelling.
  const canonical: Shared['canonical'] = (url) => routedPathname(served(url));

  const server = serverHalf({ create, negotiate, locales, basePath: config.basePath, canonical, handOver: () => resolved().handOver });

  // Browser only: the tab's instance, the server's answer at the last commit,
  // the switch under way, what the last commit waits on, how many commits
  // there were, which only `use()` writes, and the tables the pass that built
  // the instance left when it activated it without a hand-off for a config
  // with a `cache: false` loader, until the first commit reads them. None of
  // it lives in `data`, which the app may hold in deep state. A server keeps
  // nothing between requests.
  const tab: { i18n?: I18n; surface?: unknown; pagePreload?: ReturnType<typeof pagePreload>; answer?: string; switching?: Switching; lapse?: Lapse; commits: number; activated?: object } = { commits: 0 };

  // The wiring's own switch, while the locale has not moved from where it
  // started: that switch is no client change, while a locale that moved is.
  const underway = (i18n: I18n): Switching | undefined => (tab.switching?.from === untrack(() => i18n.locale) ? tab.switching : undefined);

  // The locale the tab shows once the wiring's own switch lands.
  const heading = (i18n: I18n): string | undefined => underway(i18n)?.to ?? untrack(() => i18n.locale);

  // The records an activation of `locale` on `route` leaves once every loader
  // it selects delivered, in `loaders` order as `snapshot()` lists them, or
  // `undefined` when none of them has `cache: false`, so the commit runs
  // nothing again, or one of them has no id, whose record no snapshot shows.
  const records = (locale: string, route: string): Snapshot.LoadRecord[] | undefined => {
    const { loaders } = resolved();
    const fallbacks = fallbackLocalesOf(fallback, locale);
    const selected = routeLoaders(localeLoaders(loaders, locale, fallbacks), route)
      .map(({ loader, params }) => ({ id: loader.id, signature: paramsSignature(params), cache: loader.cache }));

    if (!selected.some(({ cache }) => cache === false)) return undefined;

    const listed = selected.flatMap(({ id, signature }) => (id === null ? [] : [signature ? { id, signature } : { id }]));

    return listed.length === selected.length ? listed : undefined;
  };

  // Whether an instance still stands where the activation of `locale` on
  // `route` left it, with `tables`: nothing loading or landed since, its
  // records whole and every loader delivered, which a failed loader, another
  // load, a reconfiguration and an invalidation of what it loaded each undo.
  const stands = (i18n: I18n, locale: string, route: string, tables: object): boolean => untrack(() => {
    if (i18n.loading || i18n.locale !== locale || i18n.rawTranslations !== tables) return false;

    const path = withoutBasePath(route, config.basePath);
    const expected = records(locale, path);

    if (!expected) return false;

    const envelope = i18n.snapshot({ records: true });

    return envelope.route === path && JSON.stringify(envelope.records) === JSON.stringify(expected);
  });

  const fallBack = (commit: number, switching: Switching): void => {
    const lapse: Lapse = { commit, switching };

    tab.lapse = lapse;
    void Promise.all([switching.landed, ...switching.stays]).then((outcomes) => { lapse.outcomes = outcomes; });
  };

  // The answer of the last commit. Once its switch and every stay committed
  // while that switch was under way settled, a failure that left the tab
  // short of the locale switched to leaves the answer to the next commit:
  // short, as long as the tab has not shown that locale since the switch
  // started, whoever's call landed it. A switch to the locale it started from
  // fell short unless a call landed.
  const answered = (i18n: I18n): string | undefined => {
    const { lapse } = tab;

    if (!lapse?.outcomes || lapse.commit !== tab.commits || lapse.outcomes.every(Boolean)) return tab.answer;

    const { outcomes, switching } = lapse;
    const { from, to, previous } = switching;

    if (untrack(() => i18n.locale) === to) switching.reached = true;

    return (from === to ? !outcomes.some(Boolean) : !switching.reached) ? previous : tab.answer;
  };

  const universalLoad = async (event: Kit.UniversalLoadEvent<Params>): Promise<Record<string, any>> => {
    const route = canonical(event.url);
    const payload = event.data?.i18n as Kit.Payload | undefined;
    // A page render's own instance: the server branch loaded it for this very
    // payload, which SvelteKit hands over as it was returned.
    const rendered = BROWSER ? undefined : server.take(payload);
    const fresh = !BROWSER || !tab.i18n;
    const i18n = rendered ?? (fresh ? create() : tab.i18n!);
    const surface = fresh ? pipe(i18n) : tab.surface;
    const via = underway(i18n);
    const seen = via?.to ?? untrack(() => i18n.locale);

    // A live server sends the tables on a page render only, so a later pass
    // that carries them read a prerendered file, whose locale was negotiated
    // at build time, without the visitor: it counts only when the build's
    // `preferredLocale` gave it. Node and Deno define `navigator.languages`
    // too, from the server's own environment.
    const prerendered = !fresh && payload?.translations;
    const follows = Boolean(prerendered && !payload.preferred);
    const answer = follows
      ? answered(i18n)
      : payload ? payload.locale : negotiate(event, BROWSER ? navigator.languages : undefined).locale;

    // Bound once the extensions ran, whose own `loadConfig()` is no change of
    // what the pages were built with.
    if (BROWSER && fresh) Object.assign(tab, { i18n, surface, pagePreload: pagePreload(i18n) });

    let preloaded: Loader.Preloaded | undefined;

    if (fresh) {
      if (!rendered && payload?.translations) i18n.hydrate({ ...payload, translations: payload.translations });

      // No preload runs before the first navigation completes, so the pass
      // that builds the instance may activate it.
      await (answer ? i18n.loadTranslations(answer, route) : i18n.setRoute(route));
    } else {
      // The request of a navigation that may never commit, a hover's
      // included: it activates nothing, and its token lets the commit show
      // what it fetched. The commit switches to a changed answer, or else
      // stays. A prerendered page's file holds what its loaders delivered to
      // the build, so what never expires is read from it, not fetched again.
      const target = (answer !== answered(i18n) ? answer : undefined) ?? heading(i18n);

      if (target) preloaded = await (payload?.translations ? tab.pagePreload!(target, route, { ...payload, translations: payload.translations }) : i18n.preload(target, route));
    }

    // Unless a hand-off holds it back, the commit would run a loader with
    // `cache: false` again for the very request this pass activated.
    if (BROWSER && fresh && !payload?.translations && !resolved().handOver) tab.activated = untrack(() => i18n.rawTranslations);

    const pass: Pass = { i18n, surface, locale: answer, follows, route, seen, via, preloaded };

    return { ...event.data, i18n: surface, [KEY]: pass };
  };

  const load = ((event: Kit.ServerLoadEvent<Params> | Kit.UniversalLoadEvent<Params>) => (
    isServerEvent(event) ? server.load(event) : universalLoad(event)
  )) as Kit.T['load'];

  const use = (data: () => object | null | undefined): unknown => {
    const first = passOf(data());

    if (!first) throw new Error('[i18n]: `use()` found no data from `load`. Export `load` from the root `+layout.js`.');

    const { i18n, surface } = first;

    setContext(KEY, surface);

    // `data` moves only when a navigation commits; a preload leaves it. The
    // answer is compared with the last commit's, so a client `setLocale()`
    // stands until the server answers differently, and an answer given before
    // the active locale changed is stale.
    $effect.pre(() => {
      const pass = passOf(data());

      if (!pass) return;

      const first = !tab.commits;
      const { activated } = tab;

      // Read by the first commit alone: the tables would outlive their
      // replacement for the life of the tab.
      tab.activated = undefined;

      tab.answer = answered(pass.i18n);

      const commit = ++tab.commits;
      const now = heading(pass.i18n);
      // A switch that failed before this commit may have headed nowhere: its
      // undo puts back the locale it started from or the one the tab was
      // heading for, unless a later call landed the one it headed for.
      const current = now === pass.seen || (pass.via?.failed === true && (now === pass.via.from || now === pass.via.back));

      // A pass that takes the tab's answer never switches.
      const locale = pass.follows ? tab.answer : pass.locale;

      if (first || (locale !== tab.answer && current)) {
        const previous = tab.answer;

        tab.answer = locale;

        if (locale !== undefined) {
          // The pass that built the instance activated it for this request:
          // while it stands there, that activation is the commit's.
          const taken = first && activated !== undefined && stands(pass.i18n, locale, pass.route, activated);
          const switching: Switching = {
            from: untrack(() => pass.i18n.locale),
            back: now,
            to: locale,
            previous,
            failed: false,
            stays: [],
            reached: false,
            landed: (taken ? Promise.resolve() : pass.i18n.loadTranslations(locale, pass.route, { preloaded: pass.preloaded })).then(() => true, () => {
              switching.failed = true;

              return false;
            }),
          };

          tab.switching = switching;
          void switching.landed.then(() => {
            if (tab.switching === switching) tab.switching = undefined;
          });
          fallBack(commit, switching);

          return;
        }
      }

      // A stay committed while what the previous commit waits on is under way
      // carries it on, unless the locale moved from where the switch started.
      const { lapse } = tab;
      const switching = lapse && !lapse.outcomes && lapse.commit === commit - 1 && lapse.switching.from === untrack(() => pass.i18n.locale)
        ? lapse.switching
        : undefined;
      const stayed = pass.i18n.setRoute(pass.route, { preloaded: pass.preloaded }).then(() => true, () => false);

      if (!switching) return;

      switching.stays = [...switching.stays, stayed];
      fallBack(commit, switching);
    });

    $effect(() => {
      const { locale } = i18n;

      if (!locale) return;

      const switching = tab.lapse?.switching;

      if (switching?.to === locale) switching.reached = true;

      document.documentElement.lang = locale;
      document.documentElement.dir = textDirection(locale);
    });

    return surface;
  };

  const get = (): unknown => {
    const surface = getContext<unknown>(KEY);

    if (!surface) throw new Error('[i18n]: `get()` found no instance. Call `use(() => data)` in the root `+layout.svelte`.');

    return surface;
  };

  const reroute: Kit.T['reroute'] = ({ url }) => {
    const pathname = served(url);

    return pathname === url.pathname ? undefined : pathname;
  };

  const delocalize: Kit.T['delocalize'] = (url) => {
    const hosted = hostOf(url);
    const { pathname, locale } = translation().canonical(url.pathname, hosted);
    // Collapsed once the table read it: a pathname whose first segment is empty belongs to no locale.
    const path = `${oneLeadingSlash(withoutBasePath(pathname, config.basePath))}${visible(url, 'search')}${visible(url, 'hash')}`;
    const domain = hosted?.[0];

    if (domain === undefined) return locale === undefined ? { path } : { path, locale };

    return locale === undefined ? { path, domain } : { path, locale, domain };
  };

  const localizePath: Kit.T['localizePath'] = (path, locale) => translation().localizePath(path, locale);

  const base = typeof config.basePath === 'string' ? config.basePath.replace(/\/+$/, '') : '';

  const localizeHref: Kit.T['localizeHref'] = (path, locale, from) => {
    const localized = localizePath(path, locale);

    if (typeof localized !== 'string' || localized[0] !== '/' || localized[1] === '/') return localized;

    const origin = typeof locale === 'string' ? hosting().origin(locale, from === undefined || from === null ? undefined : from.hostname) : undefined;

    return `${origin ?? ''}${base}${localized}`;
  };

  return { handle: server.handle, load, use, get, reroute, delocalize, localizePath, localizeHref } as unknown as Kit.T<InstanceType<typeof I18n<C>>, Config.LocaleInput<Config.LocalesFromConfig<C>>>;
};
