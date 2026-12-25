<script lang="ts">
  import type { I18n } from '../../src/index.js';

  // A pending `await` that reads no `t` (a search), and `t` and `l` outside
  // it, both held from the script.
  let { i18n, wait, query }: { i18n: I18n; wait: () => Promise<void>; query: { current: string } } = $props();

  // svelte-ignore state_referenced_locally
  const { t, l } = i18n;

  const search = async (text: string) => {
    await wait();

    return `results for ${text}`;
  };
</script>

<svelte:boundary>
  <p>{await search(query.current)}</p>

  {#snippet pending()}<p>pending</p>{/snippet}
</svelte:boundary>
<i>{t('greeting')}</i>
<b>{l(i18n.locale, 'greeting')}</b>
