import { untrack } from 'svelte';

import { addReplacedKeys, cachedBy, capturesParams, dotNotates, fallbackLocalesOf, fetchTranslation, hasOwn, interpolate, listedForAll, loaderName, localeLoaders, maskOutputKeys, maskTranslations, mergeFetched, mergeReplacing, mergeTranslations, mergeWithout, omitProtoKeys, paramsSignature, read, reportInitLocale, resolveLoaders, routeLoaders, routeParams, sanitizeSelection, sanitizerFactory, sanitizeTranslationLocales, selectLocale, serialize, servedLocales, toDotNotation, translate, unique, withoutBasePath } from './utils.js';
import type { ControlFlow, Delivery, Fetched, LoadRequest } from './utils.js';
import { logError, logger, loggerFactory, setLogger } from './logger.js';

import type { Config, Extension, Loader, Parser, Schema, Snapshot, Translations } from './types.js';

const defaultCache = Number.POSITIVE_INFINITY;

type NamespaceRecords = Translations.LocaleIndexed<Loader.Key[]>;

/** `rawTranslations` and `translations`, which change together. */
type Tables = { raw: Translations.SerializedTranslations; translations: Translations.SerializedTranslations };

/**
 * `t` as last derived from what `shown` lists: the `version` of the tables of
 * each locale a missing key is read in, never the tables, as two locales that
 * fall back to each other would keep every replaced one alive.
 */
type Translator = { config: unknown; locale: Config.Locale; shown: (number | undefined)[]; t: Translations.TranslationFunction<any, any, any> };

/** Where a `t` derived from an object is kept, so each view of a `fork()` finds its own. */
type Translating = { t?: Translator };

/**
 * What both tables hold for one locale: the `version` that wrote it, one no
 * other write has, and the one its first tables had, `since`, which orders
 * the locales.
 */
type LocaleTables = Translating & { raw: Translations.Input | undefined; translations: Translations.Input | undefined; version: number; since: number };

/** `l`, and `t` for no locale, as last made for `config`. */
type Unbound = { config: unknown; t: Translations.TranslationFunction<any, any, any>; l: Translations.LocalTranslationFunction<any, any, any, any> };

/** Both tables as assembled from what each locale `held`, by its `position`, and what was made for a holder that follows them whole. */
type Assembled = Tables & { held: (LocaleTables | undefined)[]; unbound?: Unbound };

/** Both tables as the last write left them, or as assembled since. */
type Shown = { tables: Assembled };

/** The state of one locale's tables: `undefined` until a write shows them. */
class LocaleState {
  held = $state.raw<LocaleTables | undefined>(undefined);

  /** What was last written to `held`, whichever view it shows in. */
  written: LocaleTables | undefined = undefined;

  /** Its group in `#groups`, from its first write on. */
  group: Set<LocaleState> | undefined = undefined;

  constructor(readonly locale: Config.Locale, readonly position: number) {}
}

/**
 * What the next trigger asks the loaders for: the params `signatures` names,
 * and none (`null`) of every other loader of `config`, the config it was asked
 * under. Any params before a trigger asked under the current config.
 */
type Wanted = { config: object | undefined; signatures: ReadonlyMap<Loader.Resolved, string> };

const unasked: Wanted = { config: undefined, signatures: new Map() };

const noLoaders: readonly Loader.Resolved[] = [];

/** A requested locale on a route. */
type Asked = { locale: Config.Locale | undefined; route: string | undefined };

/**
 * An activating call: the request it asked for, what it replaced — the
 * requested locale, the route and what the loaders were wanted for — to put
 * back should it fail, and whether it did.
 */
type Call = {
  asked: Asked;
  replaced: {
    requestedLocale: Config.Locale | undefined;
    route: string | undefined;
    wanted?: Wanted;
  };
  failed: boolean;
  /** The control flow its load threw, which an undo back to it does not run again. */
  threw: ControlFlow[];
  /** Whether a load of it fetched its severed part again, which it does once. */
  resumed: boolean;
  /** Whether an undo of it keeps the route: data failed to apply on the route the caller is on. */
  routeStands?: boolean;
  /** Settles, never rejecting, once the call's load does. */
  settled?: Promise<void>;
};

/** What an undo put back: whether the request changed, and the control flow the undone calls threw. */
type Undone = { changed: boolean; threw: ControlFlow[] };

/**
 * A delivery an activating load counts on, with the request it serves: a
 * parked one, or one a preload's token `handed` it, with what its loader
 * showed when the call claimed it.
 */
type Unparked = { request: LoadRequest; delivery: Delivery; handed?: { shown: Delivery | undefined } };

/**
 * What a preload fetched for one of its requests, what the loader showed as it
 * resolved, and whether it shared a fetch of a loader with `cache: false`
 * already in flight before it asked.
 */
type Answer = { delivery: Delivery; shown: Delivery | undefined; shared: boolean };

/**
 * What a preload's token stands for: the request, under the config and the
 * invalidations it saw, its answers, and the loads of other routes then
 * fetching a loader with `cache: false` it answered.
 */
type Preload = { config: object | undefined; epoch: number; locale: Config.Locale; route: string; answers: Answer[]; earlier: InflightLoad[] };

/**
 * One loader's fetch in flight, which every load from its route that asks the
 * loader for the same params waits on, and the last request that asked for it.
 */
type Fetch = { request: LoadRequest; route: string; outcome: Promise<Fetched>; asked: number };

/**
 * The locales a key missing from `locale` is read in under `config`, and their
 * names as a log line quotes them, once one has.
 */
type FallbackList = { config: unknown; locale: Config.Locale; fallbacks: Config.Locale[]; listed?: string };

type InflightLoad = {
  key: string;
  /** The config it started under: a reconfiguration replaces its loaders. */
  config: object | undefined;
  promise: Promise<void>;
  loaders: Loader.Resolved[];
  /** What it waits on: the fetches it started, and those of other loads it joined. */
  fetches: Fetch[];
  severed: Set<Loader.Resolved>;
  calls: Call[];
  unparked: Unparked[];
  /** Whether it is a preload's that no other trigger joined: it replaces nothing that is shown. */
  uncommitted: boolean;
};

/**
 * A top-level key holding part of `namespace` — the namespace itself or a key
 * flattened out of it. Keys are strings, so an off-contract namespace that is
 * not one holds none of them.
 */
const isNamespaceKey = (key: string, namespace: Loader.Key) => typeof namespace === 'string' && (key === namespace || key.startsWith(`${namespace}.`));

/** String namespaces, and how many segments the longest of them has. */
type Namespaces = { wanted: Set<string>; depth: number };

const namespacesOf = (namespaces: Iterable<Loader.Key>): Namespaces => {
  const wanted = new Set<string>();
  let depth = 0;

  for (const namespace of namespaces) {
    if (typeof namespace !== 'string') continue;

    wanted.add(namespace);

    let segments = 1;

    for (let dot = namespace.indexOf('.'); dot !== -1; dot = namespace.indexOf('.', dot + 1)) segments += 1;

    depth = Math.max(depth, segments);
  }

  return { wanted, depth };
};

/**
 * Whether `stops` took one of the namespaces `key` holds part of, as
 * `isNamespaceKey` reads a key. The key is read up to as many segments as the
 * longest of them, so the walk is bounded by the key and the config, never by
 * the key's depth.
 */
const someNamespace = (key: string, { wanted, depth }: Namespaces, stops: (namespace: string) => boolean): boolean => {
  for (let segments = 0, end = -1; segments < depth; segments += 1) {
    end = key.indexOf('.', end + 1);

    const prefix = end === -1 ? key : key.slice(0, end);

    if (wanted.has(prefix) && stops(prefix)) return true;

    if (end === -1) break;
  }

  return false;
};

const always = () => true;

/**
 * The namespaces of `loaders` that `data` holds part of. `first` stops at the
 * first namespace found.
 */
const namespacesIn = (data: object | null | undefined, loaders: readonly Loader.Resolved[], first = false) => {
  const namespaces = namespacesOf(loaders.map(({ namespace }) => namespace));
  const found = new Set<string>();

  const stops = (namespace: string) => {
    found.add(namespace);

    return first || found.size === namespaces.wanted.size;
  };

  if (namespaces.depth) Object.keys(data ?? {}).some((key) => someNamespace(key, namespaces, stops));

  return found;
};

const localeGroups = new WeakMap<readonly Loader.Resolved[], Map<Config.Locale, Loader.Resolved[]>>();

/** The loaders of each locale, grouped once per list of loaders. */
const byLocale = (loaders: readonly Loader.Resolved[]) => {
  let groups = localeGroups.get(loaders);

  if (!groups) {
    groups = new Map();

    for (const loader of loaders) {
      const group = groups.get(loader.locale);

      if (group) group.push(loader);
      else groups.set(loader.locale, [loader]);
    }

    localeGroups.set(loaders, groups);
  }

  return groups;
};

/**
 * What plain hand-off data names: the locales it holds a namespace for that a
 * loader under the config's window feeds, and, read once per locale on first
 * use, whether it names the namespace of a loader with a `cache` of its own.
 */
const handOffNames = (translations: Translations.SerializedTranslations, loaders: readonly Loader.Resolved[]) => {
  const groups = byLocale(loaders);
  const own = new Map<Config.Locale, Set<string>>();

  // A key as `Object.keys` lists one: an array's `length` is none.
  const holds = (data: object | null | undefined, namespace: Loader.Key) => typeof namespace === 'string'
    && data != null && Object.prototype.propertyIsEnumerable.call(data, namespace);

  // The first key of a hand-off is a namespace's as a rule, and a nested
  // hand-off holds a namespace as a key, so the loaders are asked of both as
  // they are gathered, which stops at the first that feeds the data.
  const windowed = (locale: Config.Locale) => {
    const data = read<object>(translations, locale);
    const [first] = Object.keys(data ?? {});
    const gathered: Loader.Resolved[] = [];

    for (const loader of groups.get(locale) ?? []) {
      if (loader.cache !== undefined) continue;
      if (first !== undefined && isNamespaceKey(first, loader.namespace)) return true;
      if (holds(data, loader.namespace)) return true;

      gathered.push(loader);
    }

    return namespacesIn(data, gathered, true).size > 0;
  };

  return {
    windowed: Object.keys(translations).filter(windowed),
    named: (loader: Loader.Resolved) => {
      const data = read<object>(translations, loader.locale);

      if (typeof loader.namespace !== 'string' || data == null) return false;
      if (holds(data, loader.namespace)) return true;

      let found = own.get(loader.locale);

      if (!found) {
        found = namespacesIn(data, (groups.get(loader.locale) ?? []).filter(({ cache }) => cache !== undefined));
        own.set(loader.locale, found);
      }

      return found.has(loader.namespace);
    },
  };
};

/** The locales of loaders whose `cache` is a number, gathered as the config is read. */
const windowedLocales = new WeakMap<readonly Loader.Resolved[], Set<Config.Locale>>();

/** What the log says of a load of `locale` on `route` whose data could not be applied. */
const loadFailure = (locale: Config.Locale, route: string | undefined) => `Failed to load translations for '${locale}' locale${route ? ` and '${route}' route` : ''}.`;

/**
 * The config as it is held, rather than as it arrives: `resolveLoaders` has
 * already settled which name each descriptor spelled its namespace under.
 */
type HeldConfig<P extends Parser.Params, O> = Omit<Config.T<P, O>, 'loaders'> & { loaders?: Loader.Resolved[] };

/** What a request finds without its loader, or `undefined` where that has to run. */
type Carried = (request: LoadRequest) => Translations.Input | undefined;

/** `preload()` of a page that carries its own snapshot. */
type PagePreload = (locale: Config.Locale, route: string, page: Snapshot.Envelope) => Promise<Loader.Preloaded | undefined>;

/**
 * For `/kit` alone: `preload()` of the instance as it stands now, which takes
 * from the snapshot a page carries what its loaders would fetch. An
 * invalidation or a reconfiguration since asks for newer data than any page
 * was built with, so every loader runs from then on, as it does through a
 * `preload()` an extension put in place of the core's.
 */
let pagePreload: (i18n: I18n) => PagePreload;

class I18nCore<ParserParams extends Parser.Params = any, ParserOutput = string, TranslationSchema = never, LocaleUnion extends string = string> {
  // -- reactive state ---------------------------------------------------------

  /**
   * Raw, as are the tables: each is replaced whole, never changed in place,
   * and deep state would hand back proxies of what it holds in the browser —
   * loaders no key of `#deliveries` or the records matches, and tables a
   * structured clone rejects.
   */
  #config = $state.raw<HeldConfig<ParserParams, ParserOutput> | undefined>(undefined);

  /** The ACTIVE locale — advances only after its translations resolved. */
  #locale = $state<Config.Locale | undefined>(undefined);

  /**
   * The locale the next trigger loads: the one most recently asked for, unless
   * control flow failed that call and put back what it replaced. Loads fire
   * once a route exists too.
   */
  #requestedLocale = $state<Config.Locale | undefined>(undefined);

  #route = $state<string | undefined>(undefined);

  /**
   * Both tables, as one state per locale: Svelte orders the writes of two
   * batches to one state and keeps the later one alone, so a write to a
   * locale has to meet no write to another. The map itself is plain, and a
   * locale stays in it once written, by a discarded `fork()` too, so the
   * locales are ordered by what their states hold, never by the map.
   */
  #locales = new Map<Config.Locale, LocaleState>();

  /** The states of `#locales`, each at its `position`. */
  #states: LocaleState[] = [];

  /** Written whenever a locale that showed no tables gets them, for a read that found none. */
  #appeared = $state.raw<object>({});

  /**
   * The states of `#states`, grouped so that one of a group tells whether all
   * of it shows what was last written there. The first writes one call makes
   * are a group: they are one batch's, and no other batch wrote those
   * locales, so a view shows them together or not at all. A locale written
   * again is a group of its own.
   */
  #groups = new Set<Set<LocaleState>>();

  /** Both tables while every locale shows what was last written to it, once they are known. */
  #latest: Assembled | undefined = { held: [], raw: {}, translations: {} };

  /** The version of the tables last written. */
  #version = 0;

  /**
   * Replaced by every write to a table, with both tables as that write left
   * them: a state, so a view of a `fork()` that wrote has its own, and
   * discarding it leaves what was assembled before. Svelte keeps the later of
   * two batches' writes to it alone, so it misses a batch that commits after
   * a later one wrote: only the locales' own states tell that.
   */
  #shown = $state.raw<Shown>({ tables: this.#latest! });

  /** Where `t` is kept while its locale shows no tables. */
  #tableless: Translating = {};

  /** Replaced immutably on every change so `loading` recomputes. */
  #pending = $state<ReadonlySet<Promise<void>>>(new Set());

  /** Locale normalization, as `config.sanitizeLocales` asks for it. */
  #sanitize = $derived(sanitizerFactory(this.#config?.sanitizeLocales));

  // -- plain internal state ---------------------------------------------------

  // Load records keep a loader from running twice. A loader's own record holds
  // the params signature it last delivered for; a namespace record stands for
  // a namespace a plain hand-off delivered, and keeps its loaders from fetching
  // it again unless their params ask for other data. Seeded data records
  // nothing.
  #loaderRecords = new Map<Loader.Resolved, string>();

  // Null prototype: these tables are indexed by user-supplied locales, and a
  // plain object would resolve a '__proto__' assignment via the setter.
  #namespaceRecords: NamespaceRecords = Object.create(null);

  // What each source last put into a namespace, so a loader whose params
  // changed can replace its own part and leave its siblings' in place. Kept
  // apart from the records: invalidation drops those, not what is displayed,
  // and a reconfiguration hands them on to the same loaders of the new config.
  #deliveries = new Map<Loader.Resolved, Delivery>();

  // The delivery each seed's masked copy in `#deliveries` stands for: a seed is
  // no replacement, so what counts on a delivery counts on its copy.
  #maskedFrom = new WeakMap<Delivery, Delivery>();

  // The requests asked so far, counted: a delivery of the params a loader
  // shows for a later request is superseded.
  #asking = 0;

  #externalTranslations: Translations.SerializedTranslations = {};

  // The params signature the next trigger asks each loader for:
  // the one the most recent call asked for, unless a failed call put an
  // earlier one's back, and `null` for a loader its route does not select.
  // Loads settle out of order, and a delivery for params the route no longer
  // asks for must not replace what it displays; a warm load asks for nothing.
  // Replaced whole, never changed in place, so a call keeps what it replaced
  // by reference.
  #wanted: Wanted = unasked;

  // What `#localeLoaders` found for each locale, under the config it read.
  #byLocale: { config: object | undefined; loaders: Map<Config.Locale, Loader.Resolved[]> } = { config: undefined, loaders: new Map() };

  // The latest delivery of each loader for params nothing wanted yet — a warm
  // load of another route's params, typically a preload — so the trigger that
  // wants them applies it instead of fetching again. One per loader, as a
  // router keeps one preload. It starts its locale's `cache` window, and
  // invalidation drops it with the records.
  #parked = new Map<Loader.Resolved, Delivery>();

  // What a hand-off delivered for the loaders with `cache: false`, whose
  // records keep no trigger that selects them from running them. It serves the
  // pass it arrived with: until an activating trigger asks for another locale
  // or route than the hand-off named, or than the first activating trigger
  // after it where the hand-off named none, or until a preload, the request
  // of a navigation.
  #handedOff = new Map<Loader.Resolved, string>();

  #handOffPass: { locale?: Config.Locale; route?: string } = {};

  /** When each locale first received data — drives the `cache` expiry. */
  #loadedAt: Translations.LocaleIndexed<number> = Object.create(null);

  /**
   * The same for each loader with a `cache` window of its own, which its
   * locale's does not cover. Built with the first such stamp, so an instance
   * without such a loader holds none.
   */
  #loaderLoadedAt: Map<Loader.Resolved, number> | undefined;

  /**
   * Loads in flight, each under the key of what its trigger selected; a
   * trigger with the same key shares the promise of one that delivers all it
   * has to fetch. `calls` holds the activating calls that share it, so a
   * warm load joined by one activates when it settles, or fails them as an
   * activating load does. `unparked` holds the parked deliveries its calls
   * claimed, which it applies when it settles. `severed` holds the loaders, of
   * either kind, an invalidation cut off while the load was in flight.
   */
  #inflight = new Set<InflightLoad>();

  // The loaders' fetches in flight, which loads from the same route share
  // wherever their selections differ: each loader's, by its route. A loader's
  // params follow from the route, so a route holds two of its fetches at most:
  // for the params its routes capture, and for none.
  #fetches = new Map<Loader.Resolved, Map<string, Fetch[]>>();

  // The control flow of a shared fetch already reported: every load it
  // rejects gets it, and it was thrown once.
  #reported = new WeakSet<ControlFlow>();

  /**
   * The activating calls since the last one whose load resolved without
   * failing, oldest first. A failed call is undone while it is the last, so a
   * call that came later and has not failed keeps what it asked for.
   */
  #calls: Call[] = [];

  // Moved by `invalidate()` and by a reconfiguration: a preload's answers
  // predate one that moved it. Expiry leaves it: a preload judged the window
  // at its own request, and a later request's judgement is no newer for it.
  #epoch = 0;

  // What each token of `preload()` stands for, until a call reads it.
  #preloads = new WeakMap<object, Preload>();

  #destroyed = false;

  static {
    pagePreload = (i18n) => {
      const core = i18n as unknown as I18nCore;
      const epoch = core.#epoch;

      return (locale, route, page) => (core.#epoch === epoch && core.preload === core.#ownPreload
        ? core.#preload(locale, route, core.#carriedBy(page))
        : core.preload(locale, route));
    };
  }

  constructor(config?: Config.T<ParserParams, ParserOutput>) {
    this.#owned = $effect.tracking();

    if (config) void this.loadConfig(config);

    // A constructor may return a substitute object: the instance is folded
    // through `config.extensions` left to right, so `new I18n(config)`
    // evaluates to the last extension's output. The extensions run after the
    // synchronous part of the config load — they receive a configured instance.
    return (config?.extensions ?? []).reduce<any>((acc, extension) => extension(acc), this);
  }

  // -- reactive reads ---------------------------------------------------------

  /**
   * The active locale. Reading it is reactive; assigning it is a shorthand for
   * a fire-and-forget `setLocale()` — the value therefore updates once the
   * locale's translations resolved, not synchronously on assignment. It does
   * not advance when a loader throws SvelteKit's `redirect()` or an `error()`
   * below 500, which an assignment only logs.
   */
  get locale(): Config.LocaleInput<LocaleUnion> | undefined {
    return this.#locale;
  }

  set locale(value: Config.LocaleInput<LocaleUnion> | undefined) {
    if (value) void this.setLocale(value);
  }

  /**
   * Both tables of every locale, the same objects until one of them changes,
   * as `#shown` and `#latest` keep them. It reads every locale's state, so
   * whoever reads a table whole follows them all.
   */
  #assembled(): Assembled {
    const shown = this.#shown;
    const tables = [shown.tables, this.#latest].find((known) => known && this.#holds(known)) ?? this.#assemble();

    if (!this.#latest && this.#states.every((state) => state.held === state.written)) this.#latest = tables;

    return shown.tables = tables;
  }

  /** Whether each locale's state holds what `known` was assembled from. */
  #holds(known: Assembled): boolean {
    // A locale that got its state since holds nothing where a discarded
    // `fork()` wrote it, as nothing is known of it.
    return this.#states.every((state, position) => state.held === known.held[position]);
  }

  /** Both tables, assembled from what each locale's state holds. */
  #assemble(): Assembled {
    const held = this.#states.map((state) => state.held);
    // In the order their first tables landed: a locale a discarded `fork()`
    // wrote first has its state from then.
    const listed = this.#states
      .flatMap(({ locale, position }) => {
        const tables = held[position];

        return tables ? [{ locale, tables }] : [];
      })
      .sort((a, b) => a.tables.since - b.tables.since);
    const tableOf = (name: 'raw' | 'translations') => Object.fromEntries(listed.flatMap(({ locale, tables }) => (tables[name] === undefined ? [] : [[locale, tables[name]]])));

    return { held, raw: tableOf('raw'), translations: tableOf('translations') };
  }

  /** Whether a reaction made the instance: in async mode a `$derived` that did follows the deriveds it made, never the states. */
  #owned: boolean;

  #followed: Assembled = $derived.by(() => this.#assembled());

  /**
   * What `#assembled()` gives, through one derived for a reader that follows
   * it. No other read may take the derived: a server keeps the first value of
   * one created while a component renders, and before Svelte 5.52 of any. It
   * asks one state of each group instead of every locale's, and the one every
   * write replaces, as before Svelte 5.19.8 a `$derived` read outside an
   * effect is no tracked read, yet follows what it reads.
   */
  get #tables(): Assembled {
    if ($effect.tracking()) return this.#owned ? this.#assembled() : this.#followed;

    void this.#shown;

    return this.#latest && this.#showsWritten() ? this.#latest : this.#assembled();
  }

  /** Whether every locale shows what was last written to it. */
  #showsWritten(): boolean {
    for (const group of this.#groups) {
      const state: LocaleState | undefined = group.values().next().value;

      if (state && state.held !== state.written) return false;
    }

    return true;
  }

  /**
   * Writes the tables of each of `locales`, the only ones `tables` may
   * change from `shown`, the tables as the caller read them, and of each
   * locale that shares a table with one: a custom `preprocess` may hand back
   * one object for two locales, changed in place.
   */
  #write({ raw, translations }: Tables, shown: Assembled, locales: Config.Locale[]): void {
    const held = [...shown.held];
    const written = new Set<number>();
    const tables = new Set<Translations.Input>();
    const firsts = new Set<LocaleState>();
    const show = (state: LocaleState, next: LocaleTables | undefined) => {
      state.held = state.written = held[state.position] = next;
      written.add(state.position);
      this.#regroup(state, firsts);
    };

    locales.forEach((locale) => {
      const next = { raw: read<Translations.Input>(raw, locale), translations: read<Translations.Input>(translations, locale) };
      const replaced = read<Translations.Input>(shown.translations, locale);

      if (read(shown.raw, locale) === next.raw && replaced === next.translations) return;

      const state = this.#stateOf(locale);
      const known = state.held;
      const version = this.#version += 1;

      if (!known) this.#appeared = {};

      show(state, next.raw === undefined && next.translations === undefined ? undefined : { ...next, version, since: known?.since ?? version });

      [replaced, next.translations].forEach((table) => {
        if (table !== undefined) tables.add(table);
      });
    });

    if (!written.size) return;

    shown.held.forEach((kept, position) => {
      if (kept?.translations === undefined || written.has(position) || !tables.has(kept.translations)) return;

      show(this.#states[position], { raw: kept.raw, translations: kept.translations, version: this.#version += 1, since: kept.since });
    });

    // Both tables are what the states now hold, so the next read assembles
    // nothing while each state still holds what it holds here.
    const assembled = { held, raw, translations };

    this.#latest = shown === this.#latest ? assembled : undefined;
    this.#shown = { tables: assembled };
  }

  /** Puts a state just written in the group of the call's `firsts`, or in one of its own once it was written before. */
  #regroup(state: LocaleState, firsts: Set<LocaleState>): void {
    const known = state.group;

    if (known?.size === 1) return;

    known?.delete(state);
    state.group = known ? new Set() : firsts;
    state.group.add(state);
    this.#groups.add(state.group);
  }

  /**
   * The state of `locale`, made on its first write. An effect never follows a
   * state made while it runs, so one that wrote a locale first follows it
   * through what the instance was made with: each tracked read takes
   * `#tables` or `#bound`.
   */
  #stateOf(locale: Config.Locale): LocaleState {
    const known = this.#locales.get(locale);

    if (known) return known;

    const state = new LocaleState(locale, this.#states.length);

    this.#locales.set(locale, state);
    this.#states.push(state);

    return state;
  }

  /** What `locale` holds, read without the other locales' states. */
  #heldOf(locale: Config.Locale): LocaleTables | undefined {
    const state = this.#locales.get(locale);

    if (!state) void this.#appeared;

    return state?.held;
  }

  get #rawTranslations(): Translations.SerializedTranslations {
    return this.#tables.raw;
  }

  get #translations(): Translations.SerializedTranslations {
    return this.#tables.translations;
  }

  get translations(): Translations.SerializedTranslations {
    return this.#translations;
  }

  get rawTranslations(): Translations.SerializedTranslations {
    return this.#rawTranslations;
  }

  loading: boolean = $derived(this.#pending.size > 0);

  locales: Config.LocaleInput<LocaleUnion>[] = $derived.by(() => {
    if (!this.#config) return [];

    // Loader locales are sanitized once, when the config resolves them, and
    // table locales once, when their data arrives; a custom `sanitizeLocales`
    // need not be idempotent.
    return this.#served();
  });

  // Svelte memoizes a server `$derived` only when it is created during a
  // render, which an instance is not, so `locales` is not memoized there.
  #loaderLocales: { loaders: readonly Loader.Resolved[]; locales: Config.Locale[] } = { loaders: noLoaders, locales: [] };

  /**
   * The locales the config and the tables serve, as a fresh array. The
   * loaders' are read once per loader list, the tables' on every call: a
   * navigation to new params replaces the tables, so a memo keyed by them
   * would miss on each one, adding a lookup and an entry per navigation,
   * held until a later collection.
   */
  #served(): Config.Locale[] {
    if (!this.#config) return [];

    const { loaders = noLoaders } = this.#config;

    if (this.#loaderLocales.loaders !== loaders) this.#loaderLocales = { loaders, locales: servedLocales(loaders, {}) };

    return unique([...this.#loaderLocales.locales, ...Object.keys(this.#translations)]);
  }

  initialized: boolean = $derived(
    this.#locale !== undefined && this.#route !== undefined && Object.keys(this.#translations).length > 0,
  );

  /**
   * `t` for the active locale, and nothing while none is active: the same
   * until the config, the locale or a table it reads changes, the active
   * locale's or a fallback's. A write to another locale leaves it alone: a
   * batch that wrote one would otherwise hold back every later batch that
   * awaits `t`.
   */
  #bound: Translations.TranslationFunction<ParserParams, ParserOutput, TranslationSchema> | undefined = $derived.by(() => {
    const locale = this.#locale;

    return locale === undefined ? undefined : this.#boundTo(locale);
  });

  /** The `t` last derived for `locale`, while the config and each table it reads are those it was derived from, and otherwise a new one. */
  #boundTo(locale: Config.Locale): Translations.TranslationFunction<ParserParams, ParserOutput, TranslationSchema> {
    const config = this.#config;
    // Kept on the locale's tables, of which a view of a `fork()` that wrote
    // them has its own, so one that is discarded leaves this `t` in place.
    // One that wrote only a fallback's keeps its `t` here too: what already
    // follows `t` keeps its own, while a read nothing follows and an effect
    // created since get a new one, from the same tables, until a write `t`
    // reads gives both the same.
    const keeper = this.#heldOf(locale) ?? this.#tableless;
    const { fallbacks } = this.#fallbacksIn(config, locale);
    const known = keeper.t;

    if (known && known.config === config && known.locale === locale && this.#unchanged(fallbacks, known.shown)) return known.t;

    keeper.t = { config, locale, shown: fallbacks.map((source) => this.#heldOf(source)?.version), t: (key, ...params) => {
      if ($effect.tracking()) void ((!this.#owned && this.#bound) || this.#tables);

      return this.#translate(this.#locale, key, params);
    } };

    return keeper.t.t;
  }

  /** Whether each of `locales` shows the tables of its version in `shown`. */
  #unchanged(locales: readonly Config.Locale[], shown: (number | undefined)[]): boolean {
    if (locales.length !== shown.length) return false;

    for (let position = 0; position < locales.length; position += 1) {
      if (this.#heldOf(locales[position])?.version !== shown[position]) return false;
    }

    return true;
  }

  /**
   * `l`, and `t` while no locale is active: the same until the config or any
   * table changes. A tracked read follows every locale's state, as only
   * those tell a `fork()` that commits after a later write. Any other read
   * follows the one state every write replaces, so it costs the same however
   * many locales are held, and learns of such a commit from the next read
   * that assembles the tables.
   */
  #unbound(): Unbound {
    const config = this.#config;
    const tables = $effect.tracking() ? this.#tables : this.#shown.tables;
    const known = tables.unbound;

    if (known && known.config === config) return known;

    return tables.unbound = {
      config,
      t: (key, ...params) => this.#translate(this.#locale, key, params),
      l: (locale, key, ...params) => {
        const [sanitizedLocale = locale] = this.#sanitize(locale);

        if ($effect.tracking()) void this.#tables;

        return this.#translate(sanitizedLocale, key, params);
      },
    };
  }

  /**
   * Translates `key` for the active locale. Reactive on two levels: the
   * returned function reads the tables at CALL time, so a destructured `t`
   * keeps translating against live state, and its identity is refreshed
   * whenever the config, the locale or a table it reads changes — the active
   * locale's and its fallbacks', or any while no locale is active — so merely
   * holding the reference is tracked too.
   */
  get t(): Translations.TranslationFunction<ParserParams, ParserOutput, TranslationSchema> {
    if ($effect.tracking()) return this.#bound ?? this.#unbound().t;

    // A read nothing follows takes no derived, as `#tables` says.
    const locale = this.#locale;

    return locale === undefined ? this.#unbound().t : this.#boundTo(locale);
  }

  set t(value: Translations.TranslationFunction<ParserParams, ParserOutput, TranslationSchema>) {
    this.#replace('t', value);
  }

  /**
   * Like `t`, for an explicit locale. Its identity is refreshed whenever the
   * config or any table changes.
   */
  get l(): Translations.LocalTranslationFunction<ParserParams, ParserOutput, TranslationSchema, LocaleUnion> {
    return this.#unbound().l;
  }

  set l(value: Translations.LocalTranslationFunction<ParserParams, ParserOutput, TranslationSchema, LocaleUnion>) {
    this.#replace('l', value);
  }

  /** Puts a member an extension assigns on the instance itself, in place of the one the class derives. */
  #replace(name: 't' | 'l', value: unknown): void {
    Object.defineProperty(this, name, { value, writable: true, enumerable: true, configurable: true });
  }

  /**
   * The locales a key missing from `locale` is read in, in order and without
   * `locale` itself, each as `sanitizeLocales` spells it. Without `locale`,
   * those of the active one. Empty when the config states no `fallbackLocale`
   * or lists none for `locale` but itself, or there is no locale to read.
   */
  fallbackLocales = (locale?: Config.LocaleInput<LocaleUnion>): Config.LocaleInput<LocaleUnion>[] => {
    const [target = locale] = locale === undefined ? [this.#locale] : this.#sanitize(locale);

    return target ? [...this.#fallbacks(target)] : [];
  };

  // -- configuration ----------------------------------------------------------

  /** Applies a config and returns the `initLocale` load. The public entry is `loadConfig`. */
  #configLoader(config: Config.T<ParserParams, ParserOutput>): Promise<void> {
    if (!config) {
      logger.error('No config provided!');
      return Promise.resolve();
    }

    // `extensions` is a construction-time directive, not configuration state —
    // it is consumed by the constructor and must not land in `#config`.
    const { initLocale, defaultLocale, fallbackLocale, translations, log, extensions, ...rest } = config;

    if (log) setLogger(loggerFactory(log));

    reportInitLocale(config);

    const sanitize = sanitizerFactory(rest.sanitizeLocales);

    const [sanitizedInitLocale] = sanitize(initLocale);
    const sanitizedDefaultLocale = sanitizeSelection(defaultLocale, sanitize);
    const sanitizedFallbackLocale = sanitizeSelection(fallbackLocale, sanitize, true);

    const loaders = cachedBy(resolveLoaders(rest.loaders, rest.sanitizeLocales), rest.cache);

    logger.debug('Setting config.');

    this.#config = {
      initLocale: sanitizedInitLocale,
      ...(sanitizedDefaultLocale !== undefined && { defaultLocale: sanitizedDefaultLocale }),
      fallbackLocale: sanitizedFallbackLocale,
      translations,
      ...rest,
      loaders,
    };

    const windowed = new Set<Config.Locale>();

    // Report-only: the loader still runs, but `.` is the dot-notation
    // separator, so a dotted namespace collides with the flattened one.
    // `String` rather than a template literal — interpolating a Symbol throws,
    // and a config-time report must not abort the rest of the config load.
    loaders.forEach(({ namespace, locale, cache }) => {
      if (typeof cache === 'number') windowed.add(locale);

      const name = namespace == null ? '' : String(namespace);

      if (name.includes('.')) {
        logger.error(`Invalid '${name}' loader namespace. It shouldn't include the '.' character.`);
      }
    });

    windowedLocales.set(loaders, windowed);

    // A reconfiguration can swap loaders or cache policy — bookkeeping from
    // the previous config must not suppress the new loaders.
    this.invalidate();
    this.#handOnDeliveries(loaders);

    if (translations) this.addTranslations(translations);

    return sanitizedInitLocale ? this.loadTranslations(initLocale!) : Promise.resolve();
  }

  /**
   * Public entry for (re)configuration. It returns the promise of the
   * `initLocale` load, which reports its own failure; a config that fails to
   * apply is reported here. Either way the promise is marked handled, so a
   * fire-and-forget call cannot become an unhandled rejection; an awaiting
   * caller still receives it.
   */
  loadConfig = (config: Config.T<ParserParams, ParserOutput>): Promise<void> => untrack(() => {
    if (this.#inert('loadConfig')) return Promise.resolve();

    // Not async: the `initLocale` load's own promise is returned as it is, and
    // a config that throws is caught here instead of escaping the constructor.
    try {
      return this.#configLoader(config);
    } catch (error) {
      logError('Failed to load the i18n config.', error);

      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- passed on as thrown
      const promise = Promise.reject(error);
      promise.catch(() => undefined);

      return promise;
    }
  });

  // -- loading ----------------------------------------------------------------

  // The loading calls — these, `loadNamespace()` and `loadConfig()` — and
  // `addTranslations()` and `hydrate()` read the state they write, untracked:
  // called from an effect, they must not make it depend on that state, or the
  // effect runs them again whenever a later call, a load or an undo changes it.

  setLocale = (locale?: Config.LocaleInput<LocaleUnion>): Promise<void> => untrack(() => {
    if (!locale || this.#inert('setLocale') || this.#unserved(locale)) return Promise.resolve();

    const call = this.#ask({ locale, route: this.#route });

    if (locale !== this.#requestedLocale) {
      logger.debug(`Setting '${locale}' locale.`);

      this.#requestedLocale = locale;
    }

    // Delegated even for a repeated value — the caller awaits "this locale is
    // loaded", which may mean joining a load already in flight.
    return this.#stand(call, this.#route !== undefined ? this.#load(locale, this.#route, call) : Promise.resolve());
  });

  /**
   * With `{ preloaded }`, the token of a `preload()` for the requested locale
   * and this route, it shows what that preload fetched — see
   * `loadTranslations()`.
   */
  setRoute = (input: string, options?: { preloaded?: Loader.Preloaded | undefined }): Promise<void> => untrack(() => {
    if (this.#inert('setRoute')) return Promise.resolve();

    const route = withoutBasePath(input, this.#config?.basePath);
    const call = this.#ask({ locale: this.#requestedLocale, route });

    if (route !== this.#route) {
      logger.debug(`Setting '${route}' route.`);

      this.#route = route;
    }

    return this.#stand(call, this.#requestedLocale !== undefined ? this.#load(this.#requestedLocale, route, call, undefined, options?.preloaded) : Promise.resolve());
  });

  /**
   * `{ activate: false }` only fills the tables: it leaves the requested
   * locale, the route and `locale` untouched and does not count towards
   * `loading` — what is rendered does not change: data of a loader whose route
   * params differ from the ones the current route asks for is kept aside, the
   * latest per loader, and the activating trigger that asks for them applies
   * it. It
   * leaves `cache` expiry to the next activating trigger. A loader's
   * `redirect()` or `error()` below 500 rejects it all the same.
   *
   * `{ preloaded }` hands an activating call the token of a `preload()` for
   * the same locale and route. The call then evaluates no `cache` window — the
   * preload did — and shows what the preload fetched instead of fetching it
   * again, at once when nothing else is left to fetch, and otherwise with the
   * rest, in one go. It fetches what the preload did not deliver, and what it
   * delivered to a loader that shows something else since — a seed or
   * another delivery replaced what it showed — wherever the call has that
   * loader to load anyway (one with `cache: false`, or one whose record an
   * expiry dropped, say). A token serves one call: the first activating call
   * that reads it spends it, whether or not it serves that call, even with
   * nothing left to fetch; a call left without a locale to show — handed an
   * empty one or one nothing serves, say — reads none. Another instance's,
   * one of another locale or route, one spent already and one older than a
   * `loadConfig()` or an `invalidate()` are ignored, as is any with
   * `{ activate: false }`, which leaves it unspent. A window a later request
   * found elapsed does not void it: the preload judged the window at its own
   * request.
   */
  loadTranslations = (
    locale: Config.LocaleInput<LocaleUnion>,
    route?: string,
    { activate = true, preloaded }: { activate?: boolean; preloaded?: Loader.Preloaded | undefined } = {},
  ): Promise<void> => untrack(() => {
    if (!locale || this.#inert('loadTranslations') || this.#unserved(locale)) return Promise.resolve();

    const target = route === undefined ? this.#route ?? '' : withoutBasePath(route, this.#config?.basePath);

    if (!activate) return this.#load(locale, target);

    const call = this.#ask({ locale, route: target });

    this.#requestedLocale = locale;
    this.#route = target;

    return this.#stand(call, this.#load(locale, target, call, undefined, preloaded));
  });

  /**
   * A request for `locale` on `route` (the current route by default) that
   * shows nothing new by itself: what a router's `load` runs ahead of a
   * navigation, a hover's included. Like an activating call it evaluates the
   * `cache` window, ends the pass a hand-off serves, and runs a loader with
   * `cache: false` — sharing a fetch of it for the same params and route
   * already in flight. Like `{ activate: false }` it writes neither the locale
   * nor the route and does not count towards `loading`, and it replaces nothing
   * a loader shows: what it fetched fills a loader that shows nothing yet, and
   * the rest is kept aside, what a loader with `cache: false` fetched on the
   * token alone. It resolves to a token for the next activating call of
   * that locale and route, which shows what it fetched (see
   * `loadTranslations()`), and to `undefined` once the instance was destroyed
   * or when nothing serves the locale. A loader's `redirect()` or `error()`
   * below 500, and whatever a `required` loader throws, rejects it, unless it
   * shares its load with an activating call,
   * whose outcome it then gets; one nobody awaits never becomes an unhandled
   * rejection.
   */
  preload = (locale: Config.LocaleInput<LocaleUnion>, route?: string): Promise<Loader.Preloaded | undefined> => this.#preload(locale, route);

  readonly #ownPreload = this.preload;

  #preload = (locale: Config.LocaleInput<LocaleUnion>, route?: string, carried?: Carried): Promise<Loader.Preloaded | undefined> => untrack(() => {
    const resolved = !locale || this.#inert('preload') || this.#unserved(locale) ? undefined : this.#resolveLocale(locale);

    if (!resolved) return Promise.resolve(undefined);

    const target = route === undefined ? this.#route ?? '' : withoutBasePath(route, this.#config?.basePath);

    this.#invalidateExpired(resolved, ...this.#fallbacks(resolved));
    this.#handedOff.clear();

    const config = this.#config;
    const epoch = this.#epoch;
    const matching = this.#matchLoaders(resolved, target);
    const key = this.#inflightKey(resolved, target, matching);
    const requests = this.#unloaded(matching);
    const fresh = requests.filter(({ loader }) => loader.cache === false);
    const fetching = new Set(fresh.flatMap((request) => this.#fetchOf(request, target) ?? []));
    const isFresh = ({ request }: Fetch) => fresh.some(({ loader, signature }) => request.loader === loader && request.signature === signature);

    const earlier = Array.from(this.#inflight).filter(({ fetches }) => fetches.some((fetch) => fetch.route !== target && isFresh(fetch)));

    // A fetch of a loader with `cache: false` that delivered before the request
    // is no answer to it, so a load that holds one is not joined.
    const joinable = requests.length ? this.#joinable(key, requests) : undefined;
    const joined = joinable?.fetches.filter(isFresh).every((fetch) => this.#fetchOf(fetch.request, fetch.route) === fetch) ? joinable : undefined;
    const started = joined || !requests.length ? undefined : this.#start(resolved, target, key, requests, [], [], carried);

    if (started) started.uncommitted = true;

    const entry = joined ?? started;
    const fetches = entry?.fetches ?? [];

    const preloaded = (entry?.promise ?? Promise.resolve()).then(() => Promise.all(fetches.map(({ outcome }) => outcome))).then((fetched) => {
      if (this.#destroyed) return undefined;

      const answers = requests.flatMap(({ loader, signature }): Answer[] => {
        const index = fetches.findIndex(({ request }) => request.loader === loader && request.signature === signature);
        const [delivery] = fetched[index]?.deliveries ?? [];
        const shared = loader.cache === false && (joined !== undefined || fetching.has(fetches[index]));

        return delivery ? [{ delivery, shown: this.#deliveries.get(loader), shared }] : [];
      });

      const token = Object.freeze(Object.create(null) as Loader.Preloaded);

      this.#preloads.set(token, { config, epoch, locale: resolved, route: target, answers, earlier: earlier.filter((load) => this.#inflight.has(load)) });

      return token;
    });

    preloaded.catch(() => undefined);

    return preloaded;
  });

  /**
   * Loads one namespace for the active locale (or `locale`), whatever the
   * routes of its loaders say — for what an interaction needs rather than a
   * route: a modal, a panel, an editor. Warm, like `{ activate: false }`: it
   * changes neither the locale nor `loading`, and it leaves `cache` expiry to
   * the next activating trigger. It honours the load records, so calling it
   * on every interaction fetches once — a loader with `cache: false` runs each
   * time on its routes — and what it loads stays loaded across routes. A
   * loader's `redirect()` or `error()` below 500 rejects it.
   */
  loadNamespace = (namespace: Loader.Key, locale?: Config.LocaleInput<LocaleUnion>): Promise<void> => untrack(() => {
    if (this.#inert('loadNamespace')) return Promise.resolve();

    const target = locale ?? this.#locale;

    if (!target) return Promise.resolve();

    return this.#load(target, this.#route ?? '', undefined, namespace);
  });

  /**
   * Marks loaded translations stale — for one locale or all of them, and for
   * one namespace or all of them. Loaders run again on the NEXT load trigger;
   * the call itself starts no load and keeps the currently displayed
   * translations in place. A loader still in flight for what was invalidated
   * is severed: its load settles, but what it returns or throws is discarded —
   * it predates the invalidation — and an activating trigger fetches it again,
   * once, before its locale activates. It leaves it to the next trigger when
   * another loader of its load threw SvelteKit's control flow that still
   * counts, which rejects the trigger, and when the refetch is severed too. A
   * namespace invalidation leaves the locale's `cache` window where it was.
   */
  invalidate = (locale?: Config.LocaleInput<LocaleUnion>, namespace?: Loader.Key): void => {
    if (this.#inert('invalidate')) return;

    const [sanitized] = locale === undefined ? [] : this.#sanitize(locale);

    if (locale !== undefined && sanitized === undefined) return;

    this.#invalidate(sanitized, namespace);
  };

  addTranslations = (translations?: Translations.SerializedTranslations): void => untrack(() => {
    if (this.#inert('addTranslations')) return;

    this.#addTranslations(translations);
  });

  /**
   * Drops the bookkeeping `invalidate()` names and severs its loaders in
   * flight. `config.cache` covers no loader with a `cache` of its own, so the
   * expiry of a locale leaves those alone, and the plain hand-off's record of
   * a namespace only they load.
   */
  #invalidate(sanitized: Config.Locale | undefined, namespace?: Loader.Key, { expiry = false } = {}): void {
    if (!expiry) this.#epoch += 1;

    const locales = sanitized === undefined ? Object.keys(this.#namespaceRecords) : [sanitized];

    locales.forEach((recorded) => {
      const kept = expiry ? this.#ownWindowed(recorded) : undefined;

      if (namespace === undefined && !kept?.size) delete this.#namespaceRecords[recorded];
      else {
        this.#namespaceRecords[recorded] = (read<Loader.Key[]>(this.#namespaceRecords, recorded) || [])
          .filter((name) => (kept ? kept.has(name) : name !== namespace));
      }
    });

    if (namespace === undefined) {
      if (sanitized === undefined) this.#loadedAt = Object.create(null);
      else delete this.#loadedAt[sanitized];
    }

    this.#forget((loader) => !(expiry && loader.cache !== undefined)
      && (sanitized === undefined || loader.locale === sanitized)
      && (namespace === undefined || loader.namespace === namespace));
  }

  /**
   * The namespaces of `locale` only loaders with a `cache` of their own load,
   * one of them a number: the expiry of the locale leaves those alone.
   * Linear in the loaders, and none read when no loader of the locale has a
   * window of its own: a filter per namespace would be quadratic.
   */
  #ownWindowed(locale: Config.Locale): Set<Loader.Key> {
    const { loaders = noLoaders } = this.#config ?? {};
    const windowed = new Set<Loader.Key>();

    if (!windowedLocales.get(loaders)?.has(locale)) return windowed;

    loaders.forEach(({ locale: own, namespace, cache }) => {
      if (own === locale && typeof cache === 'number') windowed.add(namespace);
    });

    loaders.forEach(({ locale: own, namespace, cache }) => {
      if (own === locale && cache === undefined) windowed.delete(namespace);
    });

    return windowed;
  }

  /**
   * Ends the `cache` windows of loaders that have one of their own, as the
   * expiry of a locale ends the others', all in one pass.
   */
  #expire(expired: Set<Loader.Resolved>): void {
    const names = new Map<Config.Locale, Set<Loader.Key>>();

    expired.forEach(({ locale, namespace }) => {
      logger.debug(`'${String(namespace)}' translations of '${locale}' expired. Its loader will run again.`);

      const dropped = names.get(locale);

      if (dropped) dropped.add(namespace);
      else names.set(locale, new Set([namespace]));
    });

    names.forEach((dropped, locale) => {
      this.#namespaceRecords[locale] = (read<Loader.Key[]>(this.#namespaceRecords, locale) || []).filter((name) => !dropped.has(name));
    });
    this.#forget((loader) => expired.has(loader));
  }

  /** Drops what is kept of the loaders `covers` names and severs them in flight. */
  #forget(covers: (loader: Loader.Resolved) => boolean): void {
    [this.#loaderRecords, this.#handedOff, this.#parked, this.#loaderLoadedAt].forEach((kept: Map<Loader.Resolved, unknown> | undefined) => {
      kept?.forEach((_, loader) => {
        if (covers(loader)) kept.delete(loader);
      });
    });

    // Applying their pre-invalidation data would resurrect the bookkeeping
    // dropped above, permanently suppressing the promised refetch.
    this.#sever(covers);
  }

  /**
   * Restores the state `snapshot({ records: true })` captured on another
   * instance: its data, its load records, the active locale and the route.
   * A loader named by a record does not run again for the same params — one
   * with `cache: false` only for the pass the envelope arrived with; data no
   * record names is displayed but keeps no loader from running. An envelope
   * without `records` is a plain hand-off instead: every namespace its data
   * names keeps its loaders without params from running, and holds one with
   * `cache: false` back for that pass. Nothing
   * happens for `undefined`, so a load whose server half sent nothing can call
   * it unconditionally.
   */
  hydrate = (envelope?: Snapshot.Envelope): void => untrack(() => {
    if (!envelope || this.#inert('hydrate')) return;

    // Typically `initLocale`: the constructor started its load before the
    // records could keep the loaders from running.
    if (this.#inflight.size) logger.warn('Hydrating after a load started: its loaders ran regardless of the hand-off.');

    const { translations = {}, records, seeds = {}, locale, route } = envelope;

    if (records) this.#hydrateRecords(translations, records, seeds);
    else this.#hydratePlain(translations);

    this.#handOffPass = { locale, route };

    // A hand-off stands: no call before it is put back.
    this.#calls = [];

    if (route !== undefined) this.#route = route;

    if (locale !== undefined) {
      this.#requestedLocale = locale;
      this.#locale = locale;
    }

    const resolved = this.#resolveLocale(locale);

    if (resolved !== undefined && route !== undefined) this.#want(this.#matchLoaders(resolved, route));
  });

  /**
   * Serializes what this instance holds for the active locale and the fallback
   * locale. The result is shaped like `config.translations`, and a client
   * hands it over with `hydrate({ translations })`: a plain hand-off, whose
   * namespace records keep the matching loaders without params from fetching
   * it again and hold one with `cache: false` back for that pass. Passed to
   * `addTranslations()` or assigned to `config.translations` it only seeds,
   * and every loader runs again.
   * A namespace plain data cannot hand over is left out, for the client to
   * load: one fed by several loaders, whose record would suppress a part the
   * payload lacks; one whose loader's routes can capture params, whose data a
   * plain hand-off keeps as data no loader delivered, so the next params could
   * not replace it; and one none of whose loaders delivered here and no
   * hand-off named, whose seeded data would keep the client's loaders from
   * ever running.
   * A literal `__proto__` key is left out too, and with records its
   * namespace's loaders are, and a namespace whose loader captures params,
   * without them a namespace a loader serves, so the client loads it whole: the serializer SvelteKit hands load data to refuses an
   * object that carries one. A locale
   * named `__proto__` is left out altogether.
   *
   * `{ records: true }` returns an envelope for `hydrate()` instead: the same
   * data, the loaders that delivered it, the active locale and the route. The
   * records name each loader, so a namespace fed by several loaders is handed
   * over too, and so is one a loader delivered for route params while its
   * record says so — not a namespace with both, whose data the client could
   * not split between them. What was seeded into the namespace of a recorded
   * loader, or of one whose routes capture params, travels apart as `seeds`,
   * so it outlives the loader's next fetch there, and reaches the client
   * where the namespace is left out.
   */
  snapshot = ((options?: { records?: boolean }) => {
    const withRecords = options?.records === true;

    const { loaders = [] } = this.#config ?? {};

    // All are held sanitized, the way the loaders key their data.
    const locales = this.#locale ? [this.#locale, ...this.#fallbacks(this.#locale)] : listedForAll(this.#config?.fallbackLocale);

    const omitted = new Map(locales.map((locale) => [locale, this.#unsnapshottable(locale, withRecords)]));

    const isOmitted = (locale: Config.Locale, key: string) => (omitted.get(locale) ?? []).some(
      (namespace) => isNamespaceKey(key, namespace),
    );

    // The top-level keys each locale lost a literal `__proto__` key under: a
    // record of their namespace would suppress the part the payload lacks.
    const stripped = new Map<Config.Locale, string[]>();

    const raw = this.#rawTranslations;

    const translations = locales.reduce<Translations.SerializedTranslations>((acc, locale) => {
      const data = read(raw, locale);

      if (!data) return acc;

      if (locale === '__proto__') {
        logger.warn('Leaving the \'__proto__\' locale out of the snapshot: load data cannot carry it.');

        return acc;
      }

      const handable = Object.fromEntries(
        Object.entries(data).filter(([key]) => !isOmitted(locale, key)),
      );

      const relevant = omitProtoKeys(handable);

      let kept = relevant;

      if (relevant !== handable) {
        logger.warn(`Leaving a '__proto__' key of locale '${locale}' out of the snapshot: load data cannot carry it.`);

        const lost = Object.keys(handable).filter((key) => !hasOwn(relevant, key) || !Object.is(relevant[key], handable[key]));

        stripped.set(locale, lost);

        // The namespace goes without its record, whole: data plain or unrecorded
        // is kept on the client as data no loader delivered, which a plain
        // hand-off marks loaded and new params could not replace. It goes for
        // the client to load instead — with records, only where params can
        // change. One no loader serves keeps the rest.
        const served = loaders
          .filter((loader) => loader.locale === locale && (!withRecords || capturesParams(loader.routes)))
          .filter((loader) => lost.some((key) => isNamespaceKey(key, loader.namespace)))
          .map(({ namespace }) => namespace);

        kept = Object.fromEntries(Object.entries(relevant).filter(([key]) => !served.some((namespace) => isNamespaceKey(key, namespace))));
      }

      // An empty entry would still stamp the locale's freshness on the client,
      // starting its `cache` window on data it never received.
      if (!Object.keys(kept).length) return acc;

      return { ...acc, [locale]: kept };
    }, {});

    if (!withRecords) return translations;

    // A loader without an id cannot be named off-process: its data travels as
    // data alone, and the client runs it again.
    const records = loaders.flatMap((loader): Snapshot.LoadRecord[] => {
      const { id, locale, namespace } = loader;
      const signature = this.#loaderRecords.get(loader);

      if (id === null || signature === undefined || !omitted.has(locale) || locale === '__proto__' || isOmitted(locale, namespace)) return [];

      if ((stripped.get(locale) ?? []).some((key) => isNamespaceKey(key, namespace))) return [];

      return [signature ? { id, signature } : { id }];
    });

    // The client takes a recorded namespace whole as its loader's delivery,
    // and loads one left out where params can change itself, so what was
    // seeded into either travels apart: the seed has to outlive the delivery
    // the next fetch replaces there as it does here.
    const recorded = new Set(records.map(({ id }) => id));

    const seeds = omitProtoKeys(this.#externalOf(loaders.filter(
      ({ id, locale, routes }) => omitted.has(locale) && locale !== '__proto__' && (capturesParams(routes) || (id !== null && recorded.has(id))),
    ))) as Translations.SerializedTranslations;

    return {
      translations,
      records,
      ...(Object.keys(seeds).length ? { seeds } : {}),
      ...(this.#locale === undefined ? {} : { locale: this.#locale }),
      ...(this.#route === undefined ? {} : { route: this.#route }),
    };
  }) as {
    (options?: { records?: false }): Translations.SerializedTranslations;
    (options: { records: true }): Snapshot.Envelope;
    (options?: { records?: boolean }): Translations.SerializedTranslations | Snapshot.Envelope;
  };

  /**
   * Detaches the instance from its loading lifecycle: in-flight loads settle
   * with whatever their loaders return or throw discarded, `loading` drops to
   * `false`, and every further load or mutation call is ignored with a warning.
   * Reads (`t`, `l`, `locale`, `translations`, `snapshot`) keep working, so a
   * component still tearing down renders its last state instead of breaking.
   * Idempotent.
   */
  destroy = (): void => {
    if (this.#destroyed) return;

    logger.debug('Destroying the i18n instance.');

    this.#destroyed = true;

    // Severed rather than awaited: a settled load then applies nothing.
    this.#sever(() => true);
    this.#pending = new Set();
  };

  // -- internals --------------------------------------------------------------

  #translate(locale: Config.Locale | undefined, key: string, params: Parser.Params): Translations.Translated<ParserOutput> {
    const config = this.#config;
    const fallbackLocale = config?.fallbackLocale;
    const table = locale ? this.#heldOf(locale)?.translations : undefined;

    if (!locale || !key) return translate<ParserParams, ParserOutput>(config, locale, key, params, table, undefined);

    const text = read(table, key);

    // A hit reads no other locale's state.
    if (text !== undefined) return interpolate<ParserParams, ParserOutput>(config, locale, key, params, text);

    const fallbackTable = typeof fallbackLocale === 'object'
      ? this.#fallbackTable(config, locale, key)
      : fallbackLocale && fallbackLocale !== locale ? this.#heldOf(fallbackLocale)?.translations : undefined;

    // `table` lacks the key, so `translate` gets none to read it in again.
    return translate<ParserParams, ParserOutput>(config, locale, key, params, undefined, fallbackTable);
  }

  // The table of the first locale a map lists for `locale` that holds `key`,
  // or else of the first it lists. A miss is logged here, where the list is,
  // and not again by `translate`.
  #fallbackTable(config: HeldConfig<ParserParams, ParserOutput> | undefined, locale: Config.Locale, key: string): Translations.Input | undefined {
    const known = this.#fallbacksIn(config, locale);
    const { fallbacks } = known;

    if (!fallbacks.length) {
      logger.debug(`No translation provided for '${key}' key in locale '${locale}'.`);

      return undefined;
    }

    // Quoted on the first line that names the list, and kept with it.
    const listed = known.listed ??= `'${fallbacks.join('\', \'')}'`;

    logger.debug(`No translation provided for '${key}' key in locale '${locale}'. Trying ${listed}.`);

    let first: Translations.Input | undefined;

    for (let position = 0; position < fallbacks.length; position += 1) {
      const table = this.#heldOf(fallbacks[position])?.translations;

      if (read(table, key) !== undefined) return table;
      if (!position) first = table;
    }

    logger.debug(`No translation provided for '${key}' key in the fallback of '${locale}': ${listed}.`);

    return first;
  }

  // The last list read, and its names once a log line quoted them: a locale
  // is visitor input, so one list is kept, not one per locale.
  #fallbacksOf: FallbackList | undefined;

  #fallbacksIn(config: HeldConfig<ParserParams, ParserOutput> | undefined, locale: Config.Locale): FallbackList {
    const known = this.#fallbacksOf;

    if (known && known.config === config && known.locale === locale) return known;

    return this.#fallbacksOf = { config, locale, fallbacks: fallbackLocalesOf(config?.fallbackLocale, locale) };
  }

  /** The locales a key missing from `locale` is read in, in order. */
  #fallbacks(locale: Config.Locale): Config.Locale[] {
    return this.#fallbacksIn(this.#config, locale).fallbacks;
  }

  /**
   * The fetches of `requests` from `route`, WITHOUT applying their data: each
   * joins the one in flight for the same loader, params and route, and `run`
   * starts the rest. Those are registered before `run` calls any loader, so a
   * loader that starts a load of its own route joins its own fetch instead of
   * running again. A fetch that delivered stays in the table until a load
   * waiting on it has applied or parked the delivery; any other, and one of a
   * loader with `cache: false`, leaves it with its outcome, so the next load
   * runs the loader again. What `carried` holds is the outcome of its fetch in
   * place of a run. The `cache` expiry is evaluated by load triggers, not here.
   */
  #fetch(requests: LoadRequest[], route: string, carried?: Carried): { fetches: Fetch[]; run: () => void } {
    const started: Array<{ fetch: Fetch; outcome: { resolve: (fetched: Fetched) => void; reject: (reason: unknown) => void } }> = [];

    const fetches = requests.map((request) => {
      const shared = this.#fetchOf(request, route);

      if (shared) return shared;

      let outcome!: { resolve: (fetched: Fetched) => void; reject: (reason: unknown) => void };

      const fetch: Fetch = { request, route, outcome: new Promise<Fetched>((resolve, reject) => { outcome = { resolve, reject }; }), asked: this.#asking };

      const ofLoader = this.#fetches.get(request.loader) ?? new Map<string, Fetch[]>();

      this.#fetches.set(request.loader, ofLoader.set(route, [...ofLoader.get(route) ?? [], fetch]));
      started.push({ fetch, outcome });

      return fetch;
    });

    const run = () => {
      if (started.length) logger.debug('Fetching translations...');

      started.forEach(({ fetch, outcome }) => {
        const release = (fetched?: Fetched) => {
          if (!fetched?.deliveries.length || fetch.request.loader.cache === false) this.#dropFetch(fetch);
        };

        const data = carried?.(fetch.request);
        const { loader, signature } = fetch.request;

        const fetching = data === undefined
          ? fetchTranslation(fetch.request, route)
          : Promise.resolve<Fetched>({ deliveries: [{ loader, signature, data, asked: 0 }], controlFlow: [] });

        fetching.then((fetched) => {
          release(fetched);
          outcome.resolve(fetched);
        }, (reason: unknown) => {
          release();
          outcome.reject(reason);
        });
      });
    };

    return { fetches, run };
  }

  /**
   * Reads off a page's snapshot what a loader that never expires delivered
   * for the same params, where the snapshot can tell it: from a namespace no
   * other loader fills and nothing was seeded into.
   */
  #carriedBy({ translations, records = [], seeds = {} }: Snapshot.Envelope): Carried {
    const signatures = new Map(records.map(({ id, signature = '' }) => [id, signature]));
    const fallbackCache = this.#cacheValue();
    const sources = new Map<Config.Locale, Map<string, number>>();

    (this.#config?.loaders ?? noLoaders).forEach(({ locale, namespace }) => {
      const ofLocale = sources.get(locale) ?? new Map<string, number>();

      sources.set(locale, ofLocale.set(String(namespace), (ofLocale.get(String(namespace)) ?? 0) + 1));
    });

    return ({ loader: { id, locale, namespace, cache = fallbackCache }, signature }) => {
      if (id === null || signatures.get(id) !== signature || cache !== Number.POSITIVE_INFINITY) return undefined;
      if (sources.get(locale)?.get(String(namespace)) !== 1 || hasOwn(read(seeds, locale) ?? {}, namespace)) return undefined;

      return read(read(translations, locale), namespace);
    };
  }

  /** The fetch in flight that answers `request` from `route`. */
  #fetchOf({ loader, signature }: LoadRequest, route: string): Fetch | undefined {
    return this.#fetches.get(loader)?.get(route)?.find((fetch) => fetch.request.signature === signature);
  }

  /** Takes `fetch` out of the table, and no later fetch that took its place. */
  #dropFetch(fetch: Fetch): void {
    const { request: { loader }, route } = fetch;
    const ofLoader = this.#fetches.get(loader);
    const ofRoute = ofLoader?.get(route)?.filter((held) => held !== fetch);

    if (!ofLoader || !ofRoute) return;

    if (ofRoute.length) ofLoader.set(route, ofRoute);
    else ofLoader.delete(route);

    if (!ofLoader.size) this.#fetches.delete(loader);
  }

  /**
   * Gives each delivery of the previous config to the loader of the new one
   * with the same id, or else to the one loader that runs the same function
   * for the same locale and namespace when no other delivery came from that
   * function there: a `{ ...config, … }` hands its loaders over as they were,
   * whatever became of their routes. Its params can then still replace it.
   * What no loader can take over is kept as data supplied without a loader, so
   * a namespace rebuilt later keeps it rather than losing it.
   */
  #handOnDeliveries(loaders: Loader.Resolved[]): void {
    const byId = new Map(loaders.flatMap((loader) => (loader.id === null ? [] : [[loader.id, loader] as const])));

    const deliveries = Array.from(this.#deliveries.values());

    const byIdTaken = new Map(deliveries.flatMap((delivery) => {
      const taker = delivery.loader.id === null ? undefined : byId.get(delivery.loader.id);

      return taker ? [[delivery, taker] as const] : [];
    }));

    const free = loaders.filter((loader) => !Array.from(byIdTaken.values()).includes(loader));

    const rest = deliveries.filter((delivery) => !byIdTaken.has(delivery));

    const runsAs = (a: Loader.Resolved) => (b: Loader.Resolved) => a.loader === b.loader && a.locale === b.locale && a.namespace === b.namespace;

    const byFunction = rest.flatMap((delivery) => {
      const [only, ...more] = free.filter(runsAs(delivery.loader));
      const alone = rest.filter((other) => runsAs(delivery.loader)(other.loader)).length === 1;

      return only && !more.length && alone ? [[delivery, only] as const] : [];
    });

    const takers = new Map([...byIdTaken, ...byFunction]);

    const orphaned = deliveries.filter((delivery) => !takers.has(delivery));

    this.#deliveries = new Map(deliveries.flatMap((delivery) => {
      const taker = takers.get(delivery);

      return taker ? [[taker, { ...delivery, loader: taker }] as const] : [];
    }));

    this.#keepExternal(serialize(orphaned.map(({ loader, data }) => ({ ...loader, data }))));
  }

  /**
   * Applies what loaders delivered and records them as loaded. A loader that
   * delivered before, for the same params or for others, replaces the part of
   * its namespace it delivered then (`#rebuilt`). Both tables are computed
   * before anything is written, so a `preprocess` that throws records no
   * loader and the next trigger fetches it again.
   */
  #applyDeliveries(applied: Delivery[]): void {
    // One load, however its deliveries were gathered: a preload claimed with
    // it comes first, yet the loader declared later still wins. Only the order
    // within a locale matters, so each delivery is placed once, among the
    // loaders of its own locale.
    const deliveries = applied
      .map((delivery) => ({ delivery, position: this.#localeLoaders(delivery.loader.locale).indexOf(delivery.loader) }))
      .sort((a, b) => a.position - b.position)
      .map(({ delivery }) => delivery);

    const replaced = deliveries
      .filter(({ loader }) => this.#deliveries.has(loader))
      .map(({ loader }) => loader);

    const shown = this.#tables;
    const { raw, translations } = replaced.length
      ? this.#rebuilt(shown, deliveries, replaced)
      : this.#merged(shown, serialize(deliveries.map(({ loader, data }) => ({ ...loader, data }))));

    deliveries.forEach((delivery) => this.#record(delivery));

    this.#write({ raw, translations }, shown, unique(deliveries.map(({ loader }) => loader.locale)));
    this.#stamp(deliveries.map(({ loader }) => loader));
  }

  /**
   * Both tables with `deliveries` applied, the namespaces of `replaced`, the
   * loaders among them that delivered before, rebuilt: from the data supplied
   * without a loader and from what each of their loaders last delivered, so
   * no key its source dropped survives and a sibling's part stays in place.
   * The preprocessed table of a locale that lost data is derived whole from
   * the merged raw one, never merged, since a custom `preprocess` may have
   * renamed the keys that would have to go and that table is what
   * `preprocess` makes of the raw one.
   */
  #rebuilt(shown: Tables, deliveries: Delivery[], replaced: Loader.Resolved[]): Tables {
    const delivered = new Set(deliveries.map(({ loader }) => loader));

    // The namespaces replaced, by locale, so each table is rebuilt once
    // however many of its namespaces the load replaces.
    const replacedIn = new Map<Config.Locale, Set<Loader.Key>>();

    replaced.forEach(({ locale, namespace }) => {
      const namespaces = replacedIn.get(locale);

      if (namespaces) namespaces.add(namespace);
      else replacedIn.set(locale, new Set([namespace]));
    });

    const isReplaced = ({ locale, namespace }: Loader.Resolved) => replacedIn.get(locale)?.has(namespace) === true;

    // In the order they were delivered, so across loads the data delivered
    // last wins, as it does where nothing is rebuilt.
    const rebuilt = [
      ...Array.from(this.#deliveries.values()).filter(({ loader }) => isReplaced(loader) && !delivered.has(loader)),
      ...deliveries.filter(({ loader }) => isReplaced(loader)),
    ];

    let { raw } = shown;

    replacedIn.forEach((namespaces, locale) => {
      const dropped = namespacesOf(namespaces);

      raw = { ...raw, [locale]: Object.fromEntries(Object.entries(read(raw, locale) ?? {}).filter(([key]) => !someNamespace(key, dropped, always))) };
    });

    const derived = Array.from(replacedIn.keys());
    const seeded = this.#merged({ raw, translations: shown.translations }, this.#externalOf(replaced), derived);
    const merged = this.#merged(seeded, serialize([
      ...deliveries.filter(({ loader }) => !isReplaced(loader)),
      ...rebuilt,
    ].map(({ loader, data }) => ({ ...loader, data }))), derived);

    return {
      raw: merged.raw,
      translations: derived.reduce((acc, locale) => ({ ...acc, [locale]: this.#preprocess(read(merged.raw, locale)) }), merged.translations),
    };
  }

  /**
   * Merges seeded data. It records no namespace, so the namespace's loaders
   * still run and merge into it, and it starts no `cache` window. It is kept to
   * rebuild a namespace a loader later replaces its part of.
   */
  #addTranslations(translations?: Translations.SerializedTranslations): void {
    if (!translations) return;

    const sanitized = sanitizeTranslationLocales(translations, this.#sanitize);

    this.#addSanitized(sanitized);
  }

  #addSanitized(sanitized: Translations.SerializedTranslations): void {
    this.#mergeTranslations(sanitized);
    this.#keepExternal(sanitized);

    const { preprocess } = this.#config ?? {};

    // Seeded over what a loader delivered before, so a rebuild of the
    // namespace, which lays the seeds under every delivery, keeps it on top
    // until that loader delivers again.
    this.#deliveries.forEach((delivery, loader) => {
      const own = Object.entries(read(sanitized, loader.locale) ?? {}).filter(([key]) => isNamespaceKey(key, loader.namespace));

      if (!own.length) return;

      const nested = read(read(sanitized, loader.locale), loader.namespace);
      const masked = nested === undefined ? delivery.data : maskTranslations(delivery.data, nested) ?? {};

      // Dot notation, as `#preprocess` applies it, merges both spellings of a
      // key into one.
      const dotted = dotNotates(preprocess)
        ? maskOutputKeys(masked, new Set(Object.keys(toDotNotation(Object.fromEntries(own), preprocess === 'preserveArrays') ?? {})), loader.namespace, preprocess === 'preserveArrays') ?? {}
        : masked;

      const seeded = { ...delivery, data: dotted };

      this.#maskedFrom.set(seeded, this.#maskedFrom.get(delivery) ?? delivery);

      // A call counting on what the loader showed counts on it seeded.
      this.#inflight.forEach(({ unparked }) => unparked.forEach(({ handed }) => {
        if (handed?.shown === delivery) handed.shown = seeded;
      }));

      this.#deliveries.set(loader, seeded);
    });
  }

  /**
   * Applies plain hand-off data. It records every namespace the data names,
   * which keeps its loaders without params from running, and a loader with
   * `cache: false` is served by its namespace for the pass the data arrived
   * with.
   */
  #hydratePlain(translations: Translations.SerializedTranslations): void {
    const { loaders = [] } = this.#config ?? {};

    const names = handOffNames(translations, loaders);
    const served = loaders.filter((loader) => loader.cache === false && names.named(loader));

    this.#addSanitized(translations);

    Object.keys(translations).forEach((locale) => {
      // A `null` payload for a locale must not take the whole call down —
      // every step of the merge tolerates it, so this bookkeeping does too.
      const data = read(translations, locale) ?? {};

      this.#namespaceRecords[locale] = Array.from(new Set([
        ...(read(this.#namespaceRecords, locale) || []),
        ...Object.keys(data).map((key) => `${key}`.split('.')[0]),
      ]));
    });

    served.forEach((loader) => this.#handedOff.set(loader, ''));
    this.#stampHandOff(names);
  }

  /**
   * Applies hand-off data with the records of the loaders that delivered it.
   * A recorded loader's namespace is kept as that loader's delivery, so params
   * that change later replace it; the rest is kept as data supplied without a
   * loader and, like a seed, records no namespace — the hand-off says which loaders it
   * covers, and anything else loads again rather than going missing. `seeds`
   * is what was seeded into those namespaces, displayed and kept as a seed
   * so that it outlives a delivery. A record naming no loader of this config
   * is dropped, and its loader runs again.
   */
  #hydrateRecords(translations: Translations.SerializedTranslations, records: Snapshot.LoadRecord[], seeds: Translations.SerializedTranslations): void {
    const { loaders = [] } = this.#config ?? {};

    const named = new Map(loaders.flatMap((loader) => (loader.id === null ? [] : [[loader.id, loader] as const])));

    const deliveries = records.flatMap(({ id, signature = '' }): Delivery[] => {
      const loader = named.get(id);

      if (!loader) {
        logger.debug(`No loader is named '${id}'. It loads again.`);

        return [];
      }

      return [{ loader, signature, data: read(read(translations, loader.locale), loader.namespace) ?? {}, asked: 0 }];
    });

    // Under the data: it holds the seeds of the namespaces it carries already.
    this.#mergeTranslations(seeds);
    this.#mergeTranslations(translations);

    deliveries.forEach((delivery) => {
      this.#record(delivery);

      if (delivery.loader.cache === false) this.#handedOff.set(delivery.loader, delivery.signature);
    });

    const external = Object.keys(translations).reduce<Translations.SerializedTranslations>((acc, locale) => {
      const rest = Object.fromEntries(Object.entries(read(translations, locale) ?? {}).filter(
        ([key]) => !deliveries.some(({ loader }) => loader.locale === locale && loader.namespace === key),
      ));

      return Object.keys(rest).length ? { ...acc, [locale]: rest } : acc;
    }, {});

    this.#keepExternal(external);
    this.#keepExternal(seeds);
    this.#stampHandOff(handOffNames(translations, loaders), deliveries.map(({ loader }) => loader));
  }

  /** Records `delivery` as its loader's; what was parked for its params is older. */
  #record(delivery: Delivery): void {
    // Deleted first, so the map keeps the order the deliveries arrived in.
    this.#deliveries.delete(delivery.loader);
    this.#deliveries.set(delivery.loader, delivery);
    this.#loaderRecords.set(delivery.loader, delivery.signature);

    if (this.#parked.get(delivery.loader)?.signature === delivery.signature) this.#parked.delete(delivery.loader);
  }

  /** The data held without a loader in the namespaces of `loaders`. */
  #externalOf(loaders: Array<Pick<Loader.Resolved, 'locale' | 'namespace'>>): Translations.SerializedTranslations {
    // The first of `loaders` to name each namespace, by locale: its place is
    // the place of the namespace's keys, and of its locale, in the output.
    const places = new Map<Config.Locale, Map<string, number>>();

    loaders.forEach(({ locale, namespace }, place) => {
      if (typeof namespace !== 'string' || !read(this.#externalTranslations, locale)) return;

      const ofLocale = places.get(locale) ?? new Map<string, number>();

      if (!ofLocale.has(namespace)) places.set(locale, ofLocale.set(namespace, place));
    });

    // Each key at the place of the first namespace it belongs to, so a locale
    // comes in at its first key.
    const held = new Map<Config.Locale, Array<[string, unknown]>>();

    Array.from(places).flatMap(([locale, ofLocale]) => {
      const namespaces = namespacesOf(ofLocale.keys());
      let place = Infinity;

      const earliest = (namespace: string) => {
        place = Math.min(place, ofLocale.get(namespace) ?? Infinity);

        return false;
      };

      return Object.entries(read(this.#externalTranslations, locale) ?? {}).flatMap((entry) => {
        place = Infinity;
        someNamespace(entry[0], namespaces, earliest);

        return place === Infinity ? [] : [{ locale, entry, place }];
      });
    }).sort((a, b) => a.place - b.place).forEach(({ locale, entry }) => {
      const entries = held.get(locale);

      if (entries) entries.push(entry);
      else held.set(locale, [entry]);
    });

    return Object.fromEntries(Array.from(held, ([locale, entries]) => [locale, Object.fromEntries(entries)]));
  }

  /** Keeps data held without a loader, to rebuild a namespace from. */
  #keepExternal(sanitized: Translations.SerializedTranslations): void {
    this.#externalTranslations = Object.keys(sanitized).reduce((acc, locale) => ({
      ...acc,
      [locale]: mergeTranslations(read(acc, locale) || {}, read(sanitized, locale) ?? {}, locale),
    }), this.#externalTranslations);
  }

  /** A locale's table as `config.preprocess` asks for it. */
  #preprocess(input: any): Translations.Input {
    const { preprocess } = this.#config ?? {};

    if (typeof preprocess === 'function') return preprocess(input) ?? {};

    if (preprocess === 'none') return input ?? {};

    return toDotNotation(input, preprocess === 'preserveArrays') ?? {};
  }

  /** Merges data keyed by sanitized locales into both tables. */
  #mergeTranslations(sanitized: Translations.SerializedTranslations): void {
    const shown = this.#tables;

    this.#write(this.#merged(shown, sanitized), shown, Object.keys(sanitized));
  }

  /**
   * Both tables with data keyed by sanitized locales merged in. Pure, so a
   * caller that writes only once both are computed keeps them consistent when
   * a `preprocess` throws. `derived` names the locales whose preprocessed
   * table the caller derives from the merged raw table itself; theirs keeps
   * its place and is left as it was.
   */
  #merged(tables: Tables, sanitized: Translations.SerializedTranslations, derived: readonly Config.Locale[] = []): Tables {
    logger.debug('Adding translations...');

    const translationLocales = Object.keys(sanitized);

    const { preprocess } = this.#config ?? {};
    const preserveArrays = preprocess === 'preserveArrays';

    // The keys the dot notation gave what a merge replaced and does not give
    // what replaced it.
    const replaced = new Map<Config.Locale, string[]>();

    const raw = translationLocales.reduce((acc, locale) => {
      const keys: string[] = [];
      const target = read(acc, locale) || {};
      const source = read(sanitized, locale) ?? {};
      const merged = preprocess === 'none' || derived.includes(locale)
        ? mergeTranslations(target, source, locale)
        : mergeReplacing(target, source, '', (key, current, incoming) => {
          addReplacedKeys(keys, current, incoming, key, preserveArrays);
        });

      if (keys.length) replaced.set(locale, keys);

      return { ...acc, [locale]: merged };
    }, tables.raw);

    return {
      raw,
      translations: translationLocales.reduce((acc, locale) => {
        const table = read(acc, locale);

        if (derived.includes(locale)) return { ...acc, [locale]: table ?? {} };

        const keys = replaced.get(locale);

        // Which keys a custom `preprocess` gave the replaced values is its
        // own, so its table is what it makes of the merged raw one.
        if (keys && typeof preprocess === 'function') return { ...acc, [locale]: this.#preprocess(read(raw, locale)) };

        // Checked right before `#preprocess` reads the same config, so the
        // check and the preprocess that runs agree.
        const fresh = table === undefined && dotNotates(this.#config?.preprocess);
        const input = this.#preprocess(read(sanitized, locale));

        // The dot notation builds the table fresh, so a locale without one yet
        // takes it as it is.
        if (fresh) return { ...acc, [locale]: input };

        return { ...acc, [locale]: keys ? mergeWithout(table || {}, input, keys, read(raw, locale), preserveArrays) : mergeTranslations(table || {}, input, locale) };
      }, tables.translations),
    };
  }

  /**
   * Starts the `cache` window of each locale that has none. Freshness is
   * measured from the locale's FIRST data — later partial loads (other
   * routes) must not extend the window.
   */
  #stampLocales(locales: Config.Locale[]): void {
    locales.forEach((locale) => {
      if (read(this.#loadedAt, locale) === undefined) this.#loadedAt[locale] = Date.now();
    });
  }

  /**
   * Starts the `cache` window of what delivered: a loader's own where it has
   * one and none is open, measured from its first data as a locale's is, and
   * its locale's otherwise. A loader with `cache: false` starts none.
   */
  #stamp(loaders: Loader.Resolved[]): void {
    const now = Date.now();

    loaders.forEach((loader) => {
      if (loader.cache === undefined) {
        if (read(this.#loadedAt, loader.locale) === undefined) this.#loadedAt[loader.locale] = now;
      } else if (typeof loader.cache === 'number') {
        this.#loaderLoadedAt ??= new Map();

        if (!this.#loaderLoadedAt.has(loader)) this.#loaderLoadedAt.set(loader, now);
      }
    });
  }

  /**
   * Stamps each locale hand-off data holds something for that a loader under
   * the config's window feeds, and each loader with a window of its own that
   * the hand-off recorded, or, without records, whose namespace it names.
   * Seeded data and a namespace only loaders with `cache: false` feed start
   * no window.
   */
  #stampHandOff(names: ReturnType<typeof handOffNames>, recorded?: Loader.Resolved[]): void {
    const { loaders = [] } = this.#config ?? {};

    this.#stampLocales(names.windowed);
    this.#stamp((recorded ?? loaders).filter((loader) => typeof loader.cache === 'number' && (recorded || names.named(loader))));
  }

  /** Reports a call on a destroyed instance; `true` means "ignore the call". */
  #inert(action: string): boolean {
    if (!this.#destroyed) return false;

    logger.warn(`Ignoring '${action}' — this i18n instance was destroyed.`);

    return true;
  }

  #resolveLocale(inputLocale?: Config.Locale): Config.Locale | undefined {
    const { defaultLocale, fallbackLocale } = this.#config ?? {};

    if (!inputLocale && !defaultLocale && !fallbackLocale) return undefined;

    const all = this.#served();

    // Nothing to match against yet; sanitizing here would only emit a
    // non-standard warning for a lookup that cannot succeed anyway.
    if (!all.length) return undefined;

    // Sanitized once per lookup rather than once per candidate locale. The
    // config holds both selections sanitized.
    return selectLocale(inputLocale ? this.#sanitize(inputLocale) : [], all, defaultLocale, fallbackLocale);
  }

  /**
   * Whether nothing serves `locale` — no loader, no translations and neither
   * `defaultLocale` nor, without it, `fallbackLocale` — so a request for it
   * changes nothing. Until a locale is
   * known, any request is kept: a config loaded later may serve it.
   */
  #unserved(locale: Config.Locale): boolean {
    if (!this.#served().length || this.#resolveLocale(locale) !== undefined) return false;

    logger.debug(`Ignoring '${locale}' locale — nothing serves it.`);

    return true;
  }

  #cacheValue(): number {
    const { cache = defaultCache } = this.#config ?? {};

    return Number.isNaN(+cache) ? defaultCache : +cache;
  }

  /**
   * Drops the bookkeeping of every given locale whose `cache` window elapsed,
   * and of each of their loaders whose own did.
   */
  #invalidateExpired(...locales: Array<Config.Locale | undefined>): void {
    const cacheValue = this.#cacheValue();
    const now = Date.now();

    locales.forEach((locale) => {
      if (!locale) return;

      const loadedAt = read<number>(this.#loadedAt, locale);

      if (loadedAt !== undefined && now >= loadedAt + cacheValue) {
        logger.debug(`'${locale}' translations expired. Loaders will run again.`);
        this.#invalidate(locale, undefined, { expiry: true });
      }
    });

    const expired = new Set<Loader.Resolved>();

    this.#loaderLoadedAt?.forEach((loadedAt, loader) => {
      if (typeof loader.cache === 'number' && locales.includes(loader.locale) && now >= loadedAt + loader.cache) expired.add(loader);
    });

    if (expired.size) this.#expire(expired);
  }

  /**
   * Whether the locale the next trigger loads is other than `locale`: a later
   * request asked for another, or a failed one put an earlier back.
   */
  #superseded(locale: Config.Locale): boolean {
    const requested = this.#resolveLocale(this.#requestedLocale);

    // An unresolvable most-recent request supersedes nothing — it must not
    // block a completed load from activating.
    return requested !== undefined && requested !== locale;
  }

  /** Activates `locale` unless another request superseded its load meanwhile. */
  #activate(locale: Config.Locale): void {
    if (this.#superseded(locale)) return;

    if (this.#locale !== locale) this.#locale = locale;
  }

  /** The namespaces of `sanitizedLocale` `snapshot()` leaves out — see there. */
  #unsnapshottable(sanitizedLocale: Config.Locale, withRecords: boolean): Loader.Key[] {
    const { loaders = [] } = this.#config ?? {};

    // Grouped in one pass: a filter per namespace would be quadratic in the
    // number of loaders.
    const byNamespace = new Map<Loader.Key, Loader.Resolved[]>();

    loaders.forEach((loader) => {
      if (loader.locale !== sanitizedLocale) return;

      const feeding = byNamespace.get(loader.namespace);

      if (feeding) feeding.push(loader);
      else byNamespace.set(loader.namespace, [loader]);
    });

    const named = new Set(read<Loader.Key[]>(this.#namespaceRecords, sanitizedLocale));

    return Array.from(byNamespace).filter(([namespace, feeding]) => {
      const several = feeding.length > 1;
      const params = feeding.some(({ routes }) => capturesParams(routes));

      // Seeded data alone would keep the client's loaders from ever running.
      const delivered = feeding.some((loader) => this.#loaderRecords.has(loader)) || named.has(namespace);

      if (!withRecords) return several || params || !delivered;

      // Only a record lets the client replace the data once the params change.
      return params && (several || feeding.some((loader) => loader.id === null || !this.#loaderRecords.has(loader)));
    }).map(([namespace]) => namespace);
  }

  /** The loaders of `sanitizedLocale` and of its fallbacks, in `loaders` order. */
  #localeLoaders(sanitizedLocale: Config.Locale): Loader.Resolved[] {
    const config = this.#config;

    if (this.#byLocale.config !== config) this.#byLocale = { config, loaders: new Map() };

    const known = this.#byLocale.loaders.get(sanitizedLocale);

    if (known) return known;

    const { loaders = [] } = config ?? {};
    const fallbacks = this.#fallbacks(sanitizedLocale);
    const selected = localeLoaders(loaders, sanitizedLocale, fallbacks);

    this.#byLocale.loaders.set(sanitizedLocale, selected);

    return selected;
  }

  /**
   * The loaders of `sanitizedLocale` (and its fallbacks) whose routes
   * match `route`, with the params the route yields for each.
   */
  #matchLoaders(sanitizedLocale: Config.Locale, route: string): LoadRequest[] {
    return routeLoaders(this.#localeLoaders(sanitizedLocale), route).map((match) => ({ ...match, signature: paramsSignature(match.params) }));
  }

  /**
   * The loaders of `namespace` for `sanitizedLocale` (and the fallback
   * locale), whatever their routes. A loader whose routes match `route` gets
   * the params they yield. Any other has no params to ask for, so whatever it
   * delivered last serves; only a loader with no record is asked, for none.
   */
  #matchNamespace(sanitizedLocale: Config.Locale, namespace: Loader.Key, route: string): LoadRequest[] {
    return this.#localeLoaders(sanitizedLocale).flatMap((loader) => {
      if (loader.namespace !== namespace) return [];

      const params = routeParams(loader.routes, route);

      if (params) return [{ loader, params, signature: paramsSignature(params) }];

      return this.#loaderRecords.has(loader) ? [] : [{ loader, params: {}, signature: '' }];
    });
  }

  /**
   * Cuts the loaders `covers` matches off the loads in flight: a load running
   * one discards that loader's data when it settles while the rest of it
   * lands, and no trigger that has to fetch that loader joins it.
   */
  #sever(covers: (loader: Loader.Resolved) => boolean): void {
    this.#inflight.forEach(({ loaders, unparked, severed }) => {
      [...loaders, ...unparked.map(({ request }) => request.loader)].filter(covers).forEach((loader) => severed.add(loader));
    });

    this.#fetches.forEach((_, loader) => {
      if (covers(loader)) this.#fetches.delete(loader);
    });
  }

  /**
   * Ends the pass a hand-off serves once an activating trigger asks for
   * another locale or route; the first trigger after a hand-off that named
   * neither settles them.
   */
  #passHandOff(locale: Config.Locale, route: string): void {
    if (!this.#handedOff.size) return;

    const { locale: passLocale = locale, route: passRoute = route } = this.#handOffPass;

    if (passLocale === locale && passRoute === route) this.#handOffPass = { locale, route };
    else this.#handedOff.clear();
  }

  /**
   * Records the params the current route asks each matching loader for, and
   * none of every other loader: a loader of a locale the request left must not
   * keep params its route asked for. Returns what it replaced.
   */
  #want(matching: LoadRequest[]): Wanted {
    const replaced = this.#wanted;

    this.#wanted = { config: this.#config, signatures: new Map(matching.map(({ loader, signature }) => [loader, signature])) };

    return replaced;
  }

  /**
   * Counts a request on `route`: what the loads in flight from it fetch of
   * the params it wants now answers it, a fetch that delivered already
   * included. So does what a loader shows of those params, once the request
   * is `served` from it — it fetches nothing of that loader — while a load of
   * another route is in flight to replace it.
   */
  #reask(route: string, served: boolean): void {
    this.#asking += 1;

    const { config, signatures } = this.#wanted;

    if (config === undefined || config !== this.#config) return;

    let elsewhere: Set<Loader.Resolved> | undefined;

    this.#inflight.forEach(({ fetches }) => fetches.forEach((fetch) => {
      const { loader, signature } = fetch.request;

      if (signatures.get(loader) !== signature) return;

      if (fetch.route === route) fetch.asked = this.#asking;
      else if (served) elsewhere = (elsewhere ?? new Set<Loader.Resolved>()).add(loader);
    }));

    elsewhere?.forEach((loader) => {
      const shown = this.#deliveries.get(loader);

      if (shown && shown.signature === signatures.get(loader) && !this.#needs(loader, shown.signature)) this.#markAsked([shown]);
    });
  }

  /** Marks `deliveries` as answering the last request asked, or `asked`. */
  #markAsked(deliveries: Delivery[], asked = this.#asking): void {
    deliveries.forEach((delivery) => { delivery.asked = Math.max(asked, delivery.asked); });
  }

  /** Whether `loader` shows the params of `delivery` for a request asked after it. */
  #overtaken(delivery: Delivery): boolean {
    const shown = this.#deliveries.get(delivery.loader);

    return shown?.signature === delivery.signature && shown.asked > delivery.asked;
  }

  /** The params the next trigger asks `loader` for: `null` for none, `undefined` for any. */
  #wantedOf(loader: Loader.Resolved): string | null | undefined {
    const { config, signatures } = this.#wanted;

    if (config === undefined || config !== this.#config) return undefined;

    return signatures.get(loader) ?? null;
  }

  /**
   * Starts an activating call of the request `asked`: keeps the requested
   * locale and the route it is about to replace — with the params `#load`
   * adds, what is put back should it fail.
   */
  #ask(asked: Asked): Call {
    const call: Call = { asked, replaced: { requestedLocale: this.#requestedLocale, route: this.#route }, failed: false, threw: [], resumed: false };

    this.#calls = [...this.#calls, call];

    return call;
  }

  /**
   * Lets a call whose load resolved without failing stand, with every call
   * before it. Dropping them only bounds the chain: a later call that has not
   * failed keeps them from being undone either way.
   */
  #stand(call: Call, promise: Promise<void>): Promise<void> {
    call.settled = promise.then(() => {
      if (!call.failed) this.#calls = this.#calls.slice(this.#calls.indexOf(call) + 1);
    }, () => undefined);

    return promise;
  }

  /**
   * Marks the calls a load failed for, then undoes and drops failed calls from
   * the end of the chain: a failed call behind one that has not failed stays,
   * and stays applied, until that one fails too. Returns whether the undo put
   * another request back, with the control flow of the calls it undid and of
   * this load, or `undefined` when it undid nothing.
   */
  #fail(calls: Call[], thrown: ControlFlow[]): Undone | undefined {
    calls.forEach((call) => {
      call.failed = true;
      call.threw = [...call.threw, ...thrown];
    });

    const before = { locale: this.#requestedLocale, route: this.#route };

    let threw: ControlFlow[] | undefined;
    // What the calls whose route stands asked for: an undo back to one of
    // those requests puts back a request that failed.
    let standing: Asked[] = [];

    for (let last = this.#calls.at(-1); last?.failed; last = this.#calls.at(-1)) {
      if (last.routeStands) standing = [...standing, last.asked];
      this.#undo(last);
      this.#calls = this.#calls.slice(0, -1);
      threw = [...threw ?? [], ...last.threw];
    }

    if (!threw) return undefined;

    // Back at a request that failed: what is shown keeps its records, and it
    // is not loaded again by itself.
    const resolved = this.#resolveLocale(this.#requestedLocale);
    const again = standing.some(({ locale, route }) => route === this.#route && this.#resolveLocale(locale) === resolved);

    this.#rewant(!again);

    // The request put back is asked again, so what it fetches from its route
    // outranks what the undone calls fetched of the same params.
    if (this.#route !== undefined) this.#reask(this.#route, false);

    const changed = !again && (before.locale !== this.#requestedLocale || before.route !== this.#route);

    if (changed) {
      const onRoute = this.#route ? ` on '${this.#route}' route` : '';

      logger.debug(`Undoing the failed calls: the request is back to '${this.#requestedLocale}' locale${onRoute}.`);
    }

    return { changed, threw: [...threw, ...thrown] };
  }

  /**
   * Puts back what a failed call replaced. Whichever of the locale and the
   * route was not asked for before it stands: it is all there is for the next
   * trigger to load. Of a call whose route stands, only the locale goes back.
   */
  #undo({ replaced: { requestedLocale, route, wanted }, routeStands }: Call): void {
    if (requestedLocale !== undefined) this.#requestedLocale = requestedLocale;
    if (routeStands) return;
    if (route !== undefined) this.#route = route;

    if (wanted) this.#wanted = wanted;
  }

  /**
   * Fails the calls whose data could not be applied, as control flow fails
   * them, except that the route stands, whichever undo reaches them or a call
   * before them: the caller is on it already. A request put back for that
   * route is loaded there; one that is the same request again is not, as its
   * data is what failed.
   */
  #failApply(calls: Call[]): void {
    const last = Math.max(...calls.map((call) => this.#calls.indexOf(call)));

    this.#calls.slice(0, last + 1).forEach((call) => { call.routeStands = true; });

    const undone = this.#fail(calls, []);

    if (undone?.changed) this.#settleUndo(undone);
  }

  /**
   * The loaders the request an undo left in place selects: wanted for the
   * params its route yields, and no longer recorded as loaded for others —
   * whatever another load delivered for them meanwhile stays displayed until
   * the request loads them again, unless `drop` is off. Runs before the
   * failed load applies what its other loaders delivered, so that is filtered
   * by what is wanted now.
   */
  #rewant(drop: boolean): void {
    const locale = this.#resolveLocale(this.#requestedLocale);

    if (!locale || this.#route === undefined) return;

    const matching = this.#matchLoaders(locale, this.#route);

    this.#want(matching);

    if (!drop) return;

    matching.forEach(({ loader, signature }) => {
      if (this.#loaderRecords.has(loader) && this.#loaderRecords.get(loader) !== signature) this.#loaderRecords.delete(loader);
    });
  }

  /**
   * Once the failed load has applied what its other loaders delivered, the
   * request the undo put back activates if its data is there — a loader with
   * `cache: false` counts once its record holds the params — unless an
   * activating load of it is in flight that activates it or fails. It is
   * loaded otherwise, by an activating call nobody awaits: the load that would
   * have activated it may have resolved without activating while it was
   * replaced, and a load still waiting to resume joins this one. It loads
   * nothing when the undo put back the request that failed, or when that
   * request needs a loader for the params an undone call's load, or this one,
   * threw control flow for: a failure never runs again by itself.
   */
  #settleUndo({ changed, threw: controlFlow }: Undone): void {
    const locale = this.#resolveLocale(this.#requestedLocale);
    const route = this.#route;

    if (!locale || route === undefined) return;

    const matching = this.#matchLoaders(locale, route);
    const missing = this.#unloaded(matching).filter(({ loader, signature }) => loader.cache !== false || this.#loaderRecords.get(loader) !== signature);

    if (!missing.length) {
      const key = this.#inflightKey(locale, route, matching);

      // A severed load, or one of a replaced config, activates nothing when
      // it settles.
      const activating = Array.from(this.#inflight).some((entry) => entry.key === key && entry.calls.length && !entry.severed.size && entry.config === this.#config);

      if (activating) return;

      // No caller waits on it: what fails here is logged, and never replaces
      // what the failed load rejects with.
      try {
        const claimed = this.#claimParked(matching).map(({ delivery }) => delivery);

        this.#markAsked(claimed);
        this.#applyWanted(claimed);
      } catch (error) {
        logError(loadFailure(locale, route), error);

        return;
      }

      this.#activate(locale);

      return;
    }

    const threw = missing.some(({ loader, signature }) => controlFlow.some((flow) => flow.loader === loader && flow.signature === signature));

    if (!changed || threw) return;

    const call = this.#ask({ locale: this.#requestedLocale, route });

    void this.#stand(call, this.#load(locale, route, call));
  }

  /**
   * The matching loaders a load has to run: all but those whose own record
   * holds the params the route yields now.
   */
  #unloaded(matching: LoadRequest[]): LoadRequest[] {
    return matching.filter(({ loader, signature }) => this.#needs(loader, signature));
  }

  /**
   * Whether a load has to run `loader` for `signature`: unless its own record
   * holds those params, or they are parked. A namespace a plain hand-off
   * delivered stands in for the record of a loader without params that has
   * none. A loader with `cache: false` runs unless a hand-off serves it: its
   * record only names what it delivered.
   */
  #needs(loader: Loader.Resolved, signature: string): boolean {
    if (loader.cache === false) return this.#handedOff.get(loader) !== signature;

    if (this.#parked.get(loader)?.signature === signature) return false;

    if (this.#loaderRecords.has(loader)) return this.#loaderRecords.get(loader) !== signature;

    return signature !== '' || !(read<Loader.Key[]>(this.#namespaceRecords, loader.locale) || []).includes(loader.namespace);
  }

  /**
   * Starts (or joins) a load. A load already in flight for the same locale and
   * route that selected the same loaders for the same params is returned as-is
   * while it delivers everything the trigger has to fetch, so concurrent
   * duplicate triggers share one fetch — whether they selected by route or by
   * `namespace`. The pending entry is registered
   * synchronously, so `loading` is observable right after the triggering call;
   * a load with nothing to fetch never registers at all, so cache-served
   * navigations do not flicker the flag. A warm load — one without an
   * activating `call` — never registers either, until an activating trigger
   * joins it.
   */
  #load(requestedLocale: Config.Locale, route: string, call?: Call, namespace?: Loader.Key, preloaded?: Loader.Preloaded): Promise<void> {
    const locale = this.#resolveLocale(requestedLocale);

    if (!locale) return Promise.resolve();

    const preload = call ? this.#preloadOf(preloaded, locale, route) : undefined;

    // Expiry is evaluated per activating trigger, BEFORE the in-flight check.
    // That order is safe: a locale is stamped only once its data arrived, so a
    // shared in-flight load cannot be invalidated by its own duplicates. A
    // warm trigger fills the tables and leaves their freshness to the next
    // activating one, and a call with a preload's token to that preload.
    if (call && !preload) this.#invalidateExpired(locale, ...this.#fallbacks(locale));

    const matching = namespace === undefined ? this.#matchLoaders(locale, route) : this.#matchNamespace(locale, namespace, route);

    // Recorded before the in-flight check, so a trigger joining a load, or one
    // served from the records, still decides which params the route shows.
    if (call) {
      call.replaced.wanted = this.#want(matching);
      this.#passHandOff(locale, route);
      this.#reask(route, true);
    }

    return this.#loadSelection(locale, route, this.#inflightKey(locale, route, matching), matching, call ? [call] : [], preload);
  }

  /** What `token` stands for while it serves a call for `locale` on `route`. A call reads it once, used or not. */
  #preloadOf(token: Loader.Preloaded | undefined, locale: Config.Locale, route: string): Preload | undefined {
    if (!token) return undefined;

    const preload = this.#preloads.get(token);

    this.#preloads.delete(token);

    if (preload && preload.config === this.#config && preload.epoch === this.#epoch && preload.locale === locale && preload.route === route) return preload;

    logger.debug('Ignoring a preload token that does not serve this call.');

    return undefined;
  }

  /**
   * The requests `preload` answered: while the loader shows what it showed as
   * the preload resolved, or the answer itself, and — for a loader with
   * `cache: false` — no load of another route that was fetching it then is
   * still in flight, to land after the answer.
   */
  #answered({ answers, earlier }: Preload, requests: LoadRequest[]): Array<{ request: LoadRequest; answer: Answer }> {
    return requests.flatMap((request) => {
      const { loader, signature } = request;
      const answer = answers.find(({ delivery }) => delivery.loader === loader && delivery.signature === signature);
      const shown = this.#deliveries.get(loader);

      if (!answer || (shown !== answer.shown && shown !== answer.delivery)) return [];

      const overtaken = loader.cache === false && earlier.some((load) => this.#inflight.has(load) && !load.severed.has(loader)
        && load.fetches.some((fetch) => fetch.request.loader === loader && fetch.request.signature === signature));

      return overtaken ? [] : [{ request, answer }];
    });
  }

  /**
   * The key of a load in flight: what the trigger selected and the route it
   * came from. A loader receives the route, so a load for another route may
   * deliver, or throw, what does not fit this one — and one awaiting a
   * navigation to it would wait on itself.
   */
  #inflightKey(locale: Config.Locale, route: string, matching: LoadRequest[]): string {
    const candidates = this.#localeLoaders(locale);

    return JSON.stringify([locale, route, ...matching.map(({ loader, signature }) => [candidates.indexOf(loader), signature])]);
  }

  /**
   * Joins the load in flight under `key` that delivers what `selected` lacks,
   * or starts one. What `preload` answered lands with it instead of being
   * fetched.
   */
  #loadSelection(locale: Config.Locale, route: string, key: string, selected: LoadRequest[], calls: Call[], preload?: Preload): Promise<void> {
    const unloaded = this.#unloaded(selected);
    const answered = preload ? this.#answered(preload, unloaded) : [];
    const requests = answered.length ? unloaded.filter((request) => !answered.some((answer) => answer.request === request)) : unloaded;
    const handed = answered
      .filter(({ request, answer }) => this.#deliveries.get(request.loader) !== answer.delivery)
      .map(({ request, answer }): Unparked => ({ request, delivery: answer.delivery, handed: { shown: answer.shown } }));
    // A warm trigger claims what is parked for a loader that shows nothing:
    // it fills as what the trigger fetches would, and nothing fetches it again.
    const unparked = [...this.#claimParked(selected).filter(({ request }) => calls.length || !this.#deliveries.has(request.loader)), ...handed];

    // What serves the trigger answers it: what it claims, and what a token
    // answered, whether the loader shows it already or the calls show it.
    if (unparked.length || answered.length) {
      this.#markAsked([...unparked, ...answered.map(({ answer }) => answer)].flatMap(({ delivery }) => {
        const shown = this.#deliveries.get(delivery.loader);

        return shown && shown !== delivery && this.#shows(delivery.loader, delivery) ? [delivery, shown] : [delivery];
      }));
    }

    const refresh = answered.filter(({ answer }) => answer.shared);

    if (calls.length) this.#rerecord(answered.map(({ answer }) => answer.delivery).filter((delivery) => this.#deliveries.get(delivery.loader) === delivery));

    if (!requests.length) {
      // Nothing to fetch — the locale still becomes active (its data is
      // already present, parked or it has no loaders).
      if (calls.length || unparked.length) {
        try {
          this.#applyWanted(unparked.map(({ delivery }) => delivery));
        } catch (error) {
          logError(loadFailure(locale, route), error);
          this.#failApply(calls);

          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- passed on as thrown
          const promise = Promise.reject(error);
          promise.catch(() => undefined);

          return promise;
        }

        if (calls.length) this.#activate(locale);
      }

      this.#refresh(locale, route, refresh);

      return Promise.resolve();
    }

    // What is parked lands with the load, so a call it fails puts it back. A
    // load in flight may deliver what the token answered a second time.
    const inflight = answered.length ? undefined : this.#joinable(key, requests);

    if (inflight) return this.#join(inflight, calls, unparked);

    const { promise } = this.#start(locale, route, key, requests, calls, unparked);

    if (refresh.length) promise.then(() => this.#refresh(locale, route, refresh), () => undefined);

    return promise;
  }

  /**
   * Records again what a preload showed itself and an expiry since dropped the
   * records of: the preload judged the window at its request.
   */
  #rerecord(shown: Delivery[]): void {
    const dropped = shown.filter(({ loader, signature }) => this.#loaderRecords.get(loader) !== signature);

    dropped.forEach(({ loader, signature }) => this.#loaderRecords.set(loader, signature));
    this.#stamp(dropped.map(({ loader }) => loader));
  }

  /**
   * Fetches again, as a warm load, what a call showed from a preload's shared
   * fetch: that fetch started before the preload's request. Only while it is
   * shown and its params are still wanted — a later delivery is no older than
   * the request.
   */
  #refresh(locale: Config.Locale, route: string, answered: Array<{ request: LoadRequest; answer: Answer }>): void {
    const requests = this.#destroyed ? [] : answered
      .filter(({ request, answer }) => this.#shows(request.loader, answer.delivery) && this.#isWanted(request))
      .map(({ request }) => request);

    if (requests.length) void this.#loadSelection(locale, route, this.#inflightKey(locale, route, requests), requests, []);
  }

  /** Whether `loader` still shows `delivery`, seeded or not. A reconfiguration replaces every delivery. */
  #shows(loader: Loader.Resolved, delivery: Delivery): boolean {
    const shown = this.#deliveries.get(loader);

    return shown !== undefined && (this.#maskedFrom.get(shown) ?? shown) === delivery;
  }

  /** The load in flight under `key` that delivers every one of `requests`. */
  #joinable(key: string, requests: LoadRequest[]): InflightLoad | undefined {
    return Array.from(this.#inflight).find(({ key: inflightKey, loaders, severed }) => inflightKey === key
      && requests.every(({ loader }) => loaders.includes(loader) && !severed.has(loader)));
  }

  /**
   * Joins a load in flight. The activating calls that join make it activate,
   * and fail with it when a loader of it throws control flow that was not
   * severed.
   */
  #join(entry: InflightLoad, calls: Call[], unparked: Unparked[]): Promise<void> {
    entry.uncommitted = false;
    entry.unparked = [...entry.unparked, ...unparked];

    if (!calls.length) return entry.promise;

    if (!entry.calls.length) this.#pending = new Set(this.#pending).add(entry.promise);

    entry.calls = [...entry.calls, ...calls];

    return entry.promise;
  }

  /**
   * Whether the next trigger asks `loader` for `signature`: the params its
   * route yields, none while the route does not select the loader, or any
   * before a trigger asked.
   */
  #isWanted({ loader, signature }: { loader: Loader.Resolved; signature: string }): boolean {
    const wanted = this.#wantedOf(loader);

    if (wanted === undefined) return true;

    return (wanted ?? '') === signature;
  }

  /**
   * Applies the deliveries of the params the next trigger asks for, and parks
   * the rest. A loader no trigger asked for params keeps what it delivered for
   * others: a warm load parks what would replace it, unless it asks for no
   * params — `loadNamespace()` off the loader's routes. A delivery of the
   * params a loader shows for a later request is dropped. An `uncommitted`
   * load replaces nothing a loader, a seed or a plain hand-off shows: what
   * would is parked, as other params are, and a warm trigger still fills a
   * loader that shows nothing from it. What a load counts on stays parked until it
   * settles. A loader with
   * `cache: false` runs on every trigger that selects it, so nothing of it is
   * parked. What fails to apply is fetched again.
   */
  #applyWanted(deliveries: Delivery[], uncommitted = false): void {
    const current = deliveries.filter((delivery) => {
      if (!this.#overtaken(delivery)) return true;

      logger.debug(`Discarding what the ${loaderName(delivery.loader)} loader delivered: a later request shows its params.`);

      return false;
    });

    const fits = current.filter(({ loader, signature }) => {
      const wanted = this.#wantedOf(loader);

      if (typeof wanted === 'string') return wanted === signature;

      const previous = this.#deliveries.get(loader);

      return !previous || previous.signature === signature || signature === '';
    });

    const wanted = uncommitted ? this.#unshown(fits) : fits;

    const parked = current.filter((delivery) => !wanted.includes(delivery)
      && !(uncommitted && this.#shows(delivery.loader, delivery))
      && delivery.loader.cache !== false
      && !this.#claimed(delivery.loader));

    parked.forEach((delivery) => this.#parked.set(delivery.loader, delivery));
    this.#stamp(parked.map(({ loader }) => loader));

    if (!wanted.length) return;

    try {
      this.#applyDeliveries(wanted);
    } catch (error) {
      // Parked no more, so the next trigger fetches it again, and a load in
      // flight that claimed it fetches it again as a severed one.
      wanted.forEach((delivery) => {
        if (this.#parked.get(delivery.loader) !== delivery) return;

        this.#parked.delete(delivery.loader);
        this.#inflight.forEach((entry) => {
          if (entry.unparked.some((claim) => claim.delivery === delivery)) entry.severed.add(delivery.loader);
        });
      });

      throw error;
    }
  }

  /**
   * The `deliveries` that replace nothing shown: of a loader that delivered
   * nothing yet, into a namespace nothing shown names — no seed, plain
   * hand-off or other loader's delivery — as `namespacesIn` reads the
   * top-level keys of `rawTranslations`, nor a namespace one of whose leading
   * segments is such a key, since that key may hold it. Of the active locale
   * and the locales a key missing there is read in, what any of them shows
   * counts for each, as `t` reads through them; of any other locale, its own.
   */
  #unshown(deliveries: Delivery[]): Delivery[] {
    const fresh = deliveries.filter(({ loader }) => !this.#deliveries.has(loader));
    const active = this.#locale === undefined ? [] : [this.#locale, ...this.#fallbacks(this.#locale)];
    const tablesOf = (locale: Config.Locale) => (active.includes(locale) ? active : [locale]);
    const shown = new Map<Config.Locale, Set<string>>();
    const raw = this.#rawTranslations;

    const shownIn = (locale: Config.Locale) => {
      let found = shown.get(locale);

      if (!found) {
        const loaders = fresh.filter(({ loader }) => loader.locale === locale).map(({ loader }) => loader);

        found = new Set(tablesOf(locale).flatMap((held) => [...namespacesIn(read<object>(raw, held), loaders)]));
        shown.set(locale, found);
      }

      return found;
    };

    const heldAbove = (locale: Config.Locale, namespace: string) => tablesOf(locale).some((held) => {
      const table = read<object>(raw, held);

      if (!table) return false;

      for (let dot = namespace.indexOf('.'); dot !== -1; dot = namespace.indexOf('.', dot + 1)) {
        if (hasOwn(table, namespace.slice(0, dot))) return true;
      }

      return false;
    });

    return fresh.filter(({ loader: { locale, namespace } }) => typeof namespace !== 'string'
      || (!shownIn(locale).has(namespace) && !heldAbove(locale, namespace)));
  }

  /** Takes the fetches `entry` waited on out of the table, once what they delivered is applied or parked. */
  #release({ fetches }: InflightLoad): void {
    fetches.forEach((fetch) => this.#dropFetch(fetch));
  }

  /** What is parked for `requests`, for the load that applies it once it settles. */
  #claimParked(requests: LoadRequest[]): Unparked[] {
    return requests.flatMap((request) => {
      const delivery = this.#parked.get(request.loader);

      return delivery?.signature === request.signature ? [{ request, delivery }] : [];
    });
  }

  /** Whether a load in flight counts on what is parked for `loader`. */
  #claimed(loader: Loader.Resolved): boolean {
    const delivery = this.#parked.get(loader);

    return delivery !== undefined && Array.from(this.#inflight).some(({ unparked }) => unparked.some((claim) => claim.delivery === delivery));
  }

  /**
   * The control flow a settled load rejects with: the first its locale's
   * loaders threw, in `loaders` order, then its fallbacks'. What a
   * severed loader threw predates the invalidation, and an activating load
   * counts control flow only while it serves the request the next trigger
   * loads — not once another locale or other params of that loader were asked
   * for.
   */
  #rejection({ severed, calls }: InflightLoad, locale: Config.Locale, controlFlow: ControlFlow[]): ControlFlow | undefined {
    const discarded = (flow: ControlFlow) => {
      if (severed.has(flow.loader)) return 'an invalidation or destroy() severed it';
      if (!calls.length) return undefined;
      if (this.#superseded(locale)) return 'another locale was asked for';

      return this.#isWanted(flow) ? undefined : 'other params were asked for';
    };

    const counted = controlFlow.filter((flow) => {
      const reason = discarded(flow);

      if (reason) logger.debug(`Discarding what the ${loaderName(flow.loader)} loader threw: ${reason}.`, flow.value);

      return !reason;
    });

    const [first, ...rest] = [
      ...counted.filter(({ loader }) => loader.locale === locale),
      ...counted.filter(({ loader }) => loader.locale !== locale),
    ];

    if (!first) return undefined;

    rest.forEach(({ loader, value }) => logger.debug(
      `Discarding what the ${loaderName(loader)} loader threw: the load rejects with what the ${loaderName(first.loader)} loader threw.`,
      value,
    ));

    return first;
  }

  /** Fetches `requests` as a load in flight under `key`, and settles it. */
  #start(locale: Config.Locale, route: string, key: string, requests: LoadRequest[], calls: Call[], unparked: Unparked[], carried?: Carried): InflightLoad {
    const onRoute = route ? ` and '${route}' route` : '';

    let rejection: ControlFlow | undefined;
    let outcome!: { resolve: () => void; reject: (reason: unknown) => void };

    const promise = new Promise<void>((resolve, reject) => { outcome = { resolve, reject }; });

    const { fetches, run } = this.#fetch(requests, route, carried);

    const entry: InflightLoad = { key, config: this.#config, promise, loaders: requests.map(({ loader }) => loader), fetches, severed: new Set(), calls, unparked, uncommitted: false };

    // Registered before any loader is called, so one that invalidates or
    // destroys the instance before its first `await` severs its own load too.
    this.#inflight.add(entry);
    if (calls.length) this.#pending = new Set(this.#pending).add(promise);

    run();

    const settled = Promise.all(fetches.map(({ outcome }) => outcome)).then((fetched) => {
      fetched.forEach(({ deliveries }, index) => this.#markAsked(deliveries, fetches[index].asked));

      return mergeFetched(fetched);
    }).then(({ deliveries, controlFlow }) => {
      // Released before the load settles: a trigger arriving in between must
      // not join a load whose activation step has already run — it finds the
      // data recorded and activates at once.
      this.#inflight.delete(entry);

      // An `invalidate()` — explicit, via expiry, via reconfiguration or via
      // `destroy()` — that raced this load severed some of its loaders. Their
      // data predates the invalidation: applying it would resurrect the
      // dropped bookkeeping and permanently suppress the promised refetch.
      const claims = entry.unparked.filter(({ request }) => !entry.severed.has(request.loader));
      // What it counts on applies while still parked: a newer record of the
      // same params dropped it, and an invalidation severed it. What a token
      // handed it applies while the loader shows what it showed at the call;
      // a delivery of other params since is fetched again, as a severed
      // loader is, and one of the same params stands.
      const held = claims
        .filter(({ request, delivery, handed }) => (handed ? this.#deliveries.get(request.loader) === handed.shown : this.#parked.get(request.loader) === delivery))
        .map(({ delivery }) => delivery);

      claims.forEach(({ request: { loader }, delivery, handed }) => {
        const shown = this.#deliveries.get(loader);

        if (handed && shown !== handed.shown && shown?.signature !== delivery.signature) entry.severed.add(loader);
      });

      const current = deliveries.filter(({ loader }) => !entry.severed.has(loader));
      const served = [...requests, ...entry.unparked.map(({ request }) => request)];

      rejection = this.#rejection(entry, locale, controlFlow);

      // The calls that share the load failed, whether its control flow rejects
      // them or a later call superseded it: the locale does not advance, and
      // what they replaced is put back unless a later call that has not failed
      // came since.
      const thrown = controlFlow.filter(({ loader }) => !entry.severed.has(loader));
      const undone = thrown.length ? this.#fail(entry.calls, thrown) : undefined;

      // With control flow, what the other loaders delivered lands as a warm
      // load's does. Should applying it fail, that is only logged: the caller
      // gets the control flow.
      let failure: { error: unknown } | undefined;

      try {
        this.#applyWanted([...held, ...current], entry.uncommitted);
      } catch (error) {
        if (rejection) logError(loadFailure(locale, route), error);
        else failure = { error };
      }

      this.#release(entry);

      if (undone) this.#settleUndo(undone);

      if (failure) {
        this.#failApply(entry.calls);

        throw failure.error;
      }
      if (rejection) throw rejection.value;

      // A load of params the route no longer asks for, whatever it returned,
      // leaves the activation to the load of the params it asks for. One whose
      // control flow a later call superseded failed: an undo that puts its
      // request back loads it, unless that control flow still covers it.
      const replaced = served.some((request) => !this.#isWanted(request));

      if (!entry.calls.length || replaced || thrown.length) return [];

      if (!entry.severed.size) this.#activate(locale);

      return served.filter(({ loader }) => entry.severed.has(loader));
    });

    // Reported here so a load nobody awaits is still visible. What a resume
    // adopts is a load of its own, which reports itself; control flow a
    // shared fetch threw is reported by the first load it rejects.
    settled.catch((error) => {
      if (rejection) {
        if (this.#reported.has(rejection)) return;

        this.#reported.add(rejection);
      }

      logError(rejection
        ? `Rejecting the load of '${locale}' locale${onRoute} with what the ${loaderName(rejection.loader)} loader threw.`
        : loadFailure(locale, route), error);
    });

    // Resumed once per call: a loader that invalidates what it loads each time
    // it runs would otherwise be fetched again for as long as it keeps doing
    // so, while a call that joined a resumed load still gets its own.
    settled
      .then((severed) => (severed.length && entry.calls.some(({ resumed }) => !resumed) ? this.#resume(entry, locale, route, severed) : undefined))
      .then(outcome.resolve, outcome.reject);

    const settle = () => {
      // Only a settle step that threw before its release skipped the one above.
      this.#inflight.delete(entry);
      this.#release(entry);

      if (!this.#pending.has(promise)) return;

      const next = new Set(this.#pending);
      next.delete(promise);
      this.#pending = next;
    };

    // Also marks the load handled, so one nobody awaits cannot terminate the
    // process; an awaiting caller still receives the rejection.
    promise.then(settle, settle);

    return entry;
  }

  /**
   * Finishes an activating load an invalidation cut `severed` off: it fetches
   * them again, so a trigger's promise that resolves still means its locale
   * is loaded, and control flow the refetch throws rejects it as any load's
   * does. It runs once per call: what severs the refetch of every call it
   * serves is left to the next trigger, as is the locale when the instance
   * was destroyed or reconfigured. Once a
   * later call asked for another locale or route, it waits for the calls since
   * its own to settle: it stands down should the request stay replaced, and
   * resumes should an undo put it back. A load whose params a later request
   * replaced, or whose control flow it superseded, does not get here: an undo
   * that puts it back loads it itself.
   */
  #resume(entry: InflightLoad, locale: Config.Locale, route: string, severed: LoadRequest[]): Promise<void> | undefined {
    if (this.#destroyed || entry.config !== this.#config) return undefined;

    if (this.#superseded(locale) || this.#route !== route) {
      // A resumed call joins a load after the calls it started, so the latest
      // of them is found by its place in the chain, not in the load.
      const last = Math.max(-1, ...entry.calls.map((call) => this.#calls.indexOf(call)));
      const later = last === -1 ? [] : this.#calls.slice(last + 1);

      if (!later.length) return undefined;

      return Promise.all(later.flatMap(({ settled }) => settled ?? [])).then(() => this.#resume(entry, locale, route, severed));
    }

    entry.calls.forEach((call) => { call.resumed = true; });

    return this.#loadSelection(locale, route, entry.key, severed, entry.calls);
  }
}

/**
 * A class declaration cannot annotate its constructor's return type, so the
 * extension pipe's construction-time type lives on this construct signature
 * instead: parser params and output are inferred from `config.parser`, locales
 * are narrowed to the ones the config names, and the returned surface is the
 * instance type folded through the `config.extensions` tuple
 * (`const` keeps it a tuple without `as const` at the call site).
 */
interface I18nConstructor {
  new <const C extends Config.T<any, any> = Config.T<any, any>>(
    config?: C
  ): Extension.Piped<
    I18n<Parser.FromConfig<C>, Parser.OutputFromConfig<C>, Schema.FromConfig<C>, Config.LocalesFromConfig<C>>,
    Extension.FromConfig<C>
  >;
}

// The raw class is deliberately not exported — every consumer constructs
// through the extension-aware signature. The exported name carries both
// meanings: the value is the facade, the type is the un-piped instance.
const I18n = I18nCore as unknown as I18nConstructor;

// An interface, not an alias of the class: a declaration emit names it where
// it would otherwise spell the class out, whose `#private` TypeScript 6 and
// later refuse to write into a consumer's declarations (TS4094).
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- the name is the point
interface I18n<ParserParams extends Parser.Params = any, ParserOutput = string, TranslationSchema = never, LocaleUnion extends string = string> extends I18nCore<ParserParams, ParserOutput, TranslationSchema, LocaleUnion> {}

export { I18n, pagePreload };
export default I18n;
