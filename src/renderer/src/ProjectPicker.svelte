<script lang="ts">
  import { Check, ChevronDown, Folder, FolderPlus } from '@lucide/svelte'
  import type { Project } from '../../shared/bridge'

  let { project, projects, inThread, onproject }: {
    project?: Project
    projects: Project[]
    inThread: boolean
    onproject: (path?: string) => void
  } = $props()

  function choose(select: HTMLSelectElement) {
    const path = select.value
    // The browse action isn't a selection. Keep the current folder if the dialog is cancelled.
    if (!path) select.value = project?.path ?? '-'
    onproject(path)
  }
</script>

<select aria-label="Project" title={project?.path ?? 'Open project'}
  aria-describedby={inThread ? 'project-switch-notice' : undefined}
  value={project?.path ?? '-'} onchange={event => choose(event.currentTarget)}
  onkeydown={event => {
    // Dismissing the menu must not also stop a running thread.
    if (event.key === 'Escape' && event.currentTarget.matches(':open')) event.stopPropagation()
  }}>
  <button>
    <Folder size={16} />
    <span class="truncate">{project?.name ?? 'Open project'}</span>
    <ChevronDown size={14} />
  </button>
  <div class="heading">Projects</div>
  {#if !project}<option value="-" disabled hidden>Choose a project</option>{/if}
  {#each projects as item (item.path)}
    {const duplicate = $derived(projects.some(other => other.name === item.name && other.path !== item.path))}
    <option value={item.path} title={item.path}>
      <Folder size={16} />
      <span class="truncate">
        {item.name}
        {#if duplicate}<small>{item.path}</small>{/if}
      </span>
      {#if project?.path === item.path}<Check size={16} />{/if}
    </option>
  {/each}
  {#if projects.length}<hr />{/if}
  <option value=""><FolderPlus size={16} />{project ? 'Open another project…' : 'Open project…'}</option>
  {#if inThread}<div class="notice" id="project-switch-notice">Changing projects starts a new session.</div>{/if}
</select>

<style>
  select, select::picker(select) { appearance: base-select; }
  select::picker-icon, option::checkmark { display: none; }
  select {
    flex-shrink: 1.25;
    min-width: 110px;
    max-width: min(420px, 48%);
    height: 32px;
    padding: 0 10px;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: var(--radius-md);
    font-weight: 560;
    letter-spacing: -.01em;
    -webkit-app-region: no-drag;
  }
  select:hover { background: var(--surface); border-color: var(--edge); }
  select:open { background: var(--selected); border-color: var(--edge-strong); }
  button { min-width: 0; width: 100%; gap: var(--space-2); }
  button :global(svg:first-child) { color: var(--accent); }
  option :global(svg) { color: var(--muted); }
  button :global(svg:last-child) { color: var(--muted); margin-left: auto; }
  select:open button :global(svg:last-child) { transform: rotate(180deg); }
  select::picker(select) {
    position-area: bottom span-right;
    justify-self: start;
    align-self: start;
    margin: 6px 0 0;
    width: max-content;
    min-width: 240px;
    max-width: 380px;
    max-height: min(400px, 100% - 16px);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: var(--space-1);
    font-size: var(--text-body);
    background: var(--surface);
    color: var(--text);
    border: 1px solid var(--edge);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-popover);
  }
  .heading, .notice { color: var(--muted); font-size: var(--text-sm); line-height: 18px; padding: 8px 10px; }
  .heading { font-weight: 550; }
  /* The notice wraps to the list's width instead of widening it. */
  .notice { width: 0; min-width: 100%; white-space: normal; }
  option:not([hidden]) {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 34px;
    margin-top: 1px;
    padding: 6px 10px;
    border-radius: var(--radius-md);
    cursor: pointer;
  }
  option .truncate { flex: 1; }
  option small { display: block; font-size: var(--text-sm); color: var(--muted); white-space: normal; overflow-wrap: anywhere; }
  option:hover { background: var(--hover); }
  option:checked { background: var(--selected); }
  option:checked :global(svg) { color: var(--accent); }
  option:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
  hr { margin: 4px; border: 0; border-top: 1px solid var(--edge); }
</style>
