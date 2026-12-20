import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

/** A full collection, once pending jobs let go of what they hold; `undefined` on a runtime that gives a script none. */
export const collectGarbage: (() => Promise<void>) | undefined = (() => {
  try {
    setFlagsFromString('--expose-gc');

    const gc = runInNewContext('gc') as () => void;

    return async () => {
      await new Promise((resolve) => { setTimeout(resolve); });
      gc();
    };
  } catch {
    return undefined;
  }
})();

export const filterTranslationKeys = (localeTranslation: any, keys: string[]) => keys.reduce((a, key) => ({
  ...a,
  ...Object.keys(localeTranslation).filter((k:string) => `${k}`.startsWith(`${key}.`)).reduce((acc, k) => ({ ...acc, [k]: localeTranslation[k] }), {}),
}),
{},
);
