<script lang="ts">
  import type { AgentId } from '../../shared/bridge'

  let { agent, size = 17 }: { agent: AgentId; size?: number } = $props()
</script>

<span class={agent} style:width="{size}px" aria-hidden="true"></span>

<style>
  span {
    display: inline-block;
    flex-shrink: 0;
    aspect-ratio: 1;
    mask: center / contain no-repeat;
  }
  .codex {
    background: var(--codex);
    mask-image: url('@lobehub/icons-static-svg/icons/codex.svg');
  }
  .antigravity {
    background: var(--antigravity);
    mask-image: url('@lobehub/icons-static-svg/icons/antigravity.svg');
  }
  .claude {
    background: var(--claude);
    mask-image: url('@lobehub/icons-static-svg/icons/claude.svg');
  }
  :global(button.primary) > span { background: currentColor; }
</style>
