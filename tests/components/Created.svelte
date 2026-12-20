<script lang="ts" generics="T">
  // Runs `create` while the component renders, as an app that builds its
  // instance in a component's script does.
  let { create }: { create: () => T } = $props();

  // svelte-ignore state_referenced_locally
  create();
</script>
