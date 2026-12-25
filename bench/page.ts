import { I18n, type Loader } from '@sveltekit-i18n/base';
import { defineI18n } from '@sveltekit-i18n/base/kit';
import { flushSync, mount, unmount } from 'svelte';
import { afterAll, expect, it } from 'vitest';
import { builtinEnvironments } from 'vitest/runtime';

import { collect, timeAsync } from './collect.js';
import { loaders, log, n, parser, table } from './data.js';

const record = collect(import.meta.filename);

const KEYS = 10_000;

// A DOM for this file alone: as the environment of the file, it would resolve
// the modules for a browser, and the rows could not be written.
const dom = await builtinEnvironments['happy-dom'].setup(globalThis, {});

// Imported once the DOM is there: a compiled component reads `window` as its
// module is evaluated.
const { default: Page } = await import('./Page.svelte');

afterAll(() => dom.teardown(globalThis));

// A tab's first page in the browser without a hand-off to hydrate (no server
// load, `ssr = false`): the root layout's load, then its mount, until the
// first commit settled. The time row leaves the load out: it measures what the
// commit adds to the paint.
it('the first page in the browser', async () => {
  const data = table(KEYS, 'namespaces');
  let runs = 0;

  const load = async () => {
    const wiring = defineI18n({
      parser,
      log,
      loaders: [
        ...loaders(data),
        { locale: 'en', namespace: 'live', cache: false, loader: async () => ({ runs: `${++runs}` }) },
      ],
    });

    return { use: wiring.use, data: await wiring.load({ url: new URL('https://x.test/'), params: {}, route: { id: '/' }, data: null }) };
  };

  const commit = async ({ use, data: loaded }: Awaited<ReturnType<typeof load>>) => {
    const component = mount(Page, { target: document.body, props: { use, data: loaded } });

    flushSync();

    while (loaded.i18n.loading) await new Promise((resolve) => setImmediate(resolve));

    void unmount(component);

    return loaded.i18n;
  };

  const i18n = await commit(await load());

  expect([i18n.locale, i18n.t('ns0.k0')]).toEqual(['en', 'v0']);
  record('loader runs of a cache: false loader, a first page in the browser without a hand-off', 'count', 'runs', runs);

  let page: Awaited<ReturnType<typeof load>>;

  record(`the first page in the browser without a hand-off, its first commit until settled (${n(KEYS)} keys)`, 'time', 'ms', await timeAsync(() => commit(page), { setup: async () => { page = await load(); } }));
}, 600_000);

// The data file of a prerendered page is its page render's data, tables included.
it('a navigation to a prerendered page', async () => {
  const data = table(1_000, 'namespaces');
  let runs = 0;

  const config = {
    parser,
    log,
    loaders: loaders(data, ['en', 'cs']).map((descriptor) => ({ ...descriptor, loader: async (props: Loader.Props) => { runs += 1; return descriptor.loader(props); } })),
  };
  const { load } = defineI18n(config);

  const visit = async (locale: string) => {
    const path = `/${locale}`;
    const built = new I18n(config);

    await built.loadTranslations(locale, path);
    runs = 0;

    return load({ url: new URL(`https://x.test${path}`), params: {}, route: { id: path }, data: { i18n: { ...structuredClone(built.snapshot({ records: true })), preferred: true } } });
  };

  expect((await visit('en')).i18n.locale).toBe('en');

  const { i18n } = await visit('cs');

  await i18n.loadTranslations('cs', '/cs');
  expect(i18n.t('ns0.k0')).toBe('v0');
  record('loader runs of a navigation to a prerendered page in another locale (50 loaders)', 'count', 'runs', runs);
}, 600_000);
