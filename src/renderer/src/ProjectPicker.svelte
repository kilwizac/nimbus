<script lang="ts">
  import { Check, ChevronDown, Folder, FolderPlus } from '@lucide/svelte'
  import type { Project } from '../../shared/bridge'

  let { project, projects, inThread, onproject, onfocusin }: {
    project?: Project
    projects: Project[]
    inThread: boolean
    onproject: (path?: string) => void
    onfocusin: () => void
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
  value={project?.path ?? '-'} {onfocusin} onchange={event => choose(event.currentTarget)}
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
        {#if duplicate}<small class="truncate">{item.path}</small>{/if}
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
    min-width: 88px;
    max-width: 180px;
    height: 32px;
    padding: 0 8px;
    background: none;
    border: none;
    border-radius: 8px;
    font-weight: 450;
    letter-spacing: -.01em;
  }
  select:hover { background: var(--hover); }
  select:open { background: #32353b; }
  button { min-width: 0; gap: 6px; }
  button .truncate { max-width: 122px; }
  button :global(svg:first-child), option :global(svg) { color: #c3c8cf; }
  button :global(svg:last-child) { color: var(--muted); }
  select:open button :global(svg:last-child) { transform: rotate(180deg); }
  select::picker(select) {
    position-area: top span-left;
    justify-self: end;
    align-self: end;
    margin: 0 0 8px;
    width: 264px;
    max-height: min(320px, 100% - 16px);
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 6px;
    background: #1c1f26;
    color: var(--text);
    border: 1px solid var(--edge);
    border-radius: 14px;
    box-shadow: 0 8px 24px #0005;
  }
  .heading, .notice { color: var(--muted); font-size: 12px; line-height: 16px; }
  .heading { padding: 7px 10px; font-weight: 500; }
  .notice { padding: 8px 10px; }
  option:not([hidden]) {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 36px;
    margin-top: 2px;
    padding: 6px 10px;
    border-radius: 8px;
    cursor: pointer;
  }
  option .truncate { flex: 1; }
  option small { display: block; font-size: 12px; color: var(--muted); }
  option:hover { background: var(--hover); }
  option:checked { background: #2b3344; }
  option:checked :global(svg) { color: var(--accent); }
  option:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  hr { margin: 6px; border: 0; border-top: 1px solid var(--edge); }
</style>
