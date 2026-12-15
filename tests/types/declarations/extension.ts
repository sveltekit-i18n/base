import { I18n, type Extension } from '@sveltekit-i18n/base';

type Inner<I> = { readonly inner: I };

interface Wrap extends Extension.Operator {
  readonly output: Inner<this['input']>;
}

const wrapping = () => (<I>(inner: I) => ({ inner })) as (<I>(inner: I) => Inner<I>) & Extension.Generic<Wrap>;

// An extension built by a factory, as the official ones are: its declaration
// spells the intersection out, the operator's brand included.
export const wrap = wrapping();

export const i18n = new I18n({
  parser: { parse: (_value: unknown, _params: unknown[], _locale: string, key: string) => key },
  schema: {} as { greeting: never },
  extensions: [wrap],
});

// The pipe applies the operator to the instance reaching it, schema included.
void i18n.inner.t('greeting');
// @ts-expect-error A key outside the schema.
void i18n.inner.t('farewell');
