import type { I18n } from './I18n.svelte.js';

export namespace DotNotation {
  export type Input = any;

  export type Output<V = any, K extends keyof V = keyof V> = { [P in K]?: V[K] } | null | V;

  export type T = <I = Input>(input: I, preserveArrays?: boolean, parentKey?: string) => Output<I>;
}

export namespace Logger {
  export type Level = 'error' | 'warn' | 'debug';

  export type Prefix = string;

  export type T = {
    /**
     * `message` arrives prefixed (see `FactoryProps.prefix`); `error` — when
     * present — is the raw thrown value, passed through unformatted so the
     * logger can render its stack or serialize it as it sees fit.
     */
    [key in Logger.Level]: (message: string, error?: unknown) => void;
  };

  export type FactoryProps = {
    /**
     * You can setup your custom logger using this property.
     *
     * @default console
     */
    logger?: Logger.T;
    /**
     * You can manage log level using this property.
     *
     * @default 'warn'
     */
    level?: Logger.Level;
    /**
     * You can prefix output logs using this property.
     *
     * @default '[i18n]: '
     */
    prefix?: Logger.Prefix;
  };
}

export namespace Config {
  export type Locale = Translations.Locales[number];

  /**
   * A locale as the public surface takes and reports it: the locales the config
   * spells, plus any other string. The set is a completion hint, never a
   * constraint — a locale can arrive from a URL, a cookie or an
   * `Accept-Language` header, and a custom `sanitizeLocales` may map an
   * arbitrary input onto a known one.
   */
  export type LocaleInput<L extends string = string> = L | (string & {});

  /** A locale-valued config property; `never` unless it carries a literal. */
  type LocaleProp<C, K extends string> = C extends { [P in K]: infer L extends string } ? L : never;

  type LocaleSources<C> =
    | (C extends { loaders: readonly { locale: infer L }[] } ? LoaderLocales<L> : never)
    | (C extends { translations: infer T } ? keyof T & string : never)
    | LocaleProp<C, 'initLocale'>
    | LocaleProp<C, 'fallbackLocale'>;

  /** A loader's `locale`, spelled as one locale or as several. */
  type LoaderLocales<L> = L extends readonly (infer M)[] ? M : L;

  type ResolveLocales<L> = L extends string ? L : never;

  /**
   * The locales a config type spells – loader locales, `initLocale`, a
   * `fallbackLocale` that is a locale and the keys of `translations`. Plain
   * `Locale` when it spells none, and plain `Locale` as soon as ONE source is
   * dynamic: a half-known set would complete some locales while silently
   * hiding the rest.
   */
  export type LocalesFromConfig<C> = [LocaleSources<C>] extends [never]
    ? Locale
    : ResolveLocales<LocaleSources<C>>;

  export type InitLocale = Locale | undefined;

  export type DefaultLocale = Locale | { readonly [requested: Locale]: Locale | readonly Locale[] } | undefined;

  export type FallbackLocale = Locale | { readonly [locale: Locale]: Locale | readonly Locale[] } | undefined;

  export type FallbackValue = any;

  export type SanitizeLocales = boolean | ((locale: Locale) => Locale);

  export type T<P extends Parser.Params = Parser.Params, O = Parser.Output, S = any> = {
    /**
     * You can use loaders to define your asyncronous translation load. All loaded data are stored so loader is triggered only once – in case there is no previous version of the translation. It can get triggered again when the params its `routes` capture change, once the `config.cache` window elapses, or after `invalidate()` is called. A loader with `cache: false` runs on every load trigger that selects it, except a call handed the token of a `preload()` that ran it.
     */
    loaders?: readonly Loader.LoaderModule[];
    /**
     * Locale-indexed translations, in place before any loader runs. They seed the tables: they record nothing, so the loaders of a namespace they name still run and their data merges in. Useful for static pages and synchronous translations – for example locally defined language names which are the same for all of the language mutations. Hand server-rendered data over with `hydrate()` instead.
     *
     * @example {
     *  "en": {"lang": {"en": "English", "cs": "Česky"}}
     *  "cs": {"lang": {"en": "English", "cs": "Česky"}}
     * }
     */
    translations?: Translations.T;
    /**
     * The locale used when the requested one is served by nothing, the same with `defineI18n()` from `/kit` and with `new I18n(config)`. It never starts a load. With `/kit`, the visitor gets it when neither a translated pathname, `preferredLocale` nor what the visitor's browser asks for names a locale the config serves. Without `/kit`, `setLocale()`, `loadTranslations()` and `preload()` resolve a locale nothing serves to it. A config that states it selects by it alone: `fallbackLocale` then only supplies missing translations, and `/kit` tries neither `initLocale` nor `fallbackLocale`. When it matches no locale served itself, the request changes nothing, and `/kit` takes the first locale served.
     *
     * A map selects per requested locale: a key names a locale to select for, matched by range once none spells it (`sk-SK` reaches `sk`) and passed over when it lists no locale served, `'*'` every locale no key names, and a value the locale to use, or a list of which the first one served is taken. A locale it lists is served only as spelled, with `/kit` too. With `/kit`, a key takes its place beside the locales served in the visitor's own order of preference, for what `preferredLocale` answers as for the header: one the visitor prefers over a locale served selects before it, and so does one that spells a range which a locale served matches only by range (`pt` beside a served `pt-PT`), and a key selects the first locale served it lists that the visitor did not refuse (`q=0`), as does every default, `'*'` included, while the visitor did not refuse every locale the negotiation reads (on a host `domains` lists, its own). A string is short for `{ '*': string }`. A `defaultLocale` that names no locale is not stated.
     *
     * @example { sk: 'cs', '*': 'en' }
     */
    defaultLocale?: DefaultLocale;
    /**
     * The initial locale. With `new I18n(config)`, the constructor loads it right away – leave it out of a config whose instance you `hydrate()` by hand, since its load starts before the hand-off can be applied. With `defineI18n()` from `/kit` it loads nothing: in a config without `defaultLocale`, it is the locale a visitor gets when neither `preferredLocale` nor what the visitor's browser asks for (`Accept-Language`, or `navigator.languages` without a server `load`) names a locale the config serves, and without it, or when it matches no locale served, `fallbackLocale` and then the first locale served take that role.
     *
     * @deprecated State `defaultLocale` instead: it selects the same locale with `/kit` and without it, in place of `fallbackLocale`, and loads nothing. Without `/kit`, start the first load yourself: `i18n.loadTranslations(locale)`, which is the load the constructor started, or the `loadTranslations(locale, route)` your `load` calls. A config that states it is reported at `warn`, once per config: a copy that keeps its `loaders` (or, without them, its `translations`) is the same config.
     */
    initLocale?: InitLocale;
    /**
     * If you set this property, translations are automatically loaded not for current `locale` only, but for this locale as well. In case there is no translation for current `locale`, fallback locale translation is used instead of translation key placeholder. In a config without `defaultLocale`, this is also used as a fallback when unknown locale is set.
     *
     * A map states the fallback per locale: a key names the active locale, matched by range once none spells it (`sk-SK` reaches `sk`, `sk` never `sk-SK`), `'*'` every locale no key names, and a value the locale a missing translation is read in, or a list of them, read in order; an empty list leaves its locale without a fallback. A load of a locale loads the locales listed for it alone. A string selects as `{ '*': string }` does. For an unknown locale, a config without `defaultLocale` reads what the map lists under `'*'`.
     *
     * @example { sk: ['cs', 'en'], '*': 'en' }
     */
    fallbackLocale?: FallbackLocale;
    /**
     * By default, translation key is returned in case no translation is found for given translation key. For example, `t('unknown.key')` will result in `'unknown.key'` output. You can set this output value using this config prop.
     */
    fallbackValue?: FallbackValue;
    /**
     * Defines how locale identifiers are normalized before they key anything – `config.translations`, loaders, the translation tables, `locale`, `fallbackLocale` and every locale you pass in. `true` normalizes to the ISO form, `false` keeps each locale exactly as it was authored, and a function normalizes it your way.
     *
     * @default true
     *
     * @example true
     * 'en-us' => 'en-US'
     *
     * @example false
     * 'en-us' => 'en-us'
     *
     * @example (locale) => locale.toLowerCase()
     * 'en-US' => 'en-us'
     */
    sanitizeLocales?: SanitizeLocales;
    /**
     * Preprocessor strategy or a custom function. Defines, how to transform the translation data immediately after the load. Note that a custom function (like `'none'`) bypasses the dot-notation flattening entirely – its return value is stored as-is, so keys are then looked up exactly as the function produced them.
     * @default 'full'
     *
     * @example 'full'
     * {a: {b: [{c: {d: 1}}, {c: {d: 2}}]}} => {"a.b.0.c.d": 1, "a.b.1.c.d": 2}
     *
     * @example 'preserveArrays'
     * {a: {b: [{c: {d: 1}}, {c: {d: 2}}]}} => {"a.b": [{"c.d": 1}, {"c.d": 2}]}
     *
     * @example 'none'
     * {a: {b: [{c: {d: 1}}, {c: {d: 2}}]}} => {a: {b: [{c: {d: 1}}, {c: {d: 2}}]}}
     */
    preprocess?: 'full' | 'preserveArrays' | 'none' | ((input: Translations.Input) => Translations.Input);
    /**
     * This property defines translation syntax you want to use.
     */
    parser: Parser.T<P, O>;
    /**
     * A key schema — a map of translation key to the payload its message
     * expects (`never` for a message without parameters). It types `t`/`l`:
     * keys autocomplete and a wrong payload is a type error. Left out, the
     * schema the app registers in `SvelteKitI18n.Register` types the
     * instance; stated, it wins over the registry. Only its TYPE is read, so
     * the value may be empty at runtime — as long as it is TYPED, e.g.
     * `{} as TranslationSchema`. A schema whose keys are not a closed set (an
     * open index signature, or no keys at all, as in `schema: {}`) types
     * nothing and keeps the registry out: keys stay plain strings. Read at
     * construction time only: a later `loadConfig()` cannot retype the
     * instance, and an extension typed by a fixed return type erases the
     * instance's type parameters, while one typed by an `Extension.Operator`
     * (`Extension.Generic`) keeps them.
     *
     * @example
     * const i18n = new I18n({ ...config, schema: {} as TranslationSchema });
     */
    schema?: S;
    /**
     * The path the app is served under – SvelteKit's `kit.paths.base`, spelled
     * as it appears in `url.pathname`. Every route handed in (`setRoute()`,
     * `loadTranslations()`) loses it on the way in, on a segment boundary only:
     * under `/repo`, `/repo/about` is `/about` and `/repo` is `/`, while
     * `/repository` and a route without it pass through. So loader `routes`,
     * the `route` a loader receives and the snapshot's route never carry it.
     *
     * @example
     * // .env: PUBLIC_BASE_PATH= (defined even when empty; the build's environment sets it)
     * // svelte.config.js: kit: { paths: { base: process.env.PUBLIC_BASE_PATH ?? '' } }
     * import { PUBLIC_BASE_PATH } from '$env/static/public';
     *
     * const config = { basePath: PUBLIC_BASE_PATH, loaders };
     */
    basePath?: string;
    /**
     * Time in milliseconds the loaded translations stay fresh for. Once a locale's translations are older, the next activating load trigger (`setLocale()`, `setRoute()`, `loadTranslations()`) or `preload()` runs its loaders again; a warm load – `loadTranslations(…, { activate: false })` or `loadNamespace()` – fills the tables without evaluating the window, and a call handed a `preload()`'s token leaves it to that preload. By default, loaded translations never expire – call `invalidate()` (or set a finite `cache`) when your translation source can change at runtime, e.g. a CMS. A loader that states a `cache` of its own is outside the window.
     *
     * Set to `false` when every source caches for itself: each loader that states no `cache` of its own then behaves as one with `cache: false` – see `Loader.LoaderModule['cache']`.
     *
     * @default Number.POSITIVE_INFINITY
     *
     * @tip Set to `0` to treat translations as always stale (refetch on every activating load trigger). That is not `false`: translations still take part in the core's bookkeeping – a warm load fetches them once, and the first activating trigger after `hydrate()` fetches them again, where `false` holds a loader back for the pass the hand-off arrived with.
     */
    cache?: number | false;
    /**
     * Extensions the constructed instance is piped through, left to right.
     * Each extension receives the surface produced so far — the raw `I18n`
     * instance for the first one, the previous extension's output for the
     * next — and returns the surface handed on, so `new I18n(config)`
     * evaluates to the LAST extension's output. Applied by the constructor
     * only; a later `loadConfig()` ignores this property.
     *
     * @example
     * import stores from '@sveltekit-i18n/extension-stores';
     *
     * const { t, locale, loading } = new I18n({ ...config, extensions: [stores] });
     */
    extensions?: readonly Extension.T[];
    /**
     * Custom logger configuration.
     */
    log?: Logger.FactoryProps;
  };
}

declare const preloaded: unique symbol;

export namespace Extension {
  export type Input = any;

  export type Output = any;

  /**
   * An extension is a plain function over the constructed surface. It may
   * augment its input in place and return it, or return a brand-new surface —
   * the constructor just folds the instance through the configured extensions.
   */
  export type T<I = Input, O = Output> = (input: I) => O;

  /**
   * The build-time half of an extension whose output shape depends on the
   * surface it receives. Extend it and express the result through `this`:
   *
   * ```ts
   * interface WithStores extends Extension.Operator {
   *   readonly output: this['input'] & { subscribe(): void };
   * }
   * ```
   *
   * A plain `(input: I) => O` pair cannot carry that dependency. Reading a
   * generic signature instantiates its type parameters at their constraints,
   * so the pipe would fold the constraint rather than the instance and the
   * surface it was handed would be erased.
   */
  export interface Operator {
    readonly input: unknown;
    readonly output: unknown;
  }

  /** Applies an `Operator` to the surface reaching it. */
  export type Apply<O extends Operator, Instance> = (O & { readonly input: Instance })['output'];

  /**
   * An extension typed by an `Operator` instead of by a fixed return type.
   * The brand is type-only and optional, so the function is written as usual:
   *
   * ```ts
   * const withStores: Extension.Generic<WithStores> = (i18n) => ...;
   * ```
   *
   * Its key is a string, so the declaration of an exported extension can
   * spell it. A declaration emitted without `exactOptionalPropertyTypes` adds
   * `| undefined` to the brand, which `Piped` reads past where that option is
   * set.
   */
  export type Generic<O extends Operator> = T & { readonly '~operator'?: O };

  /** The `extensions` tuple carried by a config; `[]` when absent. */
  export type FromConfig<C> = C extends { extensions: infer E extends readonly T[] } ? E : [];

  /**
   * Folds a surface type through an extension tuple, left to right — the
   * construction-time type of `new I18n(config)`. An `Operator`-branded
   * extension is applied to the surface reaching it; a plain one contributes
   * its declared return type, erasing what came before. A non-tuple
   * `extensions` array (or none at all) degrades to the plain instance type.
   */
  export type Piped<Instance, Extensions> = Extensions extends readonly [infer Head, ...infer Rest]
    ? Piped<Head extends { readonly '~operator'?: (infer O extends Operator) | undefined }
      ? Apply<O, Instance>
      : Head extends T<any, infer Out> ? Out : Instance, Rest>
    : Instance;

  /** What a `Documents` detector is told about the value it reads. */
  export type DocumentsContext = { key: Loader.Key; locale: Config.Locale };

  /**
   * Tells whether a translation value is a document of the extension's
   * format. This is the BUILD-TIME half of an extension that renders
   * structured values (a rich-text tree) rather than strings: a schema
   * generator calls it on the objects and lists of the catalogue, seeded or
   * loaded, and the core never does.
   *
   * A document yields the paths of its text leaves, relative to it and
   * dot-joined as `preprocess: 'full'` joins them; anything else yields
   * `null` rather than throwing – translation values are arbitrary data.
   */
  export type Documents = (value: unknown, context: DocumentsContext) => readonly string[] | null;

  /**
   * Builds a `Documents` from options. An extension ships it as a named
   * export beside the extension itself, `documentsFactory` by convention,
   * which a bundle that never reaches it drops.
   */
  export type DocumentsFactory<O = unknown> = (options?: O) => Documents;
}

/**
 * What decides whether a value is wanted: a string equal to the first
 * argument, a `RegExp` that matches it, or a predicate given every argument.
 *
 * - A string matches only the exact same string.
 * - A `RegExp` is tested without state: each test starts at index 0 and never
 *   moves the pattern's `lastIndex`, so a `g` pattern matches anywhere, as one
 *   without the flag does, and a `y` pattern stays anchored at the start.
 * - A predicate matches only when it returns `true`. Where the core evaluates
 *   one (a loader route), anything else it returns, a promise included, is
 *   reported and does not match, as is a throw.
 */
export type Matcher<A extends [string, ...unknown[]]> = string | RegExp | ((...args: A) => boolean);

export namespace Loader {
  export type Key = string;

  export type Locale = Config.Locale;

  /**
   * Anything with a `test` method can act as a route matcher. It receives the
   * bare route path (e.g. `/products/123`) without `config.basePath`.
   *
   * @deprecated Pass a predicate instead: `(route) => matcher.test(route)`.
   * Still honored; scheduled for removal in the next major.
   */
  export type RouteMatcher = {
    test: (route: string) => boolean;
  };

  /**
   * A route: an exact pathname, a `RegExp` or a predicate, each given the bare
   * route path (e.g. `/products/123`) without `config.basePath`, so a matcher
   * built around a full URL has to be wrapped in a predicate that supplies the
   * origin itself.
   */
  export type Route = Matcher<[route: string]> | RouteMatcher;

  /** The named capture groups a route pattern matched, by name. */
  export type Params = Record<string, string>;

  /** The load context every loader is called with. */
  export type Props = {
    /**
     * Sanitized locale this loader run fetches translations for.
     */
    locale: Locale;
    /**
     * Namespace this loader run fetches translations for – one call per
     * namespace, even when the loader names several.
     */
    namespace: Key;
    /**
     * Route the load was triggered for, without `config.basePath`.
     */
    route: string;
    /**
     * The named capture groups of the first route pattern in `routes` that
     * matched `route` – `{}` for a loader without `routes`, for a string route
     * and for a predicate or a `RouteMatcher`. A loader runs again when they change.
     */
    params: Params;
  };

  type LoaderModuleBody = {
    /**
     * Function returning a `Promise` with translation data. You can use it to load files locally, fetch it from your API etc...
     * It must not await a load of the same instance for the route it was called with: that load can be the one waiting for it, which then never settles.
     *
     * Whatever it throws is logged and the rest of the load lands without this loader's data – unless the loader is `required`, whose every throw
     * rejects the load as described below – except SvelteKit's `redirect()` and `error()` below 500,
     * told by their shape: an integer `status` from 300 to 308 with a string `location`, or from 400 to 499 with an object `body`, each an own property
     * of a value that is neither an `Error` of this realm nor tagged `'Error'` (a thrown `Response` fails soft).
     *
     * Those are logged too, and reject the load with the thrown value once its other loaders have settled. The locale does not advance, and the
     * rejected call is undone: its requested locale, route and route params go back to what it replaced – as do those of a call whose control flow it
     * replaced – unless a later call that has not failed came in the meantime. A locale or a route nothing was asked for before stands. The request
     * put back activates at once when its data is already there – or leaves it to its own activating load still in flight, which activates it or
     * fails – and is loaded again otherwise, unless it is the request that failed, or this loader threw for it in the load of a call the undo
     * drops: a failure never runs again by itself. What the other loaders delivered is kept without activating anything; what was
     * fetched for params the route no longer asks for is kept aside, for the trigger that asks for them.
     *
     * An activating load a later call replaced – with another locale, or with other params for this loader, which a route that does not select it
     * asks for none of – resolves without the control flow.
     * Nothing replaces a warm load's, unless it shares the load of an activating call, whose outcome it then gets. What a loader throws is discarded,
     * like its data, when an invalidation, a reconfiguration or `destroy()` severed it before the load settled.
    */
    loader: T;
    /**
    * Define routes this loader should be triggered for. You can use Regular expressions or a predicate too, which matches only when it returns `true` (see `Matcher`). For example `[/\/.ome/]` will be triggered for `/home` and `/rome` route as well (but still only once per set of params, unless the loader sets `cache: false`). The routes are matched without `config.basePath`. Leave this `undefined` in case you want to load this module with any route (useful for common translations).
    *
    * Named capture groups in a route `RegExp` are load parameters: their matches reach the loader as `Props.params`, and the loader runs again when they change, its data replacing what it delivered for the previous ones. Use a non-capturing group (`(?:...)`) where you only need grouping.
    */
    routes?: readonly Route[];
    /**
    * Set to `false` when the loader's source does the caching – a SvelteKit remote `query`, an SWR layer, an HTTP cache. The core then keeps no freshness of its own for it: it runs on every load trigger that selects it – unless a fetch of it for the same params and route is in flight, which it shares – its data is applied each time like any refetch – but for a load a later request superseded, and a `preload()`'s – and `config.cache` does not apply to it – refreshing the source is the app's business. A call handed a `preload()`'s token shows what the preload fetched instead of running it again; what the preload shared from a fetch already in flight is shown, then fetched again. Data hydrated from a snapshot still holds it back for the pass it arrived with, until an activating trigger asks for another locale or route, or a `preload()` runs; `invalidate()` ends that hand-off and discards a fetch of it in flight.
    *
    * A number is this loader's own freshness window in milliseconds, in place of `config.cache`, whatever that is – `false` included. It works as the config's does, for this loader alone: it opens with the loader's first data, and once it elapsed, the next activating load trigger or `preload()` of its locale – or of a locale it is a fallback of – runs the loader again. `Infinity` keeps the loader's data for good under a finite `config.cache`; `0` – or a negative number – refetches on every activating trigger, which is not `false` (see `config.cache`). Anything but a number or `false` is reported and ignored.
    */
    cache?: number | false;
    /**
    * Set to `true` when the app cannot render without this loader's data. Whatever the loader then throws rejects the load, as SvelteKit's control flow does above – the locale does not advance, the rejected call is undone, what the other loaders delivered is kept and the loader runs again on the next load trigger – in every load that selects it: a warm load's, a `preload()`'s and the load of a locale it is a fallback of included.
    *
    * A `redirect()` or an `error()` below 500 still rejects with the thrown value itself. Anything else rejects with a `Loader.RequiredError`, which names the loader's `locale` and `namespace` and carries what was thrown as its `cause`. A loader that returns nothing has answered, and fails nothing. Anything but a boolean is reported and ignored.
    */
    required?: boolean;
  };

  /**
   * What a load rejects with when a `required` loader threw anything but
   * SvelteKit's control flow: an `Error` whose `name` tells it apart – it is
   * no class, so no `instanceof` – naming the loader that failed, with what
   * it threw as its `cause`.
   */
  export type RequiredError = Error & {
    name: 'RequiredLoaderError';
    /** The sanitized locale the loader ran for. */
    locale: Locale;
    /** The namespace the loader ran for. */
    namespace: Key;
    /** What the loader threw, unchanged. */
    cause: unknown;
  };

  /**
   * The namespace a loader loads into, under either name. A union rather than
   * two optional properties so the compiler keeps what one required property
   * gave: a loader names exactly one, and naming both is rejected instead of
   * resolved by a precedence rule.
   */
  type Named =
    | {
      /**
       * Represents the translation namespace. It is used as a translation prefix so it should be module-unique. You can access your translation later using `t('namespace.yourTranslation')`. It shouldn't include `.` (dot) character.
       *
       * Several namespaces may be listed: the loader is then called once per namespace (and per locale), with the one it is loading in `Props.namespace`.
       */
      namespace: Key | readonly Key[];
      key?: never;
    }
    | {
      /**
       * @deprecated Renamed to `namespace`. Still honored; scheduled for removal in the next major.
       */
      key: Key;
      namespace?: never;
    };

  export type LoaderModule = LoaderModuleBody & Named & {
    /**
     * Locale (e.g. `en`, `de`) which is this loader for. Several locales may be listed: the loader is then called once per locale (and per namespace), with the one it is loading in `Props.locale`.
     */
    locale: Locale | readonly Locale[];
  };

  /**
   * A loader module after `resolveLoaders`: one per locale and namespace pair
   * the module names, with its namespace settled under one name and its locale
   * sanitized.
   */
  export type Resolved = LoaderModuleBody & {
    locale: Locale;
    namespace: Key;
    /**
     * Names this loader outside the process that resolved it, derived by base
     * from the loader's locale, namespace and routes – never declared by a
     * loader. Equal for equal content, across processes. `null` when another
     * loader resolves to the same content (a predicate or a `RouteMatcher`
     * contributes its form, not its behavior), so the name would not tell the two apart.
     */
    id: string | null;
  };

  /**
   * A loader a load runs, as `matchLoaders` from `/utils` returns it, with the
   * params its routes yield on the route: `{}` for a loader without `routes`
   * or without a named group.
   */
  export type Match = {
    loader: Resolved;
    params: Params;
  };

  /**
   * What `preload()` resolves to: a token for the next activating call of the
   * same locale and route, which takes it as `{ preloaded }` and shows what the
   * preload fetched instead of fetching it again. It serves one call, of the
   * instance that made it: the first activating call that reads it spends it,
   * whether or not it serves that call. Hold it by reference: it carries no
   * data, and a copy is no token.
   */
  export type Preloaded = { readonly [preloaded]: true };

  /**
   * Loads translation data. Receives the load context (`locale`, `namespace`, `route`, `params`) –
   * loaders that don't need it can simply take no parameters.
   */
  export type T = (props: Props) => Promise<Translations.Input>;
}

export namespace Parser {
  export type Value = any;

  export type Params = Array<unknown>;

  export type Locale = Config.Locale;

  export type Key = Loader.Key;

  export type Output = any;

  /**
   * Called on the `t`/`l` path and nowhere else – never during loading,
   * preprocessing, serialization or hydration. What it returns reaches the
   * caller of `t`/`l` and nothing else: the core does not inspect, transform
   * or serialize it.
   */
  export type Parse<P extends Parser.Params = Parser.Params, O = Output> = (
    /**
     * Translation value from the definitions, read as an own property and
     * already preprocessed. Arbitrary data – a string in the ordinary case and
     * whatever a loader returned otherwise. Never `undefined`: a key resolving
     * to no translation in the active locale nor in the fallback is answered
     * by `fallbackValue`, and this is not called. Must not throw on whatever
     * does arrive.
     */
    value: Value,
    /**
     * The rest arguments of the `t`/`l` call. An argumentless call passes `[]`,
     * never `undefined`; the core neither validates nor fills it in, and a
     * `schema` narrows it at the type level only.
     */
    params: P,
    /**
     * Locale of translated message, normalized by `sanitizeLocales` where that
     * yields one and as the caller spelled it otherwise. Never `undefined` –
     * with no locale there is nothing to look up and this is not called at
     * all.
     */
    locale: Locale,
    /**
     * This key is serialized path to translation (e.g., `home.content.title`)
     */
    key: Key,
  ) => O;

  export type T<P extends Parser.Params = Parser.Params, O = Output> = {
    /**
     * Parse function deals with interpolation of user payload and returns
     * interpolated message. The message FORMAT is the parser's own – syntax,
     * missing-parameter rendering, pluralization, formatting and escaping are
     * out of the core's contract and differ between parsers. What the contract
     * requires is that none of them throws: a parser is a public edge and this
     * package fails soft at its edges.
     */
    parse: Parse<P, O>;
  };

  /** The parser params carried by a config's `parser`; `any` when unknown. */
  export type FromConfig<C> = C extends { parser: T<infer P> } ? P : any;

  /**
   * The parser output carried by a config's `parser`; `string` when unknown.
   * `[unknown] extends [O]` catches both `any` and `unknown` – the former from
   * a parser without a declared output (the `Output` default), the latter from
   * an untyped `parser` value, where inference has no return type to read. A
   * parser producing anything richer must declare its output explicitly (e.g.
   * `Parser.T<Params, HtmlOutput>`).
   */
  export type OutputFromConfig<C> = C extends { parser: T<any, infer O> }
    ? ([unknown] extends [O] ? string : O)
    : string;

  /**
   * What a message parameter accepts, as far as a message can say.
   *
   * `'unknown'` is the top of this lattice, not a conflict marker: merging it
   * with anything yields the other kind. `'date'` covers both date and time
   * formatting and means `Date | number`. `'function'` is a rich-text callback,
   * the shape ICU tags require. `'boolean'` is here for parsers that can prove
   * it – no official parser can, since each compares stringified values.
   */
  export type ParamKind = 'unknown' | 'string' | 'number' | 'boolean' | 'date' | 'function';

  /**
   * One parameter a message expects. Produced by a parser's build-time
   * extractor and consumed by a schema generator, never by the core.
   */
  export type ParamSpec = {
    /**
     * Name the payload is keyed by, already unescaped. It is not necessarily a
     * valid identifier, so a generator has to quote it.
     */
    name: string;
    /**
     * What the parameter accepts; defaults to `'unknown'`. Several kinds mean
     * the message uses the parameter in several ways and any of them is valid.
     */
    kind?: ParamKind | readonly ParamKind[];
    /**
     * Values the message names explicitly – a hint for authoring tools, never
     * an exhaustive set. Every official parser falls back to a default branch
     * for anything unlisted, so this must not be used to close a union. Omit it
     * where the listed values are not values at all (numeric thresholds, plural
     * categories) or mean the opposite (an inequality's operands).
     */
    values?: readonly string[];
    /**
     * Whether the message renders without it; defaults to `false`. A parameter
     * that only some selector branches use is optional – over-approximating
     * here trades a missed error for never demanding a parameter the caller's
     * branch has no use for.
     */
    optional?: boolean;
    /**
     * Selector branches this parameter lives under, outermost first. Lets a
     * generator emit a discriminated payload instead of the flat
     * `optional: true` approximation; a generator that doesn't care can ignore it.
     */
    when?: readonly { param: string; branch: string }[];
  };

  /** Diagnostic context for an extractor. No official parser needs it to extract. */
  export type ExtractContext = {
    key?: Key;
    locale?: Locale;
  };

  /**
   * Reports the parameters a message expects. This is the BUILD-TIME half of
   * the parser contract and is deliberately not a member of `T`: a message
   * scanner attached to the runtime parser object could never be shaken out of
   * a browser bundle. A parser ships it as a separate export instead – one a
   * bundle that never reaches it drops – and the core never calls it.
   *
   * Values that are not messages the parser recognizes yield no parameters
   * rather than throwing – translation leaves are arbitrary data.
   */
  export type ExtractParams = (message: Value, context?: ExtractContext) => readonly ParamSpec[];

  /**
   * Builds an `ExtractParams` from the same options the runtime parser takes.
   * Options decide what a message means – a custom modifier or a disabled tag
   * syntax changes which parameters exist – so a generator has to construct the
   * extractor the way the app constructs its parser.
   */
  export type ExtractParamsFactory<O = unknown> = (options?: O) => ExtractParams;

  /**
   * One selector over a parameter, as far as the message can say: the
   * parameter it renders one of several branches by. A selector over no
   * parameter is not reported, and a match over several selectors at once
   * reports each position as a selector of its own, its branches as the
   * parser projects them. Produced by a parser's build-time extractor and
   * consumed by a catalogue checker, never by the core.
   *
   * A plural category is covered when `branches` includes it; `other` is also
   * covered by a `fallback` whose key is no plural category of the locale (the
   * nameless `*` of MessageFormat 2). An exact-number key (`'=0'`, `'0'`)
   * covers no category of its own. A category no branch covers renders
   * through the catch-all where the selector has one, and through the
   * format's own fallback where it has none.
   */
  export type Selector = {
    /** The selected parameter, as `ParamSpec.name` names it. */
    param: string;
    /**
     * How the branch is chosen: a cardinal plural category, an ordinal one, or
     * the parameter's own value.
     */
    kind: 'plural' | 'ordinal' | 'select';
    /**
     * Every branch key the message states, each by its value, the catch-all
     * included: plural categories such as `'one'`, exact-number keys in the
     * format's own spelling (`'=0'` in ICU, `'0'` in MessageFormat 2), and
     * MessageFormat 2's nameless catch-all as `'*'`. It lists what the
     * message states, never what the locale needs: which plural categories a
     * locale has is `Intl.PluralRules`' to say, in the consumer.
     */
    branches: readonly string[];
    /**
     * The key, as listed in `branches`, of the branch that takes every value
     * no other branch takes: `'other'` for ICU, `'*'` for MessageFormat 2,
     * the key of Fluent's `*[…]` variant, whatever its name. Absent when the
     * selector has none, as curly's has: its `default` is a link of the
     * placeholder's fallback chain, which a payload's `default` precedes, not
     * a branch of the selector.
     */
    fallback?: string;
    /**
     * The enclosing selector branches this selector lives under, outermost
     * first, each `branch` named as the enclosing `Selector` lists it in
     * `branches`. `ParamSpec.when` may spell a branch differently: Fluent's
     * extractor names a default variant `'*'` there.
     */
    when?: readonly { param: string; branch: string }[];
  };

  /**
   * Reports the selectors over a parameter a message states, as far as it can
   * say, so a build-time checker can tell whether each has every branch its
   * locale needs. Like `ExtractParams`, it is the BUILD-TIME half of the
   * parser contract, not a member of `T`, shipped as a separate export the
   * core never calls. It is optional: a parser that ships none has nothing to
   * check.
   *
   * `kinds` names the selector kinds the parser can report; a consumer checks
   * only those, as a message of this parser may hold no other. Values that are
   * not messages the parser recognizes yield no selectors rather than
   * throwing.
   */
  export type ExtractSelectors = ((message: Value, context?: ExtractContext) => readonly Selector[]) & {
    kinds: readonly Selector['kind'][];
  };

  /**
   * Builds an `ExtractSelectors` from the same options the runtime parser
   * takes, as `ExtractParamsFactory` builds an `ExtractParams`.
   */
  export type ExtractSelectorsFactory<O = unknown> = (options?: O) => ExtractSelectors;
}

declare global {
  namespace SvelteKitI18n {
    /**
     * The app's type registry, filled by a generated global script
     * (`interface Register { schema: TranslationSchema }`). Its `schema` types
     * every instance whose config states none, and is the one member the core
     * reads: any other (`tree`, `documents`) is read by the extension it is
     * registered for. Every copy of the core declares it empty, and a library
     * never registers: the registry covers the whole program.
     */
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type
    interface Register {}
  }
}

export namespace Schema {
  /**
   * A schema types calls only when its keys form a specific, closed set. An
   * untyped value, an empty object or an open index signature would otherwise
   * reject every key or demand a payload for keys it knows nothing about, so
   * they degrade to no schema at all.
   */
  type HasClosedKeys<S> = [keyof S & string] extends [never]
    ? false
    : string extends keyof S ? false : true;

  /** `S` when its keys are a closed set, `never` otherwise. A union schema is taken whole. */
  type Closed<S> = [S] extends [object] ? (HasClosedKeys<S> extends true ? S : never) : never;

  /** What a config's `schema` slot holds; `unknown` when it is absent or typed `any`. */
  type Slot<C> = C extends { schema?: infer S } ? S : unknown;

  /** The key schema `SvelteKitI18n.Register` carries; `never` when it carries none to use. */
  export type Registered = SvelteKitI18n.Register extends { schema: infer S } ? Closed<S> : never;

  /**
   * The key schema a config types its instance with; `never` when there is
   * none to use. A slot the config states decides — a closed schema is that
   * schema, one without a closed key set (`{}`) opts out to plain string keys
   * — while an absent slot, or one typed `any` (a plain `Config.T`
   * annotation), reads the registry. A union of configs yields the union of
   * their schemas.
   */
  export type FromConfig<C> = C extends unknown
    ? (unknown extends Slot<C> ? Registered : Closed<Slot<C>>)
    : never;

  /**
   * The key schema an instance was built with; `never` when it carries none.
   * The counterpart of `FromConfig` for code handed a constructed surface
   * rather than a config — an extension typing its own output, for instance.
   *
   * Read off the class type parameter rather than off the shape of `t`: an
   * extension that retypes `t` by intersection leaves a structural read
   * unable to pick the schema out of the intersected signature, while the
   * instance itself stays a member of that intersection.
   */
  export type FromInstance<I> = I extends I18n<any, any, infer S, any> ? S : never;

  /** The keys a schema allows; any string when there is no schema. */
  export type Key<S> = [S] extends [never] ? string : keyof S & string;

  type IsAny<T> = 0 extends 1 & T ? true : false;

  /**
   * `keyof S`, read once per schema. TypeScript rebuilds `keyof` of an object
   * type over every key each time it reads it, and a plain alias of it too;
   * the instantiation of a conditional type is cached per type argument, so
   * each call reads the keys this computed once.
   */
  type Keys<S> = [S] extends [unknown] ? keyof S : never;

  /**
   * What satisfies every key in `K` — see `Params`. The fold runs over the
   * KEYS, so each key's own payload reaches the intersection whole; folding
   * over the payloads instead would collapse a single key's discriminated
   * union to `never` and type the message as parameterless. A key that carries
   * no payload contributes nothing rather than erasing the others, and an
   * empty union stays `never`: no member means no payload, not an
   * unconstrained one.
   */
  type BoxedPayload<S, K extends string> = K extends Keys<S>
    ? [Exclude<S[K], undefined>] extends [never] ? never : (payload: Exclude<S[K], undefined>) => void
    : never;

  /** Whether a key in `K` marks its payload optional; `boolean` when only some do. */
  type OptionalOf<S, K extends string> = K extends Keys<S> ? (undefined extends S[K] ? true : false) : never;

  /**
   * The payloads fold into their intersection by inference: `V` stands as the
   * parameter in the false branch of a conditional deferred on `V` itself, so
   * a union of functions contributes each parameter as a contravariant
   * candidate, and those combine into their intersection. Once `V` is
   * inferred, that conditional reads `unknown` or `never`, so the union is
   * never related to the intersection itself. Matched against a function over
   * the intersection instead, the union would relate the intersection to each
   * payload, which for a key outside the schema, typed over every key, costs
   * time about cubic in their number.
   */
  type PayloadOf<S, K extends string> = [BoxedPayload<S, K>] extends [never]
    ? never
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- both `infer V` declare one type parameter
    : BoxedPayload<S, K> extends (infer V extends unknown ? unknown : (payload: infer V) => void) ? V : never;

  /**
   * The parser's own params minus the payload slot the schema takes over. A
   * params tuple that is unknown or open-ended contributes no trailing slots –
   * keeping its rest open would let any number of junk arguments through.
   */
  type Trailing<P extends Parser.Params> = number extends P['length']
    ? []
    : P extends readonly [unknown?, ...infer R] ? R : [];

  /**
   * The payload argument, spliced into slot 0 of the parser's params so the
   * parser's trailing slots (ICU `formats`, for instance) survive. A payload
   * that carries no value marks a message without parameters; one with no
   * REQUIRED property, or one the schema marks `Optional`, may be omitted.
   * A schema value of `any` keeps the slot unchecked rather than forbidding it.
   */
  export type Payload<P extends Parser.Params, V, Optional extends boolean = false> = IsAny<V> extends true
    ? [payload?: any, ...Trailing<P>]
    : [V] extends [void | null]
      ? [payload?: undefined, ...Trailing<P>]
      // eslint-disable-next-line @typescript-eslint/no-empty-object-type
      : true extends Optional | ({} extends V ? true : never)
        ? [payload?: V, ...Trailing<P>]
        : [payload: V, ...Trailing<P>];

  /**
   * Rest params for `key` — the parser's own params when there is no schema.
   * A union of keys takes the INTERSECTION of their payloads, since one call
   * has to satisfy every key it might be.
   */
  export type Params<S, K extends string, P extends Parser.Params> = [S] extends [never]
    ? P
    : [K] extends [Keys<S>]
      ? Payload<P, PayloadOf<S, K>, OptionalOf<S, K>>
      : P;
}

export namespace Snapshot {
  /**
   * A loader that delivered on the instance a snapshot was taken of: its
   * `Loader.Resolved.id`, and the signature of the route params it delivered
   * for – left out when its routes captured none.
   */
  export type LoadRecord = { id: string; signature?: string };

  /**
   * What `snapshot({ records: true })` returns and `hydrate()` applies. Plain
   * data throughout – strings, arrays and plain objects – so `devalue`, the
   * serializer SvelteKit hands load data to, accepts it. Its locales are held
   * sanitized and are not sanitized again, and `locale` and `route` are applied
   * as they are, so take it from the server: the whole envelope from
   * `snapshot({ records: true })`, or for a plain hand-off the data of
   * `snapshot()` with the server's `i18n.locale`.
   */
  export type Envelope = {
    /** What the instance held for its active locale and the fallback locale, shaped like `config.translations`. */
    translations: Translations.SerializedTranslations;
    /**
     * The loaders that delivered, which `hydrate()` keeps from running again
     * for the same params – one with `cache: false` only for the pass the
     * envelope arrived with. Without it, the data is handed over as plain data:
     * it keeps every loader without params of every namespace it names from
     * running, and holds one with `cache: false` back for that pass.
     */
    records?: LoadRecord[];
    /**
     * What was seeded into the namespace of a recorded loader or of one whose
     * routes capture params – repeated where `translations` carries the
     * namespace, and carried where the payload leaves it out, so that it
     * outlives the delivery the loader's next fetch replaces. Read with
     * `records` only.
     */
    seeds?: Translations.SerializedTranslations;
    /** The active locale. */
    locale?: string;
    /** The current route, without `config.basePath`. */
    route?: string;
  };
}

export namespace Translations {
  export type Locales<T = string> = T[];

  export type SerializedTranslations = LocaleIndexed<DotNotation.Input>;

  /**
   * What `t`/`l` yield. The parser's output on the paths that reach the parser,
   * and a plain string on the misses: `''` for an empty key or no locale, the
   * key itself for a missing translation. Two paths hand back data unchecked:
   * a configured `fallbackValue`, and the stored value while the config
   * carries no parser. `O` is `string` for every parser that returns one,
   * which collapses the union everywhere it is not needed.
   */
  export type Translated<O> = O | string;

  export type TranslationFunction<P extends Parser.Params = Parser.Params, O = string, S = never> = <K extends Schema.Key<S>>(key: K, ...restParams: Schema.Params<S, K, P>) => Translated<O>;

  export type LocalTranslationFunction<P extends Parser.Params = Parser.Params, O = string, S = never, L extends string = string> = <K extends Schema.Key<S>>(locale: Config.LocaleInput<L>, key: K, ...restParams: Schema.Params<S, K, P>) => Translated<O>;

  export type Input<V = any> = { [K in any]: Input<V> | V };

  export type LocaleIndexed<V> = { [locale: string]: V };

  export type T<V = any> = LocaleIndexed<Input<V>>;
}
