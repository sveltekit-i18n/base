import type { Config, DotNotation, Translations, Loader, Parser } from './types.js';
import { logError, logger } from './logger.js';

// Safe own-property read. Translation keys like `toString`, `constructor` or
// `__proto__` would otherwise resolve to inherited `Object.prototype` members
// instead of being treated as missing translations.
export const hasOwn = (obj: any, key: PropertyKey): boolean => obj != null && Object.prototype.hasOwnProperty.call(obj, key);

// Own-property read: returns the value only when `key` is the object's own
// property, otherwise undefined. Centralizes the prototype-safe table lookup.
export const read = <T = any>(obj: any, key: PropertyKey): T | undefined => (hasOwn(obj, key) ? obj[key] : undefined);

/** What the parser makes of `text`, the message `key` holds in `locale`. */
export const interpolate = <P extends Parser.Params = Parser.Params, O = Parser.Output>(
  config: Pick<Config.T<P, O>, 'parser'> | undefined,
  locale: Translations.Locales[number],
  key: string,
  params: Parser.Params,
  text: any,
): Translations.Translated<O> => {
  const parser = config?.parser;

  if (!parser || typeof parser.parse !== 'function') {
    // Reached on every call while no parser is set (e.g. before config loads),
    // so keep it at debug to avoid flooding logs on the render path.
    logger.debug(`No parser configured. Returning raw value for '${key}' key.`);

    return text;
  }

  // A key schema narrows the rest params to one key's payload — still a `P`,
  // but no longer provably so once the tuple has been rebuilt.
  return parser.parse(text, params as P, locale, key);
};

export const translate = <P extends Parser.Params = Parser.Params, O = Parser.Output>(
  config: Pick<Config.T<P, O>, 'parser' | 'fallbackLocale' | 'fallbackValue'> | undefined,
  locale: Translations.Locales[number] | undefined,
  key: string,
  params: Parser.Params,
  table: DotNotation.Input,
  fallbackTable: DotNotation.Input,
): Translations.Translated<O> => {
  if (!key) {
    logger.warn(`No translation key provided ('${locale}' locale). Skipping translation...`);
    return '';
  }

  if (!locale) {
    logger.warn(`No locale provided for '${key}' key. Skipping translation...`);
    return '';
  }

  const fallbackLocale = config?.fallbackLocale;
  let text = read(table, key);

  if (text === undefined) {
    if (typeof fallbackLocale === 'object') {
      // A map: the caller read the locales it lists, and logged the miss.
      text = read(fallbackTable, key);
    } else if (fallbackLocale && fallbackLocale !== locale) {
      logger.debug(`No translation provided for '${key}' key in locale '${locale}'. Trying its fallback.`);
      text = read(fallbackTable, key);

      if (text === undefined) logger.debug(`No translation provided for '${key}' key in the fallback of '${locale}'.`);
    } else {
      logger.debug(`No translation provided for '${key}' key in locale '${locale}'.`);
    }
  }

  if (text === undefined) {
    if (hasOwn(config, 'fallbackValue')) {
      return config?.fallbackValue;
    }
    logger.warn(`No translation nor fallback found for '${key}' .`);

    // There is nothing to interpolate, so no parser is asked to. Echoing the
    // key is what makes a missing translation visible instead of blank.
    return key;
  }

  return interpolate<P, O>(config, locale, key, params, text);
};

// `Intl.Collator.supportedLocalesOf` is comparatively expensive and locales
// repeat constantly — per loader on every load trigger, per lookup. A locale
// Intl rejects is remembered too: its data is fixed for the life of the realm,
// as the remembered hits already assume. It is still reported on every call,
// so the warning reaches whichever logger and level is installed at the time.
const LOCALE_CACHE_LIMIT = 1000;
type SanitizedLocale = { locale: Config.Locale; nonStandard?: true };
const sanitizedLocaleCache = new Map<string, SanitizedLocale>();

// Insertion order is the eviction order, so reinserting on a hit makes it
// least-recently-used: a flood of visitor-supplied locales evicts itself
// rather than the app's own.
const recallSanitizedLocale = (locale: string) => {
  const cached = sanitizedLocaleCache.get(locale);

  if (cached === undefined) return undefined;

  sanitizedLocaleCache.delete(locale);
  sanitizedLocaleCache.set(locale, cached);

  return cached;
};

const rememberSanitizedLocale = (locale: string, sanitized: SanitizedLocale) => {
  if (sanitizedLocaleCache.size >= LOCALE_CACHE_LIMIT) {
    sanitizedLocaleCache.delete(sanitizedLocaleCache.keys().next().value as string);
  }

  sanitizedLocaleCache.set(locale, sanitized);
};

type Sanitizer = (...locales: any[]) => Config.Locale[];

/** The key of a `defaultLocale` or `fallbackLocale` map that stands for every locale it does not name. */
export const DEFAULT_OF_ALL = '*';

const mapLocales = (transform: (locale: any) => Config.Locale): Sanitizer => (...locales) => {
  if (!locales.length) return [];

  return locales.filter((locale) => !!locale).map(transform);
};

const sanitizeLocale = (locale: any): SanitizedLocale => {
  try {
    const [sanitized] = Intl.Collator.supportedLocalesOf(locale);

    if (sanitized) return { locale: sanitized };
  } catch { /* reported as non-standard */ }

  return { locale: `${locale}`.toLowerCase(), nonStandard: true };
};

export const sanitizeLocales = mapLocales((locale) => {
  // Only a string is a faithful key for itself.
  const cacheable = typeof locale === 'string';

  let sanitized = cacheable ? recallSanitizedLocale(locale) : undefined;

  if (!sanitized) {
    sanitized = sanitizeLocale(locale);

    if (cacheable) rememberSanitizedLocale(locale, sanitized);
  }

  if (sanitized.nonStandard) logger.warn(`'${locale}' locale is non-standard.`);

  return sanitized.locale;
});

// What the default sanitizer makes of a locale, without its warning: for a
// locale handed in on every call, which may be a visitor's, so it is never
// remembered.
export const quietlySanitized = (locale: string): Config.Locale => (recallSanitizedLocale(locale) ?? sanitizeLocale(locale)).locale;

// The normalization `config.sanitizeLocales` asks for. A custom transform is
// consumer code and every table is keyed by what it returns, so a throwing or
// empty-handed one degrades to the locale as authored.
export const sanitizerFactory = (sanitize: Config.SanitizeLocales = true): Sanitizer => {
  if (typeof sanitize === 'function') {
    return mapLocales((locale) => {
      const input: Config.Locale = `${locale}`;

      try {
        const transformed = sanitize(input);

        if (transformed) return `${transformed}`;

        logger.warn(`'sanitizeLocales' returned no locale for '${input}'.`);
      } catch (error) {
        logError(`'sanitizeLocales' failed for '${input}' locale.`, error);
      }

      return input;
    });
  }

  if (!sanitize) return mapLocales((locale) => `${locale}`);

  return sanitizeLocales;
};

// `config.defaultLocale` or `config.fallbackLocale` spelled as every other
// locale is: a map keeps its `'*'` key, and loses a key no locale is left
// under unless `empty` keeps it, for a map where such a key says something.
export const sanitizeSelection = (input: Config.DefaultLocale, sanitize: Sanitizer, empty = false): Config.DefaultLocale => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return sanitize(input)[0];

  const entries = Object.entries(input).flatMap(([key, locales]): Array<[string, Config.Locale[]]> => {
    const [sanitizedKey] = key === DEFAULT_OF_ALL ? [key] : sanitize(key);

    return sanitizedKey ? [[sanitizedKey, sanitize(...[locales].flat())]] : [];
  });
  const stated = entries.some(([, locales]) => locales.length);

  return stated ? Object.fromEntries(empty ? entries : entries.filter(([, locales]) => locales.length)) : undefined;
};

type Selection = Exclude<Config.DefaultLocale, string | undefined>;

const selectionOf = (stated: Config.DefaultLocale): Selection => (typeof stated === 'string' ? { [DEFAULT_OF_ALL]: stated } : stated ?? {});

const listed = (selection: Selection, key: string | undefined): readonly Config.Locale[] => (
  key === undefined ? [] : [read<Config.Locale | readonly Config.Locale[]>(selection, key) ?? []].flat()
);

// The key that matches `locale` as a range among those that stand: the key
// of the locale or of one it is finer than and, where `finer` says so, else
// a key finer than it, as `matchLocale` reads one range, its cap included,
// without the header parser it would bring into every bundle of the core.
const rangedKey = (selection: Selection, locale: Config.Locale, finer = false, stands: (key: string) => boolean = () => true): string | undefined => {
  if (locale.length > MAX_RANGE_LENGTH) return undefined;

  const named = Object.keys(selection).filter((key) => key !== DEFAULT_OF_ALL && stands(key)).map((key) => ({ key, folded: key.toLowerCase() }));
  const range = locale.toLowerCase();

  return prefixes(range).reduce<string | undefined>((match, prefix) => match ?? named.find(({ folded }) => folded === prefix)?.key, undefined)
    ?? (finer ? named.find(({ folded }) => folded.startsWith(`${range}-`))?.key : undefined);
};

/**
 * The locale `defaultLocale` gives a request nothing serves: the first locale
 * served among those it lists for the requested locale, as each of `requested`
 * spells it, then for the key that matches it as a range (`sk-SK` reaches
 * `sk`) among the keys that list a locale served, then among those it lists
 * for every locale.
 */
export const defaultLocaleOf = (
  defaultLocale: Config.DefaultLocale,
  requested: readonly Config.Locale[],
  served: readonly Config.Locale[],
): Config.Locale | undefined => {
  const selection = selectionOf(defaultLocale);

  // A key none of whose locales is served stands for nothing, so another
  // one is read in its place.
  const stands = (key: string) => listed(selection, key).some((locale) => served.includes(locale));

  return [...requested, ...requested.map((locale) => rangedKey(selection, locale, true, stands)), DEFAULT_OF_ALL]
    .flatMap((key) => listed(selection, key))
    .find((locale) => served.includes(locale));
};

/** What a `defaultLocale` or a `fallbackLocale` lists for every locale. */
export const listedForAll = (stated: Config.DefaultLocale): readonly Config.Locale[] => listed(selectionOf(stated), DEFAULT_OF_ALL);

/**
 * The locales a key missing from `locale` is read in, in order: what
 * `fallbackLocale` lists for it, for the key that matches it as a range, or
 * else for every locale, without `locale` itself.
 */
export const fallbackLocalesOf = (fallbackLocale: Config.FallbackLocale, locale: Config.Locale): Config.Locale[] => {
  if (!fallbackLocale) return [];

  if (typeof fallbackLocale === 'string') return fallbackLocale === locale ? [] : [fallbackLocale];

  const key = hasOwn(fallbackLocale, locale) ? locale : rangedKey(fallbackLocale, locale) ?? DEFAULT_OF_ALL;

  return unique(listed(fallbackLocale, key)).filter((member) => member !== locale);
};

// Every other locale-keyed surface (`locale`, `fallbackLocale`, loader data,
// the loaded-key bookkeeping) is sanitized, so a table handed in under a raw
// locale would be unreachable. Merged rather than replaced: two spellings of
// one locale are one entry.
export const sanitizeTranslationLocales = (input: Translations.SerializedTranslations, sanitize: Sanitizer): Translations.SerializedTranslations => (
  Object.keys(input).reduce<Translations.SerializedTranslations>((acc, locale) => {
    const [sanitized = locale] = sanitize(locale);

    return { ...acc, [sanitized]: { ...read(acc, sanitized), ...read(input, locale) } };
  }, {})
);

// An `Accept-Language` field is visitor-controlled and unbounded, while a
// browser sends a handful of ranges — the tail of a flood carries no
// preference worth reading.
const MAX_RANGES = 100;

// RFC 4647 §4.4 lets a protocol cap a range but never below 35 characters:
// language(8) + script(5) + region(4) + two variants(18). The cap is also what
// bounds the truncation chain below.
const MAX_RANGE_LENGTH = 64;

const WILDCARD = '*';
const ALPHA = 'abcdefghijklmnopqrstuvwxyz';
const ALPHANUM = `${ALPHA}0123456789`;
const QVALUE = '0123456789.';

type LanguageRange = { range: string; q: number; order: number; specificity: number };

const isSubtag = (subtag: string, allowed: string): boolean => (
  !!subtag.length && subtag.length <= 8 && [...subtag].every((char) => allowed.includes(char))
);

// RFC 4647 §2.1: `(1*8ALPHA *("-" 1*8alphanum))`. Anything else is not a range,
// which is what keeps `constructor` and a half-parsed header from becoming one.
const isLanguageRange = (range: string): boolean => {
  const [primary = '', ...rest] = range.split('-');

  return isSubtag(primary, ALPHA) && rest.every((subtag) => isSubtag(subtag, ALPHANUM));
};

const specificityOf = (range: string): number => (range === WILDCARD ? 0 : range.split('-').length);

// RFC 9110 §12.4.2: `q` is case-insensitive and its absence means 1. A weight
// that is not a number drops its own range — reading it as 1 would promote
// junk to the strongest preference, and 0 would turn it into a refusal.
const readWeight = (parameters: string[]): number | undefined => {
  const value = parameters.reduce<string | undefined>((acc, parameter) => {
    if (acc !== undefined) return acc;

    const compact = parameter.split(' ').join('').split('\t').join('').toLowerCase();

    return compact.startsWith('q=') ? compact.slice(2) : acc;
  }, undefined);

  if (value === undefined) return 1;

  // A qvalue is decimal digits and a dot; `Number` alone would also read
  // `0x10` and `1e3`, and an empty one as zero.
  if (!value.length || [...value].some((char) => !QVALUE.includes(char))) return undefined;

  const parsed = Number(value);

  if (!Number.isFinite(parsed)) return undefined;

  return Math.min(1, Math.max(0, parsed));
};

const parseRanges = (field: string): LanguageRange[] => (
  // Bounded at the split rather than after it: materializing every member of a
  // hostile field would spend exactly what the cap is there to refuse.
  field.split(',', MAX_RANGES).reduce<LanguageRange[]>((acc, element, order) => {
    const [head = '', ...parameters] = element.split(';');
    const range = head.trim().toLowerCase();

    if (!range || range.length > MAX_RANGE_LENGTH) return acc;

    if (range !== WILDCARD && !isLanguageRange(range)) return acc;

    const q = readWeight(parameters);

    if (q === undefined) return acc;

    const seen = acc.find((known) => known.range === range);

    // A range repeated within one field is one preference, at the strongest
    // weight it was given.
    if (seen) return acc.map((known) => (known === seen ? { ...known, q: Math.max(known.q, q) } : known));

    return [...acc, { range, q, order, specificity: specificityOf(range) }];
  }, [])
);

// RFC 5646 §4.4.2: a single-character subtag introduces an extension or a
// private-use sequence, so it never outlives the subtag it introduced.
const withoutTrailingSingleton = (subtags: string[]): string[] => (
  subtags.at(-1)?.length === 1 ? withoutTrailingSingleton(subtags.slice(0, -1)) : subtags
);

// The range, then its progressively shorter prefixes – `zh-hant-tw`, `zh-hant`,
// `zh`. Only the REQUESTED range is ever truncated; an available locale is
// compared as it was spelled.
const prefixes = (range: string): string[] => {
  const walk = (subtags: string[]): string[] => (
    subtags.length ? [subtags.join('-'), ...walk(withoutTrailingSingleton(subtags.slice(0, -1)))] : []
  );

  return walk(range.split('-'));
};

const covers = (range: string, folded: string): boolean => range === WILDCARD || folded === range || folded.startsWith(`${range}-`);

// Weight first; at equal weight a concrete range is consulted before the
// wildcard, and the order the field spelled them in breaks what is left.
const byPreference = (a: LanguageRange, b: LanguageRange): number => (
  b.q - a.q
  || Number(a.range === WILDCARD) - Number(b.range === WILDCARD)
  || a.order - b.order
);

// Anything that is not a field value carries no preference – an absent
// header, a parsed body, a mistyped local. Reading one is a miss, not a throw.
const requestedRanges = (requested: unknown): LanguageRange[] => parseRanges(
  typeof requested === 'string'
    ? requested
    : Array.isArray(requested)
      ? requested.slice(0, MAX_RANGES).filter((value) => typeof value === 'string').join(',')
      : '',
);

// A visitor's request, read once: its ranges of a positive weight, in the
// order of its preference, and the ranges it refuses (`q=0`).
export type LocaleRequest = { preferred: LanguageRange[]; refusals: LanguageRange[] };

export const readRequest = (requested: string | readonly string[] | null | undefined): LocaleRequest => {
  const parsed = requestedRanges(requested);

  return { preferred: parsed.filter(({ q }) => q > 0).sort(byPreference), refusals: parsed.filter(({ q }) => !q) };
};

// What a request selects among `available`, as `matchLocale` documents it;
// its `*` selects only a locale `admits` lets through.
export const matchRequest = <const L extends string>({ preferred, refusals }: LocaleRequest, available: readonly L[], admits?: (locale: L) => boolean): L | undefined => {
  // Narrowing `available` in place would widen it to `any[]` and take the
  // locale union down with it, so the guard hands the value back as it is
  // declared.
  const locales: readonly L[] = Array.isArray(available) ? available : [];

  const candidates = locales.reduce<Array<{ locale: L; folded: string }>>((acc, locale) => (
    locale && typeof locale === 'string' ? [...acc, { locale, folded: locale.toLowerCase() }] : acc
  ), []);

  if (!candidates.length) return undefined;

  // RFC 2616's longest-matching-range rule, reduced to the only comparison it
  // ever needs: a refusal loses to a strictly more specific positive match. A
  // refused candidate is skipped rather than blacklisted, so a later, more
  // specific range can still select it.
  const accepted = (folded: string, specificity: number): boolean => refusals.every(({ range, specificity: refused }) => (
    !covers(range, folded) || refused < specificity
  ));

  const select = (range: string): L | undefined => {
    if (range === WILDCARD) return candidates.find(({ locale, folded }) => accepted(folded, 0) && (!admits || admits(locale)))?.locale;

    const found = prefixes(range).reduce<L | undefined>((match, prefix) => match ?? candidates.find(
      ({ folded }) => folded === prefix && accepted(folded, specificityOf(prefix)),
    )?.locale, undefined);

    if (found) return found;

    // Truncation answers nothing when the available set is FINER than the
    // range, which is the other half of the gap. The range AS WRITTEN is then
    // read as a prefix – never a truncated one, so `en` reaches `en-GB` while
    // `en-GB` never reaches the sibling `en-US`.
    return candidates.find(({ folded }) => folded.startsWith(`${range}-`) && accepted(folded, specificityOf(range)))?.locale;
  };

  return preferred.reduce<L | undefined>((match, { range }) => match ?? select(range), undefined);
};

// Whether `locale` lies within a range of `refusals`, whatever a finer range
// of positive weight says of it.
export const refusedBy = (refusals: readonly LanguageRange[], locale: string): boolean => {
  const folded = locale.toLowerCase();

  return refusals.some(({ range }) => covers(range, folded));
};

// Whether a request refuses `locale` and asks for it by no range that beats
// the refusal. Only a range of the locale's language, or `*`, can ask for it.
export const refusesLocale = ({ preferred, refusals }: LocaleRequest, locale: string): boolean => {
  const folded = locale.toLowerCase();

  if (!refusals.some(({ range }) => covers(range, folded))) return false;

  const [language] = folded.split('-', 1);

  return matchRequest({ refusals, preferred: preferred.filter(({ range }) => range === WILDCARD || covers(language, range)) }, [locale]) === undefined;
};

/**
 * Matches what a visitor asked for against the locales an app actually has.
 *
 * `requested` is an `Accept-Language` field value, a single locale, or a
 * preference list such as `navigator.languages`; `available` is the configured
 * set, and the winner is returned as IT spells it. A miss is `undefined` rather
 * than a guess – what a miss means is the caller's to decide.
 */
export const matchLocale = <const L extends string>(
  requested: string | readonly string[] | null | undefined,
  available: readonly L[],
): L | undefined => (Array.isArray(available) && available.length ? matchRequest(readRequest(requested), available) : undefined);

// The scripts Unicode writes right to left, the historic ones and the ISO 15924
// variants of the living ones (`Aran`, `Syre`) included.
const RTL_SCRIPTS = new Set([
  'Adlm', 'Arab', 'Aran', 'Armi', 'Avst', 'Chrs', 'Cprt', 'Elym', 'Gara', 'Hatr', 'Hebr', 'Hung', 'Khar', 'Lydi',
  'Mand', 'Mani', 'Mend', 'Merc', 'Mero', 'Narb', 'Nbat', 'Nkoo', 'Orkh', 'Ougr', 'Palm', 'Phli', 'Phlp',
  'Phnx', 'Prti', 'Rohg', 'Samr', 'Sarb', 'Sidt', 'Sogd', 'Sogo', 'Syrc', 'Syre', 'Syrj', 'Syrn', 'Thaa', 'Yezi',
]);

/**
 * The direction `locale` is written in, for `dir` and `<html dir>`.
 *
 * Decided by the script alone: the one the tag spells (`az-Arab`, `pa-Guru`),
 * or else the one `Intl.Locale#maximize()` adds (`dv` is `Thaa`, `pa-PK` is
 * `Arab`). That likely script is the engine's CLDR data and can differ between
 * engines (`prs` has none in JavaScriptCore), so a locale whose direction
 * matters spells its script. The engines' own text info is not read –
 * JavaScriptCore reports `dv` and `az-Arab` as left to right. A tag
 * `Intl.Locale` rejects, and a missing locale, is `'ltr'`.
 */
export const textDirection = (locale: string | undefined): 'ltr' | 'rtl' => {
  if (typeof locale !== 'string') return 'ltr';

  try {
    const tag = new Intl.Locale(locale);
    const script = tag.script ?? tag.maximize().script;

    return script && RTL_SCRIPTS.has(script) ? 'rtl' : 'ltr';
  } catch {
    return 'ltr';
  }
};

/**
 * `route` without `basePath` in front of it, cut on a segment boundary only:
 * under `/repo`, `/repo/about` is `/about`, `/repo` is `/` and `/repo?tab=1`
 * is `/?tab=1`, while `/repository` and a route without the prefix pass
 * through unchanged.
 */
export const withoutBasePath = (route: string, basePath: string | undefined): string => {
  if (typeof route !== 'string' || typeof basePath !== 'string') return route;

  let end = basePath.length;

  while (end > 0 && basePath[end - 1] === '/') end -= 1;

  const base = basePath.slice(0, end);

  if (!base || !route.startsWith(base)) return route;

  const rest = route.slice(base.length);

  if (!rest) return '/';

  if (rest[0] === '?' || rest[0] === '#') return `/${rest}`;

  return rest.startsWith('/') ? rest : route;
};

/**
 * `path` with the slashes it starts with collapsed into one, so that the
 * pathname of an `http:` or `https:` URL, which holds no `\`, tab or newline,
 * never reads as protocol-relative: `//evil.com/x` is `/evil.com/x`.
 */
export const oneLeadingSlash = (path: string): string => (path[1] === '/' ? path.replace(/^\/+/, '/') : path);

/**
 * The pathname SvelteKit routes on — decoded as its `decode_pathname` does,
 * which keeps `%25` and every reserved escape `decodeURI` keeps (`%2F`, `%3F`,
 * `%23`, …) in the case it arrived in — escaped again with the WHATWG path
 * percent-encode set, so a pathname as the URL standard spells it comes back
 * as it is, and an escape of any other character comes back as that
 * character (`%7C` as `|`, `%5C` as `\`). A malformed escape, which SvelteKit
 * answers with a 400, leaves the pathname as it is.
 */
export const routedPathname = (pathname: string): string => {
  try {
    const decoded = pathname.includes('%') ? pathname.split('%25').map(decodeURI).join('%25') : pathname;

    return decoded.replace(/[\0-\x20"#<>?^`{}\x7F-\u{10FFFF}]/gu, encodeURIComponent);
  } catch {
    return pathname;
  }
};

// A pathname is visitor input and the matcher backtracks over it, so a longer
// one is not examined at all.
const MAX_ROUTE_SEGMENTS = 64;

const decodeSegment = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

/** Whether one pathname segment fits one route id segment, where `[x]` stands for one or more characters. */
const fitsSegment = (segment: string, pattern: string): boolean => {
  const parts = pattern.split(/(\[[^\]]+\])/);

  if (parts.length === 1) return segment === pattern;

  const first = parts[0];
  const last = parts[parts.length - 1];

  if (!segment.startsWith(first) || !segment.endsWith(last)) return false;

  // The leftmost placement of each literal leaves the most room to the rest.
  const position = parts.slice(2, -1).filter((_, index) => index % 2 === 0).reduce<number>((at, literal) => {
    if (at < 0) return at;

    const found = segment.indexOf(literal, at + 1);

    return found < 0 ? -1 : found + literal.length;
  }, first.length);

  return position >= 0 && segment.length - last.length - position >= 1;
};

/**
 * What stands in front of the part of `pathname` that SvelteKit's `routeId`
 * matched: `''` when nothing does, `undefined` when the id fits no suffix of
 * it, when it is `null` (a 404), or when the pathname is too long to examine.
 * Param matchers cannot run here, so an optional param on the first segment
 * absorbs a prefix. No regex runs on the pathname.
 */
export const routePrefix = (pathname: string, routeId: string | null): string | undefined => {
  if (typeof pathname !== 'string' || typeof routeId !== 'string') return undefined;

  const raw = pathname.split('/').filter(Boolean);

  if (raw.length > MAX_ROUTE_SEGMENTS) return undefined;

  const segments = raw.map(decodeSegment);
  const patterns = routeId.split('/').filter((pattern) => pattern && !(pattern.startsWith('(') && pattern.endsWith(')')));
  const fitted = new Map<number, boolean>();

  // Whether the segments from `at` on fit the patterns from `index` on. Each
  // pair is decided once, which keeps rest and optional params polynomial.
  const fits = (at: number, index: number): boolean => {
    const key = at * (patterns.length + 1) + index;
    const known = fitted.get(key);

    if (known !== undefined) return known;

    const pattern = patterns[index];

    const result = pattern === undefined
      ? at === segments.length
      : pattern.startsWith('[[') && pattern.endsWith(']]')
        ? fits(at, index + 1) || (at < segments.length && fits(at + 1, index + 1))
        : pattern.startsWith('[...') && pattern.endsWith(']')
          ? segments.slice(at).some((_, skip) => fits(at + skip, index + 1)) || fits(segments.length, index + 1)
          : at < segments.length && fitsSegment(segments[at], pattern) && fits(at + 1, index + 1);

    fitted.set(key, result);

    return result;
  };

  const at = [...segments.keys(), segments.length].find((skip) => fits(skip, 0));

  return at === undefined ? undefined : raw.slice(0, at).map((segment) => `/${segment}`).join('');
};

/** Whether `config.preprocess` is the built-in dot notation. */
export const dotNotates = (preprocess: Config.T['preprocess']): boolean => typeof preprocess !== 'function' && preprocess !== 'none';

const asList = <V>(value: V | readonly V[]): readonly V[] => (Array.isArray(value) ? value : [value as V]);

export const unique = <V>(values: readonly V[]): V[] => Array.from(new Set(values));

// Tagged by form, so a string route and a pattern with the same text differ. A
// matcher's or a predicate's behavior cannot be read — only that it is one.
const describeRoute = (route: Loader.Route): string => {
  if (typeof route === 'string') return `s:${route}`;

  if (route instanceof RegExp) return `r:${String(route)}`;

  return 'm';
};

// The content itself rather than a hash of it: equality stays exact, and the
// string repeats what a serialized payload already carries, so it compresses
// with it. The pairs of one descriptor share its `routes`, so each list is
// described once per resolution rather than once per pair.
const loaderId = (
  { locale, namespace, routes }: Omit<Loader.Resolved, 'id' | 'loader'>,
  describe: (routes: readonly Loader.Route[]) => string[],
): string => JSON.stringify(
  routes ? [locale, namespace, describe(routes)] : [locale, namespace],
);

// A name shared by two loaders would hand one's records to the other, so
// neither keeps it.
const withIds = (loaders: Array<Omit<Loader.Resolved, 'id'>>): Loader.Resolved[] => {
  const described = new Map<readonly Loader.Route[], string[]>();
  const describe = (routes: readonly Loader.Route[]): string[] => {
    const known = described.get(routes);

    if (known !== undefined) return known;

    const description = routes.map(describeRoute);

    described.set(routes, description);

    return description;
  };

  const ids = loaders.map((loader) => {
    try {
      return loaderId(loader, describe);
    } catch (error) {
      logError('Cannot derive an id for a loader.', error);

      return null;
    }
  });

  const counts = ids.reduce((acc, id) => acc.set(id, (acc.get(id) ?? 0) + 1), new Map<string | null, number>());

  return loaders.map((loader, index) => {
    const id = ids[index] ?? null;

    return { ...loader, id: counts.get(id) === 1 ? id : null };
  });
};

// A config is read again by `loadConfig()`, an instance may be built per
// request from one, and a wrapper (sveltekit-i18n) hands the core a copy of it
// on every call, so the deprecated `initLocale` is reported once per config,
// told by what it loads: its `loaders` list, its `translations` without one,
// and the config object itself without either. The first two survive a
// spread; a config with neither loads nothing, so a copy of it per call is
// reported per copy.
const reportedInitLocales = new WeakSet<object>();

/** Reports at `warn` that `config` states the deprecated `initLocale`, once per config. */
export const reportInitLocale = (config: { initLocale?: unknown; loaders?: unknown; translations?: unknown }): void => {
  if (config.initLocale === undefined) return;

  const { loaders, translations } = config;
  const identity = [loaders, translations].find((value): value is object => typeof value === 'object' && value !== null) ?? config;

  if (reportedInitLocales.has(identity)) return;

  reportedInitLocales.add(identity);
  logger.warn("'initLocale' is deprecated. State 'defaultLocale' instead; without '/kit', also call 'loadTranslations(locale)'.");
};

// Loader properties are consumer code — an accessor may throw. Materialized
// once at the config boundary, so a single unreadable loader costs only itself
// instead of taking down every locale-keyed read downstream. Everything a
// descriptor may spell more than one way is settled here, so nothing
// downstream knows there were several: the two names of the namespace, and a
// list of locales or namespaces, which expands into one loader per pair with
// its locale sanitized. Each loader is named by its content here too.
// A module-level config is read by an instance per request, so the deprecated
// name is reported once per descriptor rather than once per instance.
const reportedDeprecations = new WeakSet<object>();

export const resolveLoaders = (
  input: readonly Loader.LoaderModule[] = [],
  sanitizeLocales: Config.SanitizeLocales = true,
): Loader.Resolved[] => {
  const sanitize = sanitizerFactory(sanitizeLocales);

  const resolved: Array<Omit<Loader.Resolved, 'id'>> = [];

  input.forEach((descriptor) => {
    try {
      const { namespace, key, locale, loader, routes, cache, required } = descriptor;

      if (key !== undefined && !reportedDeprecations.has(descriptor)) {
        reportedDeprecations.add(descriptor);
        logger.warn(`Loader '${String(key)}' uses 'key', which is deprecated. Rename it to 'namespace'.`);
      }

      const cached = cache === false || (typeof cache === 'number' && !Number.isNaN(cache));

      if (cache !== undefined && !cached) {
        logger.error(`Ignoring the 'cache' of loader '${String(namespace ?? key)}': only a number or 'false' is accepted.`);
      }

      if (required !== undefined && typeof required !== 'boolean') {
        logger.error(`Ignoring the 'required' of loader '${String(namespace ?? key)}': only a boolean is accepted.`);
      }

      const namespaces = unique(asList(namespace ?? key).filter((name) => name != null));
      const locales = unique(sanitize(...asList(locale).filter((name) => name != null)));

      if (!namespaces.length || !locales.length) {
        logger.warn('Skipping a loader that names no locale or no namespace.');

        return;
      }

      locales.forEach((pairLocale) => namespaces.forEach((pairNamespace) => {
        const pair = {
          namespace: pairNamespace,
          locale: pairLocale,
          loader,
          routes,
          ...(cached ? { cache } : {}),
        };

        // Only a loader that states it carries the field, so every other one
        // is the object it was without it.
        resolved.push(required === true ? { ...pair, required } : pair);
      }));
    } catch (error) {
      logError('Skipping a loader that cannot be read.', error);
    }
  });

  return withIds(resolved);
};

/**
 * The loaders as a config whose `cache` is `cache` holds them: under `false`,
 * a loader that states no `cache` of its own has `cache: false`.
 */
export const cachedBy = (loaders: Loader.Resolved[], cache: Config.T['cache']): Loader.Resolved[] => (
  cache === false ? loaders.map((loader) => (loader.cache === undefined ? { ...loader, cache } : loader)) : loaders
);

const isMergeable = (value: any): boolean => !!value && typeof value === 'object' && !Array.isArray(value);

// A branch of a walk over translations: `visit` settles each of its `size`
// places in order itself or answers with the branch below it, which hands its
// result to this one as it ends. `end` gives the branch's own result.
interface Branch {
  // What the walk is at, and beside it, for a walk over two trees: a cycle
  // brings it back to the same pair.
  readonly at: object;
  readonly beside?: object;
  readonly size: number;
  visit(index: number): Branch | undefined;
  end(): any;
}

// The depth a walk recurses to. Past it the walk keeps a stack of its own, so a
// tree of any depth costs a bounded call stack.
const RECURSION_DEPTH = 256;

// Walks `root` and gives what it ends with.
const walk = (root: Branch, depth = 0): any => {
  if (depth === RECURSION_DEPTH) return walkStack(root);

  for (let index = 0; index < root.size; index++) {
    const below = root.visit(index);

    if (below) walk(below, depth + 1);
  }

  return root.end();
};

const walkStack = (root: Branch): any => {
  const stack = [root];
  const indexes = [0];
  let checkedTo = 1;

  for (;;) {
    const top = stack.length - 1;
    const branch = stack[top];

    if (indexes[top] < branch.size) {
      const below = branch.visit(indexes[top]++);

      if (below) {
        stack.push(below);
        indexes.push(0);

        // A cycle brings a walk back to a pair it is at, so its stack grows
        // without end; each time it grows to twice the depth last checked, it
        // is checked for one.
        if (stack.length > checkedTo) {
          checkedTo = 2 * stack.length;

          const path = new Map<object, Set<unknown>>();

          stack.forEach(({ at, beside }) => {
            const besides = path.get(at) ?? path.set(at, new Set()).get(at)!;

            if (besides.has(beside)) throw new TypeError('Cannot walk translations that contain themselves.');

            besides.add(beside);
          });
        }
      }

      continue;
    }

    stack.pop();
    indexes.pop();

    const value = branch.end();

    if (!top) return value;
  }
};

const itself = <V>(value: V): V => value;

const noop = () => {};

// Writes the leaves below `at` into `target.output`, which a null-prototype
// object makes safe to write in place (rebuilding per key is quadratic): a
// literal '__proto__' key stays an own property instead of reaching the
// prototype setter.
const dotBranch = (at: any, prefix: string | undefined, target: { output: any; wrote: boolean }, preserveArrays: boolean | undefined, end = noop): Branch => {
  const keys = Object.keys(at);

  return {
    at,
    size: keys.length,
    visit(index) {
      const key = keys[index];
      const value = at[key];
      const outputKey = prefix ? `${prefix}.${key}` : key;

      if (value && typeof value === 'object') {
        if (!preserveArrays || !Array.isArray(value)) return dotBranch(value, outputKey, target, preserveArrays);

        return listBranch(value, preserveArrays, (items) => {
          target.output[outputKey] = items;
          target.wrote = true;
        });
      }

      target.output[outputKey] = value;
      target.wrote = true;

      return undefined;
    },
    end,
  };
};

// The output of `at` given `Object.prototype` once its last key is written,
// `null` when none was.
const dotRoot = (at: any, prefix: string | undefined, preserveArrays: boolean | undefined, into: (output: any) => any): Branch => {
  const target = { output: Object.create(null), wrote: false };

  return dotBranch(at, prefix, target, preserveArrays, () => into(target.wrote ? Object.setPrototypeOf(target.output, Object.prototype) : null));
};

// An empty list as long as `at`, of the class `map` would give it.
const emptyLike = (at: any[]): any[] => {
  if (at.constructor === Array) return new Array(at.length);

  const items = at.slice(0, 0);

  items.length = at.length;

  return items;
};

const listBranch = (at: any[], preserveArrays: boolean, into: (items: any[]) => any): Branch => {
  const items = emptyLike(at);

  return {
    at,
    size: at.length,
    visit(index) {
      if (!(index in at)) return undefined;

      const item = at[index];

      if (item && typeof item === 'object') {
        const set = (output: any) => {
          items[index] = output;
        };

        return Array.isArray(item) ? listBranch(item, preserveArrays, set) : dotRoot(item, undefined, preserveArrays, set);
      }

      items[index] = item;

      return undefined;
    },
    end: () => into(items),
  };
};

// Writes the leaves below `at` into `target` as the walk of `dotBranch` does,
// recursing until a walk takes the rest: every table goes through here.
const dotInto = (at: any, prefix: string | undefined, target: { output: any; wrote: boolean }, preserveArrays: boolean | undefined, depth: number): void => {
  if (depth === RECURSION_DEPTH) return walk(dotBranch(at, prefix, target, preserveArrays), depth);

  for (const key of Object.keys(at)) {
    const value = at[key];
    const outputKey = prefix ? `${prefix}.${key}` : key;

    if (value && typeof value === 'object' && !(preserveArrays && Array.isArray(value))) {
      dotInto(value, outputKey, target, preserveArrays, depth + 1);
    } else {
      target.output[outputKey] = dotted(value, preserveArrays, depth + 1);
      target.wrote = true;
    }
  }

  return undefined;
};

const dotted = (input: any, preserveArrays: boolean | undefined, depth: number, parentKey?: string): any => {
  if (preserveArrays && Array.isArray(input)) {
    return depth === RECURSION_DEPTH ? walk(listBranch(input, preserveArrays, itself), depth) : input.map((item) => dotted(item, preserveArrays, depth + 1));
  }

  if (input && typeof input === 'object') {
    const target = { output: Object.create(null), wrote: false };

    dotInto(input, parentKey, target, preserveArrays, depth);

    return target.wrote ? Object.setPrototypeOf(target.output, Object.prototype) : null;
  }

  return input;
};

export const toDotNotation: DotNotation.T = (input, preserveArrays, parentKey) => dotted(input, preserveArrays, 0, parentKey);

// Told of each place where a merge kept the incoming value over the one there,
// under the key the dot notation gives that place below the merge's `path`.
type OnConflict = (path: string, current: unknown, incoming: unknown) => void;

// Whom a merge tells of its conflicts: of every one, or, without `leaves`, of
// those where either value is an object, so a leaf over a leaf costs nothing.
interface Conflicts {
  readonly onConflict: OnConflict;
  readonly leaves: boolean;
}

const isObject = (value: unknown): boolean => typeof value === 'object' && value !== null;

const tells = (conflicts: Conflicts | undefined, current: unknown, incoming: unknown): conflicts is Conflicts => (
  !!conflicts && (conflicts.leaves || isObject(current) || isObject(incoming))
);

// Merges `source` into a null-prototype copy of `target`, mutated in place
// (rebuilding per key is quadratic) and given `Object.prototype` once the last
// key is written — a literal '__proto__' key stays an own property instead of
// reaching the prototype setter. A `source` without keys leaves `target` as it
// is.
const mergeBranch = (target: any, source: any, path: string, conflicts: Conflicts | undefined, into: (merged: any) => any): Branch => {
  const output: any = Object.assign(Object.create(null), target);
  const keys = Object.keys(source);

  return {
    at: target,
    beside: source,
    size: keys.length,
    visit(index) {
      const key = keys[index];
      const value = read(source, key);

      if (hasOwn(output, key)) {
        const current = read(output, key);

        if (isMergeable(current) && isMergeable(value)) {
          return mergeBranch(current, value, path ? `${path}.${key}` : key, conflicts, (merged) => {
            output[key] = merged;
          });
        }

        if (tells(conflicts, current, value)) conflicts.onConflict(path ? `${path}.${key}` : key, current, value);
      }

      output[key] = value;

      return undefined;
    },
    end: () => into(keys.length ? Object.setPrototypeOf(output, Object.prototype) : target),
  };
};

// Data reaching a namespace that already holds some — route-scoped chunks of
// one namespace, a later load, a second `addTranslations` — contributes to it
// instead of replacing it. Plain objects merge branch by branch; anything else
// is a leaf, and a leaf collision has no merge to perform, so the incoming
// value is kept, and `conflicts` is told of it.
const merged = (target: any, source: any, path: string, conflicts: Conflicts | undefined, depth: number): any => {
  if (depth === RECURSION_DEPTH) return walk(mergeBranch(target, source, path, conflicts, itself), depth);

  const keys = Object.keys(source);

  if (!keys.length) return target;

  const output: any = Object.assign(Object.create(null), target);

  for (const key of keys) {
    const value = read(source, key);

    if (hasOwn(output, key)) {
      const current = read(output, key);

      if (isMergeable(current) && isMergeable(value)) {
        output[key] = merged(current, value, path ? `${path}.${key}` : key, conflicts, depth + 1);
        continue;
      }

      if (tells(conflicts, current, value)) conflicts.onConflict(path ? `${path}.${key}` : key, current, value);
    }

    output[key] = value;
  }

  return Object.setPrototypeOf(output, Object.prototype);
};

const mergeTold = (target: any, source: any, path: string, conflicts: Conflicts | undefined): any => {
  if (!isMergeable(target) || !isMergeable(source)) {
    if (tells(conflicts, target, source)) conflicts.onConflict(path, target, source);

    return source;
  }

  return merged(target, source, path, conflicts, 0);
};

export const mergeTranslations = (target: any, source: any, path: string, onConflict?: OnConflict): any => (
  mergeTold(target, source, path, onConflict && { onConflict, leaves: true })
);

// `mergeTranslations` telling `onReplaced` only of a place where either value
// is an object.
export const mergeReplacing = (target: any, source: any, path: string, onReplaced: OnConflict): any => (
  mergeTold(target, source, path, { onConflict: onReplaced, leaves: false })
);

const walkedForOutput = (value: any, preserveArrays: boolean): boolean => (Array.isArray(value) ? !preserveArrays : isMergeable(value));

const isEnumerable = (value: any, key: string): boolean => Object.prototype.propertyIsEnumerable.call(value, key);

// Adds to `keys` the keys the dot notation gives `value` under `prefix`.
const addOutputKeys = (keys: string[], value: any, prefix: string, preserveArrays: boolean): void => {
  if (!walkedForOutput(value, preserveArrays)) {
    keys.push(prefix);

    return;
  }

  for (const key of Object.keys(toDotNotation(value, preserveArrays, prefix) ?? {})) keys.push(key);
};

// Adds to `keys` the keys the dot notation gives `current` under `prefix` and
// does not give `incoming`, which replaced it whole: what a list lost with its
// length, an object inside one with a key, and either with its shape. It
// reads `current` alone wherever both hold the same keys.
export const addReplacedKeys = (keys: string[], current: any, incoming: any, prefix: string, preserveArrays: boolean): void => {
  if (!walkedForOutput(current, preserveArrays) && !walkedForOutput(incoming, preserveArrays)) return;

  const pairs: Array<[any, any, string]> = [[current, incoming, prefix]];

  for (let pair = pairs.pop(); pair; pair = pairs.pop()) {
    const [was, is, at] = pair;
    const walked = walkedForOutput(was, preserveArrays);

    if (walked !== walkedForOutput(is, preserveArrays)) {
      addOutputKeys(keys, was, at, preserveArrays);
    } else if (walked) {
      for (const key of Object.keys(was)) {
        if (!isEnumerable(is, key)) addOutputKeys(keys, was[key], at ? `${at}.${key}` : key, preserveArrays);
        else if (walkedForOutput(was[key], preserveArrays) || walkedForOutput(is[key], preserveArrays)) pairs.push([was[key], is[key], at ? `${at}.${key}` : key]);
      }
    }
  }
};

// The most segments of a key `spelled` follows. It tries each prefix of what
// is left of the key at each level, so a key costs it the square of its
// segments: past this, the whole dot notation of a table of 10,000 keys costs
// less than 200 such keys do.
const SPELLED_SEGMENTS = 16;

// What `raw`, a locale's raw table, holds for `key` of its dot notation: the
// value in a list, an empty list when nothing spells the key, and `undefined`
// when two of its keys could or the key is too long to follow, which the whole
// dot notation settles. It reads no more of the table than the key names.
const spelled = (raw: any, key: string, preserveArrays: boolean): [] | [unknown] | undefined => {
  if (!walkedForOutput(raw, preserveArrays)) return [];

  for (let end = key.indexOf('.'), segments = 1; end >= 0; end = key.indexOf('.', end + 1), segments += 1) {
    if (segments === SPELLED_SEGMENTS) return undefined;
  }

  let at = raw;
  let rest = key;
  let bare = true;

  for (;;) {
    const ways: Array<{ value: any; rest: string; bare: boolean; ends: boolean }> = [];

    // Below no prefix, an empty key adds nothing to the output key.
    if (bare && isEnumerable(at, '')) ways.push({ value: at[''], rest, bare, ends: rest === '' });

    for (let end = rest.indexOf('.'); ; end = rest.indexOf('.', end + 1)) {
      const name = end < 0 ? rest : rest.slice(0, end);

      if (!(bare && name === '') && isEnumerable(at, name)) ways.push({ value: at[name], rest: end < 0 ? '' : rest.slice(end + 1), bare: false, ends: end < 0 });

      if (end < 0) break;
    }

    const open = ways.filter((way) => (walkedForOutput(way.value, preserveArrays) ? way.bare || !way.ends : way.ends));

    if (open.length > 1) return undefined;

    if (!open.length) return [];

    const [way] = open;

    if (!walkedForOutput(way.value, preserveArrays)) return [toDotNotation(way.value, preserveArrays)];

    at = way.value;
    rest = way.rest;
    bare = way.bare;
  }
};

// `input` merged into `table`, both a locale dot-notated, where each of
// `keys`, which a merge replaced the value of, is as `input` sets it, else as
// `raw`, the locale as merged, still spells it, else gone.
export const mergeWithout = (table: any, input: any, keys: readonly string[], raw: any, preserveArrays: boolean): any => {
  const merged = mergeTranslations(table, input, '');

  if (!isMergeable(table) || !isMergeable(input)) return merged;

  let output: any;
  let whole: any;

  for (const key of keys) {
    if (!hasOwn(merged, key) || hasOwn(input, key)) continue;

    const found = spelled(raw, key, preserveArrays) ?? (hasOwn(whole ??= toDotNotation(raw, preserveArrays) ?? {}, key) ? [read(whole, key)] : []);

    // The merge copied the table unless `input` holds no key.
    output ??= merged === table ? Object.assign(Object.create(null), table) : Object.setPrototypeOf(merged, null);

    if (found.length) output[key] = found[0];
    else delete output[key];
  }

  return output ? Object.setPrototypeOf(output, Object.prototype) : merged;
};

const maskBranch = (target: any, source: any, into: (masked: any) => any): Branch => {
  const keys = Object.keys(target);
  const entries: Array<[string, any]> = [];

  return {
    at: target,
    beside: source,
    size: keys.length,
    visit(index) {
      const key = keys[index];
      const value = read(target, key);

      if (!hasOwn(source, key)) {
        entries.push([key, value]);

        return undefined;
      }

      const over = read(source, key);

      return isMergeable(value) && isMergeable(over)
        ? maskBranch(value, over, (masked) => {
          entries.push([key, masked]);
        })
        : undefined;
    },
    end: () => into(Object.fromEntries(entries)),
  };
};

// What of `target` still shows once `source` is merged over it: the branches
// both hold as objects keep what `source` leaves out, and anything else it
// sets is gone. `undefined` when `source` replaces the whole of `target`.
export const maskTranslations = (target: any, source: any): any => {
  if (!isMergeable(target) || !isMergeable(source)) return undefined;

  return walk(maskBranch(target, source, itself));
};

// `target` as it stands once its leaves under `keys` are gone, or `undefined`
// ones: as it is when it lost nothing, an array when it was one and lost no
// item.
const outputKeysBranch = (target: any, keys: ReadonlySet<string>, prefix: string, preserveArrays: boolean, into: (masked: any) => any): Branch => {
  const ownKeys = Object.keys(target);
  const entries: Array<readonly [string, any]> = [];
  const keep = (key: string, masked: any) => {
    if (masked !== undefined) entries.push([key, masked]);
  };

  return {
    at: target,
    size: ownKeys.length,
    visit(index) {
      const key = ownKeys[index];
      const value = read(target, key);
      const outputKey = `${prefix}.${key}`;

      if (walkedForOutput(value, preserveArrays)) return outputKeysBranch(value, keys, outputKey, preserveArrays, (masked) => keep(key, masked));

      keep(key, keys.has(outputKey) ? undefined : value);

      return undefined;
    },
    end() {
      if (entries.length === ownKeys.length) {
        if (entries.every(([key, value]) => Object.is(value, read(target, key)))) return into(target);

        if (Array.isArray(target) && entries.every(([key], index) => key === `${index}`)) return into(entries.map(([, value]) => value));
      }

      return into(Object.fromEntries(entries));
    },
  };
};

// What of `target`, dot-notated under `prefix`, still shows once `keys` are
// dot-notated beside it: a leaf whose key is among them is gone. A key spelled
// with dots and a nested branch meet only there, after `preprocess`. Unless
// `preserveArrays`, an array is walked as `toDotNotation` walks it, and one
// that lost an item keeps the others under their indexes. What lost nothing is
// returned as it is, and an array that lost no item and holds nothing but its
// items stays one.
export const maskOutputKeys = (target: any, keys: ReadonlySet<string>, prefix: string, preserveArrays = false): any => {
  if (!walkedForOutput(target, preserveArrays)) return keys.has(prefix) ? undefined : target;

  return walk(outputKeysBranch(target, keys, prefix, preserveArrays, itself));
};

const isPlainObject = (value: any): boolean => {
  if (!value || typeof value !== 'object') return false;

  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

// The branches a scan for a '__proto__' key walks into.
const holdsKeys = (value: any): boolean => Array.isArray(value) || isPlainObject(value);

// Whether `at` holds a '__proto__' key, which `scan.found` records: once it
// does, the walk enters no branch further.
const protoScanBranch = (at: any, scan: { found: boolean }): Branch => {
  const list = Array.isArray(at);
  const keys: any = list ? at : Object.keys(at);

  return {
    at,
    size: keys.length,
    visit(index) {
      if (scan.found || (list && !(index in at))) return undefined;

      const key = list ? index : keys[index];

      if (key === '__proto__') scan.found = true;

      const value = at[key];

      return !scan.found && holdsKeys(value) ? protoScanBranch(value, scan) : undefined;
    },
    end: () => scan.found,
  };
};

// A snapshot scans every table, so the scan recurses as far as a walk would,
// without a branch per level.
const holdsProtoKey = (value: any, depth = 0): boolean => {
  if (!holdsKeys(value)) return false;

  if (depth === RECURSION_DEPTH) return walk(protoScanBranch(value, { found: false }), depth);

  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      if (index in value && holdsProtoKey(value[index], depth + 1)) return true;
    }

    return false;
  }

  for (const key of Object.keys(value)) {
    if (key === '__proto__' || holdsProtoKey(value[key], depth + 1)) return true;
  }

  return false;
};

// `at` without its '__proto__' keys: as it is when it held none.
const protoStripBranch = (at: any, into: (stripped: any) => any): Branch => {
  const list = Array.isArray(at);
  const all = list ? at : Object.keys(at);
  const keys = list ? at : all.filter((key: string) => key !== '__proto__');
  const items = list ? emptyLike(at) : [];
  const entries: Array<readonly [string, any]> = [];
  let changed = keys.length !== all.length;

  const settle = (key: any, value: any) => {
    if (!Object.is(value, at[key])) changed = true;

    if (list) items[key] = value;
    else entries.push([key, value]);
  };

  return {
    at,
    size: keys.length,
    visit(index) {
      if (list && !(index in at)) return undefined;

      const key = list ? index : keys[index];
      const value = at[key];

      if (holdsKeys(value)) return protoStripBranch(value, (stripped) => settle(key, stripped));

      settle(key, value);

      return undefined;
    },
    end: () => into(changed ? (list ? items : Object.fromEntries(entries)) : at),
  };
};

// devalue, which SvelteKit serializes load data with, refuses an object with
// an own '__proto__' key. Branches without one are returned as they are. A
// snapshot runs this over every table, so a scan that copies nothing decides
// first whether there is anything to leave out.
export const omitProtoKeys = (value: any): any => (holdsProtoKey(value) ? walk(protoStripBranch(value, itself)) : value);

const reportLoaderConflict = (path: string) => {
  logger.warn(`Conflicting translations for '${path}'. Keeping the value of the last loader.`);
};

export const serialize = (input: Array<Loader.Resolved & { data: any }>) => {
  // Each locale's level is gathered here and built in one pass: a spread per
  // delivery would copy every namespace so far.
  const locales = new Map<Config.Locale, Map<string, any>>();

  for (const { namespace, data, locale } of input) {
    if (!data || typeof namespace === 'symbol') continue;

    // The locale is already sanitized — loaders are normalized before the fetch.
    const namespaces = locales.get(locale);
    const key = String(namespace);

    if (!namespaces) locales.set(locale, new Map([[key, data]]));
    else namespaces.set(key, namespaces.has(key) ? mergeTranslations(namespaces.get(key), data, key, reportLoaderConflict) : data);
  }

  let serialized: Translations.SerializedTranslations = {};

  locales.forEach((namespaces, locale) => {
    serialized = { ...serialized, [locale]: Object.fromEntries(namespaces) };
  });

  return serialized;
};

/** The locales the loaders serve, then the ones the tables hold. */
export const servedLocales = (loaders: readonly Loader.Resolved[], tables: Translations.SerializedTranslations): Config.Locale[] => unique([
  ...loaders.map(({ locale }) => locale),
  ...Object.keys(tables),
]);

/**
 * The locales a config serves, from its loaders as `resolveLoaders` resolved
 * them, sanitized as an instance built from it sanitizes them. Resolving the
 * loaders logs what is wrong with them, so a caller resolves them once per
 * config.
 */
export const configLocales = (
  { translations, sanitizeLocales: strategy }: Pick<Config.T, 'translations' | 'sanitizeLocales'>,
  loaders: readonly Loader.Resolved[],
): Config.Locale[] => servedLocales(
  loaders,
  translations ? sanitizeTranslationLocales(translations, sanitizerFactory(strategy)) : {},
);

/** A loader selected for a load, with the params its route yielded. */
export type LoadRequest = { loader: Loader.Resolved; params: Loader.Params; signature: string };

/**
 * What a loader delivered. A loader that threw has no entry; one that returned
 * nothing delivered no keys. `asked` counts the last request it answers, none
 * (`0`) until a load settles it.
 */
export type Delivery = { loader: Loader.Resolved; signature: string; data: Translations.Input; asked: number };

/**
 * What a loader threw that rejects its load instead of failing soft:
 * SvelteKit's control flow (`redirect()`, and `error()` below 500), as
 * thrown, and whatever else a `required` loader threw, as the `cause` of a
 * `Loader.RequiredError`.
 */
export type ControlFlow = { loader: Loader.Resolved; signature: string; value: unknown };

/** What a fetch returns: the deliveries, and the control flow thrown instead of one. */
export type Fetched = { deliveries: Delivery[]; controlFlow: ControlFlow[] };

/** A loader as a message names it. `String`, since interpolating a Symbol namespace throws. */
export const loaderName = ({ locale, namespace }: Loader.Resolved) => `'${locale}' > '${String(namespace)}'`;

/**
 * SvelteKit's control flow, told by the shape of its classes so nothing is
 * imported from `@sveltejs/kit`: a `Redirect` (an integer `status` from 300 to
 * 308 and a string `location`) and an `HttpError` below 500 (an integer
 * `status` from 400 to 499 and an object `body`), each an own property of a
 * value that is neither an `Error` of this realm nor tagged `'Error'`. An
 * `HttpError` of 500 or more is a failure — a remote `query` throws one on the
 * client whenever the server failed with an `Error` (during SSR, the query
 * throws the server's own error) — and so is such an `Error`, whatever it
 * carries, and a value that cannot be inspected.
 */
const isControlFlow = (value: unknown): boolean => {
  try {
    // The tag covers another realm's `Error`; `instanceof` covers one whose
    // tag its own class replaced, a `DOMException` included.
    if (value instanceof Error || Object.prototype.toString.call(value) === '[object Error]') return false;

    const status = read<unknown>(value, 'status');

    if (typeof status !== 'number' || !Number.isInteger(status)) return false;
    if (status >= 300 && status <= 308) return typeof read<unknown>(value, 'location') === 'string';
    if (!(status >= 400 && status <= 499)) return false;

    const body = read<unknown>(value, 'body');

    return typeof body === 'object' && body !== null;
  } catch {
    return false;
  }
};

/** The error a load rejects with for what a `required` loader threw, other than control flow. */
const requiredError = (loader: Loader.Resolved, cause: unknown): Loader.RequiredError => Object.assign(
  new Error(`[i18n]: The required ${loaderName(loader)} loader failed.`, { cause }),
  { name: 'RequiredLoaderError' as const, locale: loader.locale, namespace: loader.namespace, cause },
);

// One loader's fetch. One that throws is logged and costs only its own data;
// SvelteKit's control flow, and whatever a `required` loader throws, is
// returned for the load to report and reject with once every loader of it has
// settled. Only a throw is retried: an empty answer is an answer, and it still
// replaces what the loader delivered for other params.
export const fetchTranslation = async ({ loader: resolved, params, signature }: LoadRequest, route: string): Promise<Fetched> => {
  const { loader, locale, namespace } = resolved;

  try {
    const data = await loader({ locale, namespace, route, params });

    return { deliveries: [{ loader: resolved, signature, data: data || {}, asked: 0 }], controlFlow: [] };
  } catch (error) {
    if (isControlFlow(error)) return { deliveries: [], controlFlow: [{ loader: resolved, signature, value: error }] };
    if (resolved.required) return { deliveries: [], controlFlow: [{ loader: resolved, signature, value: requiredError(resolved, error) }] };

    logError(`Failed to load translation. Verify your ${loaderName(resolved)} Loader.`, error);

    return { deliveries: [], controlFlow: [] };
  }
};

/** The fetches of a load as one. */
export const mergeFetched = (fetched: Fetched[]): Fetched => ({
  deliveries: fetched.flatMap(({ deliveries }) => deliveries),
  controlFlow: fetched.flatMap(({ controlFlow }) => controlFlow),
});

// `exec` advances `lastIndex` on a `g`/`y` pattern, so a route object reused
// across navigations would match only every other time — and writing to the
// consumer's own pattern is not ours to do, least of all when it is frozen.
const withoutMatchState = (input: RegExp) => (
  input.global || input.sticky
    ? new RegExp(input.source, input.flags)
    : input
);

// Only `true` matches. What else a predicate returns is reported as a throw is;
// a promise is caught first, so an async predicate never rejects unhandled.
const predicateMatches = (result: unknown): boolean => {
  if (typeof result === 'boolean') return result;

  const thenable = (typeof result === 'object' || typeof result === 'function') && result !== null
    && typeof (result as { then?: unknown }).then === 'function';

  if (thenable) Promise.resolve(result).catch(() => {});

  throw new TypeError(`A route predicate must return \`true\` or \`false\`, not ${thenable ? 'a promise' : `a value of type '${typeof result}'`}.`);
};

// A match yields the named groups of a pattern, copied onto a plain object
// (a match's `groups` has a null prototype) without the groups that did not
// take part. A string route, a predicate and a matcher yield none. `undefined`
// is no match. A function carrying `test` is a matcher, as it was before a
// predicate was a route.
export const matchRoute = (route: string) => (input: Loader.Route): Loader.Params | undefined => {
  try {
    if (typeof input === 'string') return input === route ? {} : undefined;

    if (input instanceof RegExp) {
      const match = withoutMatchState(input).exec(route);

      if (!match) return undefined;

      return Object.entries(match.groups ?? {}).reduce<Loader.Params>(
        (acc, [name, value]: [string, string | undefined]) => (value === undefined ? acc : { ...acc, [name]: value }),
        {},
      );
    }

    if (typeof input === 'function' && typeof (input as Partial<Loader.RouteMatcher>).test !== 'function') {
      return predicateMatches(input(route)) ? {} : undefined;
    }

    return (input as Loader.RouteMatcher).test(route) ? {} : undefined;
  } catch (error) {
    logError('Invalid route config!', error);
  }

  return undefined;
};

export const testRoute = (route: string) => (input: Loader.Route): boolean => matchRoute(route)(input) !== undefined;

/** The params a loader loads with on `route` – its first matching route's – or `undefined` when none matches. */
export const routeParams = (routes: readonly Loader.Route[] | undefined, route: string): Loader.Params | undefined => {
  if (!routes) return {};

  const match = matchRoute(route);

  return routes.reduce<Loader.Params | undefined>((found, input) => found ?? match(input), undefined);
};

/** The loaders of `locale` and of `fallbacks` among `loaders`, in their order. */
export const localeLoaders = (
  loaders: readonly Loader.Resolved[],
  locale: Config.Locale,
  fallbacks: readonly Config.Locale[],
): Loader.Resolved[] => loaders.filter((loader) => loader.locale === locale || fallbacks.includes(loader.locale));

/** Those of `loaders` whose routes match `route`, each with the params the route yields for it. */
export const routeLoaders = (loaders: readonly Loader.Resolved[], route: string): Loader.Match[] => loaders.flatMap((loader) => {
  const params = routeParams(loader.routes, route);

  return params ? [{ loader, params }] : [];
});

/**
 * The locale a request for `requested`, as each of them spells it, selects
 * among `served`: the one it names, else what `defaultLocale` gives it, else,
 * in a config without one, the first served that `fallbackLocale` lists for
 * every locale.
 */
export const selectLocale = (
  requested: readonly Config.Locale[],
  served: readonly Config.Locale[],
  defaultLocale: Config.DefaultLocale,
  fallbackLocale: Config.FallbackLocale,
): Config.Locale | undefined => {
  const match = served.find((known) => requested.includes(known));

  if (match) return match;

  if (defaultLocale) return defaultLocaleOf(defaultLocale, requested, served);

  return listedForAll(fallbackLocale).find((locale) => served.includes(locale));
};

/**
 * The loaders a load of `locale` on `route` runs for `config`, in `loaders`
 * order, each with the params its routes yield: those of the locale the
 * request selects and of its fallbacks whose routes match. `route` is the
 * path without `config.basePath`, as a loader receives it.
 */
export const matchLoaders = (
  config: Pick<Config.T<any, any>, 'loaders' | 'sanitizeLocales' | 'defaultLocale' | 'fallbackLocale' | 'translations'>,
  locale: Config.Locale,
  route: string,
): Loader.Match[] => {
  if (!locale) return [];

  const sanitize = sanitizerFactory(config.sanitizeLocales);
  const loaders = resolveLoaders(config.loaders, config.sanitizeLocales);
  const selected = selectLocale(
    sanitize(locale),
    configLocales(config, loaders),
    sanitizeSelection(config.defaultLocale, sanitize),
    sanitizeSelection(config.fallbackLocale, sanitize, true),
  );

  if (selected === undefined) return [];

  const fallbacks = fallbackLocalesOf(sanitizeSelection(config.fallbackLocale, sanitize, true), selected);

  return routeLoaders(localeLoaders(loaders, selected, fallbacks), route);
};

// Whether a route can yield params: a pattern with a named group. Read off an
// empty match of the pattern made optional, whose `groups` names every group.
const namesGroups = (input: Loader.Route): boolean => {
  if (!(input instanceof RegExp)) return false;

  try {
    const groups = new RegExp(`(?:${input.source})|`, input.flags.replace(/[gy]/g, '')).exec('')?.groups;

    return !!groups && Object.keys(groups).length > 0;
  } catch {
    return false;
  }
};

/** Whether any of `routes` can yield params. */
export const capturesParams = (routes: readonly Loader.Route[] | undefined): boolean => !!routes?.some(namesGroups);

// Keyed on the params alone, not the route: two routes yielding the same params
// describe the same data. Stable in key order, and '' for none, so a loader
// without params keys the way a namespace record does.
export const paramsSignature = (params: Loader.Params): string => {
  const names = Object.keys(params).sort();

  return names.length ? JSON.stringify(names.map((name) => [name, read(params, name)])) : '';
};
