import { I18n } from '@sveltekit-i18n/base';

import { wrap } from '#emitted/extension';

// The extension as another program reads it: from its emitted declaration,
// under an option its author did not set.
const i18n = new I18n({
  parser: { parse: (_value: unknown, _params: unknown[], _locale: string, key: string) => key },
  schema: {} as { greeting: never },
  extensions: [wrap],
});

void i18n.inner.t('greeting');
// @ts-expect-error A key outside the schema.
void i18n.inner.t('farewell');
