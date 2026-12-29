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
    background: var(--text);
    mask: center / contain no-repeat;
  }
  .codex { mask-image: url('@lobehub/icons-static-svg/icons/codex.svg'); }
  .antigravity { mask-image: url('@lobehub/icons-static-svg/icons/antigravity.svg'); }
  .claude {
    mask-image: url('@lobehub/icons-static-svg/icons/claude.svg');
    background: var(--claude);
  }
</style>
