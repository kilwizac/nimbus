<script lang="ts">
  import { ArrowRight, ArrowRightFromLine, GitBranch, Terminal } from '@lucide/svelte'
  import type { HandoffMode, HandoffSuggestion } from '../../shared/bridge'
  import { agents, contextModes } from './workspace'
  import AgentIcon from './AgentIcon.svelte'

  let {
    suggestions,
    onaccept,
    onreview,
    ondismiss
  }: {
    suggestions: HandoffSuggestion[]
    onaccept: (suggestion: HandoffSuggestion, sendNow: boolean) => void
    onreview: (suggestion: HandoffSuggestion) => void
    ondismiss: (id: string) => void
  } = $props()

  function modeLabel(mode: HandoffMode): string {
    switch (mode) {
      case 'fork': return 'Full history'
      case 'cold-read': return contextModes['cold-read'].label
      case 'full': return contextModes.full.label
      case 'capsule': return contextModes.relay.label
    }
  }
</script>

{#if suggestions.length > 0}
  <section class="suggestions" aria-label={suggestions.length === 1 ? 'Handoff suggestion' : 'Handoff suggestions'}>
    {#each suggestions as suggestion (suggestion.id)}
      <div class="item">
        <header>
          <span class="requester">
            <ArrowRightFromLine size={15} />
            <AgentIcon agent={suggestion.fromAgent} size={15} />
            <strong>{agents[suggestion.fromAgent].name}</strong>
            <span class="muted">suggests a handoff</span>
          </span>
          <div class="badges">
            {#if suggestion.targetAgent}
              <span class="badge">
                <ArrowRight size={12} />
                {#if suggestion.targetAgent === 'claude-terminal'}
                  <Terminal size={13} />
                  <span>Claude Code terminal</span>
                {:else}
                  <AgentIcon agent={suggestion.targetAgent} size={13} />
                  <span>{agents[suggestion.targetAgent].name}</span>
                {/if}
              </span>
            {/if}
            {#if suggestion.mode}
              <span class="badge" data-tone={suggestion.mode === 'cold-read' ? 'accent' : undefined}>
                {modeLabel(suggestion.mode)}
              </span>
            {/if}
            {#if suggestion.isolateWorktree}
              <span class="badge">
                <GitBranch size={12} />
                <span>Worktree</span>
              </span>
            {/if}
          </div>
        </header>

        <div class="body">
          {#if suggestion.goal.trim()}
            <p class="goal">{suggestion.goal}</p>
          {/if}
          {#if suggestion.reason.trim()}
            <p class="reason">{suggestion.reason}</p>
          {/if}
        </div>

        <footer>
          <button type="button" class="ui-button" onclick={() => ondismiss(suggestion.id)}>Dismiss</button>
          <button type="button" class="ui-button" onclick={() => onreview(suggestion)}>Review &amp; edit…</button>
          <button type="button" class="ui-button primary" onclick={() => onaccept(suggestion, true)}>Hand off now</button>
        </footer>
      </div>
    {/each}
  </section>
{/if}

<style>
  .suggestions {
    width: var(--content);
    margin: 0 auto 12px;
    max-height: 36dvh;
    overflow-y: auto;
    overscroll-behavior: contain;
    flex: none;
    display: flex;
    flex-direction: column;
    border-radius: var(--radius-xl);
    background: var(--panel);
    border: 1px solid var(--line);
    user-select: text;
    overflow-wrap: anywhere;
  }
  .item {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-3) var(--space-4);
  }
  .item + .item { border-top: 1px solid var(--line); }
  header, .requester, .badges, .badge, footer {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  header {
    justify-content: space-between;
    flex-wrap: wrap;
    font-size: var(--text-sm);
    color: var(--muted);
  }
  .requester { flex-wrap: wrap; }
  .requester > :global(svg:first-child) { color: var(--accent); }
  .requester strong { color: var(--text); font-weight: 560; }
  .muted { color: var(--muted); }
  .badges { flex-wrap: wrap; gap: 6px; }
  .badge {
    gap: 5px;
    padding: 2px 8px;
    border-radius: var(--radius-sm);
    background: var(--surface);
    border: 1px solid var(--line);
    color: var(--text);
    font-size: var(--text-sm);
    font-weight: 500;
    white-space: nowrap;
  }
  .badge[data-tone="accent"] { color: var(--accent); }
  .body {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }
  .goal {
    color: var(--text);
    font-size: var(--text-body);
    font-weight: 520;
    line-height: 1.45;
  }
  .reason {
    color: var(--muted);
    font-size: var(--text-sm);
    line-height: 1.45;
  }
  footer {
    justify-content: flex-end;
    flex-wrap: wrap;
    padding-top: var(--space-1);
    user-select: none;
  }
</style>
