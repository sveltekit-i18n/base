import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

import { I18n } from '@sveltekit-i18n/base';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { stringify, uneval } from 'devalue';
import { build, type Rolldown } from 'vite';
import { expect, it } from 'vitest';

import { sourceImports, SRC } from '../vitest.config.js';

import { collect } from './collect.js';
import { loaders, log, n, parser, table } from './data.js';

const record = collect(import.meta.filename);

const KEYS = 10_000;

// The tree measured, as `vitest.bench.config.ts` aliases it.
const source = resolve(process.env.BENCH_SOURCE ?? SRC);

it('the SSR hand-off', async () => {
  const i18n = new I18n({ parser, log, loaders: loaders(table(KEYS, 'namespaces')) });

  await i18n.loadTranslations('en', '/');
  expect(Object.keys(i18n.translations.en)).toHaveLength(KEYS);

  const snapshot = i18n.snapshot({ records: true });

  // A page render embeds the server's data with `uneval`; prerendering also
  // writes it to the page's `__data.json` with `stringify`, which a client-side
  // navigation fetches.
  record(`snapshot({ records: true }) as a page render embeds it (${n(KEYS)} keys)`, 'size', 'B', uneval(snapshot).length);
  record(`snapshot({ records: true }) as a prerendered __data.json holds it (${n(KEYS)} keys)`, 'size', 'B', stringify(snapshot).length);
});

it('the SSR hand-off of a locale and its fallback', async () => {
  const whole = table(KEYS, 'namespaces');
  // Tables of its own: `devalue` writes an object two locales share once.
  const complete = table(KEYS, 'namespaces');
  const half = Object.fromEntries(Object.entries(complete).map(([namespace, keys]) => [
    namespace,
    Object.fromEntries(Object.entries(keys as Record<string, string>).filter((_, index) => index % 2 === 0)),
  ]));

  for (const [catalogue, active] of [['complete', complete], ['half-translated', half]] as const) {
    const i18n = new I18n({
      parser,
      log,
      fallbackLocale: 'en',
      loaders: [...loaders(active, ['cs']), ...loaders(whole)],
    });

    await i18n.loadTranslations('cs', '/');
    expect(Object.keys(i18n.translations.en)).toHaveLength(KEYS);

    for (const fallbacks of ['whole', 'missing'] as const) {
      const snapshot = i18n.snapshot({ records: true, fallbacks });
      const called = fallbacks === 'whole' ? 'snapshot({ records: true })' : `snapshot({ records: true, fallbacks: '${fallbacks}' })`;

      record(`${called} of a ${catalogue} locale and its fallback as a page render embeds it (${n(KEYS)} keys)`, 'size', 'B', uneval(snapshot).length);
      record(`${called} of a ${catalogue} locale and its fallback as a prerendered __data.json holds it (${n(KEYS)} keys)`, 'size', 'B', stringify(snapshot).length);
    }
  }
});

/**
 * What a browser bundle of `entry`, or of the `names` an app imports from it,
 * ships, minified: built by Vite with the Svelte plugin, as a SvelteKit app
 * builds it, so the rune modules, which the package ships uncompiled, compile
 * as there and the server-only code `BROWSER` guards is dropped as there.
 * `svelte` is the consumer's, so it is left out.
 */
const bundle = async (entry: string, names?: string) => {
  const input = '\0entry';
  const { output: [chunk, ...rest] } = await build({
    configFile: false,
    envFile: false,
    logLevel: 'silent',
    resolve: { alias: sourceImports('client', source) },
    plugins: [
      svelte({ configFile: false }),
      ...(names ? [{ name: 'entry', resolveId: (id: string) => (id === input ? id : null), load: (id: string) => (id === input ? `export { ${names} } from ${JSON.stringify(resolve(source, entry))};` : null) }] : []),
    ],
    build: { write: false, minify: true, modulePreload: false, rolldownOptions: { input: names ? input : resolve(source, entry), preserveEntrySignatures: 'strict', external: [/^svelte($|\/)/] } },
  }) as Rolldown.RolldownOutput;

  expect(rest).toEqual([]);

  const { code } = chunk;

  expect(code).not.toMatch(/\$state|\$derived|\$effect/);

  return Buffer.from(code);
};

it('the browser bundle', async () => {
  for (const [name, entry] of [['the entry', 'index.ts'], ['/utils', 'exports/utils.ts'], ['/kit', 'exports/kit.ts']]) {
    const contents = await bundle(entry);

    record(`browser bundle of ${name}, minified`, 'size', 'B', contents.length);
    record(`browser bundle of ${name}, minified and gzipped`, 'size', 'B', gzipSync(contents).length);
  }

  // An app without translated pathnames imports `defineI18n` alone.
  const wiring = await bundle('exports/kit.ts', 'defineI18n');

  record('browser bundle of defineI18n alone, minified', 'size', 'B', wiring.length);
  record('browser bundle of defineI18n alone, minified and gzipped', 'size', 'B', gzipSync(wiring).length);
});
