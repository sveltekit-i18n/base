import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { compile } from '../utils/tsc.js';

const PROGRAM = resolve(dirname(fileURLToPath(import.meta.url)), '../types/declarations');

// The program under tests/types/declarations/ compiles the build, so it runs
// after `npm run build`, as `npm test` does. It emits beside itself, where the
// package still resolves by its name, into a directory of its own per run.
describe('the declarations of an app', () => {
  it('emit for an exported extension typed by an `Operator`, and pipe where another program reads them', async () => {
    const out = await mkdtemp(join(PROGRAM, '.emit-'));

    try {
      expect(await compile('declarations/tsconfig.json', '--outDir', out)).toBe('');

      await writeFile(join(out, 'tsconfig.json'), JSON.stringify({
        extends: '../../registry/tsconfig.base.json',
        compilerOptions: {
          exactOptionalPropertyTypes: true,
          paths: { '#emitted/*': ['./*'] },
        },
        files: ['../exact.ts'],
      }));

      expect(await compile(join(out, 'tsconfig.json'))).toBe('');
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  }, 60_000);
});
