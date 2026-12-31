import type { OrcaFrameApi } from 'orca/frame'
import type { Disposable, PluginEvents } from 'orca/host'
import type { AgentSkillStatus, InstructionPreview, InstructionsView, McpServerView, McpToolAction, McpToolId, McpToolStatus, McpToolTest, McpToolVersion, PluginUpdate } from './protocol'
import { translate } from './i18n'
import { agentSkillIds, type AgentSkillId } from './protocol'
import { skillGroups, skills, defaultSkills, updateWorkflowPreset, updateWorkflowSkills, workflowSkills, workflowUpdateDiff, type SkillId, type SkillChoices } from './instructions-preset'

const stateLabels = {
  connected: 'Connected', unconnected: 'Not connected', migration: 'Using legacy rules file',
  overridden: 'AGENTS.override.md is active', unavailable: 'Instruction file unavailable',
}
const targetLabels = { codex: 'Codex', claude: 'Claude Code' }
const knownErrors = [
  'No default agent is available in this workspace. Check Orca Settings → Agents.',
  'Launch status is unknown. Check the workspace before trying again.',
  'Open a workspace before launching an Agent.', "Allow Agent launch in this plugin's access review first.",
  'Instructions changed on disk. Refresh and try again.', 'Save shared instructions before connecting an account.',
  'This account is no longer available.', 'This instruction file cannot be connected. Refresh and try again.',
  'Close the Markdown code block or comment in CLAUDE.md before connecting.', 'Instruction path is unavailable or contains a link.',
  'Instruction file is unavailable or too large.', 'Instruction files must be UTF-8 Markdown.',
]
const toolActionNames: readonly McpToolAction[] = ['install', 'update', 'uninstall']
const mcpTools: readonly { id: McpToolId; server: string; name: string; repo: string }[] = [
  { id: 'vs-mcp', server: 'visual-studio', name: 'VS MCP', repo: 'https://github.com/renhaoyeh/vs-mcp' },
  { id: 'rl-devtools', server: 'rl-devtools', name: 'RL DevTools', repo: 'https://github.com/rldev2/rl-devtools' },
]
const toolStateLabels = {
  installed: 'Installed', partial: 'Needs attention', missing: 'Not installed', unsupported: 'Not supported',
}
const skillControls = {
  missing: { label: 'Not installed', action: 'install' },
  installed: { label: 'Installed', action: 'uninstall' },
  modified: { label: 'Modified locally', action: null },
  unavailable: { label: 'Unavailable', action: null },
} satisfies Record<AgentSkillStatus['state'], { label: string; action: 'install' | 'uninstall' | null }>
const agentSkillDescriptions = {
  'mantis-triage': 'Prioritizes MantisBT issues and summarizes reopened reports without changing them.',
  'mantis-resolve': 'Prepares the MantisBT Resolve form from your fix and test results for review.',
  'mantis-update': 'Prepares changes to an existing MantisBT issue for review.',
  'mantis-link': 'Checks relationships between MantisBT issues and prepares changes for review.',
} satisfies Record<AgentSkillId, string>
const macKeysRelease = 'https://github.com/renhaoyeh/mac-keys/releases/latest'
const pluginRepo = 'https://github.com/renhaoyeh/orca-plugin'
const skillSource = 'https://github.com/cursor/plugins/blob/ab87fbc2134ca71833bfb23e44ac4cb398960053/harness/pstack/claude-code/skills'
// GitHub mark from Octicons (MIT).
const githubMark = '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"/></svg>'
const serverStateLabels = { on: 'On', partial: 'Partly off', off: 'Off' }
const testFailures = {
  'not-installed': 'Not installed', 'no-response': 'No response', 'invalid-response': 'Invalid response',
}
const pluginStatusLabels: Record<string, string> = { running: 'Running', idle: 'Idle' }
const pluginStatusLabel = (status: string) => pluginStatusLabels[status] ?? status.charAt(0).toUpperCase() + status.slice(1)
const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

export function createInstructionsPanel({
  frame, signal, draw,
}: {
  frame: Pick<OrcaFrameApi, 'locale' | 'plugin' | 'shell'> & {
    on(event: 'agent.status.changed', handler: (payload: PluginEvents['agent.status.changed']) => void): Disposable
  }
  signal: AbortSignal
  draw: (html: string) => void
}) {
  const { plugin } = frame
  const t = (key: string) => escapeHtml(translate(key, frame.locale))
  let current: InstructionsView | undefined
  let preview: InstructionPreview | undefined
  let toolStatuses: McpToolStatus[] = []
  let agentSkills: AgentSkillStatus[] = []
  let showWindowsTools = false
  let versions: McpToolVersion[] = []
  let pluginUpdate: PluginUpdate = { kind: 'current', installed: undefined }
  let mcpServers: McpServerView[] = []
  const toolTests: Partial<Record<McpToolId, McpToolTest>> = {}
  let tab: 'general' | 'pstack' | 'skills' = 'general'
  const pendingSkills = new Map<AgentSkillId, 'install' | 'uninstall'>()
  let othersOpen = true
  const expandedSkills = new Set<string>(['Core workflow', 'Use when relevant', 'Advanced skills'])
  let testing: McpToolId | undefined
  let busy = false
  let refreshId = 0
  let draftState: { kind: 'template' | 'settings'; choices: SkillChoices } | undefined
  let stale = false
  let error = ''
  let notice = ''
  // Installs and updates run in an agent session this panel starts; reload whenever one of those finishes a turn.
  const launchedTabs = new Set<string>()
  const agentEvents = frame.on('agent.status.changed', event => {
    if (event.state === 'done' && [...launchedTabs].some(tabId => event.paneKey.startsWith(`${tabId}:`))) void refresh()
  })
  signal.addEventListener('abort', () => agentEvents.dispose(), { once: true })
  const launchedNotice = 'An agent session started in the current workspace. Follow its steps; this panel updates when it finishes.'

  const button = (action: string, label: string, tone = '', disabled = busy) =>
    `<button type="button" data-action="${action}" class="${tone}" ${disabled ? 'disabled' : ''}>${t(label)}</button>`
  const toolState = (id: McpToolId) => toolStatuses.find(status => status.id === id)?.state ?? 'unsupported'
  const offered = (name: string) => mcpServers.find(server => server.name === name)
  const badge = (tone: string, label: string) => `<span class="badge ${tone}">${t(label)}</span>`
  // One badge per tool: the first thing that needs attention, otherwise "Installed".
  const toolBadge = (tool: { id: McpToolId; server: string }) => {
    const state = toolState(tool.id)
    const offer = offered(tool.server)
    if (state !== 'installed') return badge(state, toolStateLabels[state])
    if (!offer) return badge('removed', 'Not offered')
    return offer.state === 'on' ? badge('installed', toolStateLabels.installed) : badge('partial', serverStateLabels[offer.state])
  }
  const serverBadge = (server: McpServerView) => server.state !== 'on' ? badge('partial', serverStateLabels[server.state])
    : badge(server.pluginStatus === 'running' ? 'installed' : '', server.pluginStatus ? pluginStatusLabel(server.pluginStatus) : 'On')
  const offNote = (server: McpServerView | undefined) => server?.agentsOff.length
    ? ` · ${t('Off for')} ${escapeHtml(server.agentsOff.join(', '))}` : ''
  // The test button doubles as the result so nothing is added to the layout.
  const testButton = (id: McpToolId) => {
    const result = toolTests[id]
    const label = testing === id ? t('Testing…') : !result ? t('Test connection') : result.connected
      ? t('Connected') : t(testFailures[result.reason])
    const tone = testing === id || !result ? '' : result.connected ? 'success' : 'danger'
    return `<button type="button" data-action="test-${id}" class="ghost test ${tone}" ${busy ? 'disabled' : ''}>${label}</button>`
  }
  const versionLabel = (id: McpToolId) => {
    const version = versions.find(entry => entry.id === id)?.version
    return version ? `<span class="version">${escapeHtml(version)}</span>` : ''
  }
  const otherServers = () => mcpServers.filter(server => !mcpTools.some(tool => tool.server === server.name))
  const code = (value: string) => `<pre><code>${escapeHtml(value)}</code></pre>`
  const needsRefresh = () => stale || !!error && (!current || error === 'This instruction file cannot be connected. Refresh and try again.' || error === 'Could not read instructions.')
  const canApply = () => !!current?.common.trim() && !draftState && !needsRefresh()
  function draftInstructions(common: string) {
    if (!draftState) return updateWorkflowPreset(common)
    const settings = draftState.choices
    return draftState.kind === 'settings'
      ? updateWorkflowSkills(common, settings)
      : updateWorkflowPreset(common, settings)
  }

  function chooseOptions(choices: SkillChoices) {
    if (busy || signal.aborted || !current || needsRefresh()) return
    draftState = { kind: draftState?.kind ?? 'settings', choices: { ...draftState?.choices, ...choices } }
    if (draftState.kind === 'settings' && draftInstructions(current.common) === current.common) draftState = undefined
    preview = undefined
    notice = ''
    render()
  }

  function render() {
    if (signal.aborted) return
    const common = current?.common ?? ''
    const onSkills = tab === 'pstack'
    const reviewing = !!draftState
    const draft = draftInstructions(common)
    const selected = workflowSkills(reviewing ? draft : common)
    const hasSettings = skills.some(skill => selected[skill.id] !== undefined)
    const skillActions = onSkills && hasSettings
    const canMerge = !!current && draft !== common
    const showDiff = canMerge && !!common.trim()
    const refresh = needsRefresh()
    const diff = () => workflowUpdateDiff(common, draft).split('\n').map(line => {
      const tone = line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : ''
      return `<span class="${tone}">${escapeHtml(line)}</span>`
    }).join('\n')
    draw(`
      <header class="row setup-header"><h1>${t('Agent Setup')}${pluginUpdate.installed ? `<span class="version">${escapeHtml(pluginUpdate.installed)}</span>` : ''}<button type="button" class="link" data-action="github-plugin" aria-label="GitHub" title="GitHub">${githubMark}</button></h1>
        ${pluginUpdate.kind === 'newer' ? `<button class="primary update-plugin" type="button" data-action="upgrade-plugin" title="${t('A newer version of Agent Setup is available.')} ${escapeHtml(pluginUpdate.installed)} → ${escapeHtml(pluginUpdate.latest)}" ${busy ? 'disabled' : ''}>${t('Update plugins')}</button>` : ''}
      </header>
      <div class="setup-tabs" role="tablist" aria-label="${t('Agent Setup')}">
        <button role="tab" id="general" data-action="general" aria-controls="setup-content" aria-selected="${tab === 'general'}" tabindex="${tab === 'general' ? 0 : -1}">${t('General')}</button>
        <button role="tab" id="pstack" data-action="pstack" aria-controls="setup-content" aria-selected="${onSkills}" tabindex="${onSkills ? 0 : -1}">pstack
          ${hasSettings ? `<span>${skills.filter(skill => selected[skill.id]).length}/${skills.length}</span>` : ''}
        </button>
        <button role="tab" id="skills" data-action="skills" aria-controls="setup-content" aria-selected="${tab === 'skills'}" tabindex="${tab === 'skills' ? 0 : -1}">${t('Skills')}</button>
      </div>
      <div role="tabpanel" id="setup-content" aria-labelledby="${tab}">
      ${error ? `<p class="callout danger" role="alert">${t(error)}</p>` : ''}
      ${notice ? `<p class="status-toast" role="status" data-tone="success" data-transient>${t(notice)}</p>` : ''}

      ${tab === 'skills' ? `<section>
        <header class="row"><h2>${t('Agent Skills')}</h2></header>
        <div class="row actions skill-actions">
          ${button('cancel-skills', 'Cancel', '', busy || !pendingSkills.size)}
          ${button('save-skills', 'Save', 'primary', busy || !pendingSkills.size)}
        </div>
        <fieldset class="card preferences" ${busy ? 'disabled' : ''}>
          <legend>${t('Codex and Claude Code')}</legend>
          ${agentSkills.map(({ id, state }) => {
            const { label, action } = skillControls[state]
            const checked = pendingSkills.has(id) ? action === 'install' : state === 'installed'
            return `<div class="row">
              <label class="item-main"><input type="checkbox" id="agent-${escapeHtml(id)}" ${checked ? 'checked' : ''} ${action ? '' : 'disabled'}>
                <span>${escapeHtml(id)}</span>
              </label>
              ${badge(state === 'modified' ? 'partial' : state, label)}
            </div>
            <span class="item-desc">${t(agentSkillDescriptions[id])}</span>`
          }).join('')}
          <p class="muted">${t([...pendingSkills.values()].includes('uninstall') ? 'Saving will uninstall unchecked skills from both agents.' : 'Agent Setup automatically updates installed skills unless you edit them locally.')}</p>
        </fieldset>
      </section>` : `<section>
        <header class="row"><h2>${t(onSkills ? 'pstack skills' : 'Shared instructions')}</h2>
          ${refresh ? button('refresh', 'Refresh instructions') : ''}
        </header>
        ${!onSkills && current ? `<p class="path muted">${escapeHtml(current.commonPath)}</p>` : ''}
        <div class="row actions${skillActions ? ' skill-actions' : ''}">
          ${skillActions ? button('reset', 'Restore defaults', 'ghost', !current || busy || refresh) : ''}
          <div class="actions">
            ${!reviewing && !refresh && !skillActions ? button('review', canMerge ? common.trim() ? 'Update from template' : 'Use starter template' : 'View instructions', 'primary', busy || !current) : ''}
            ${skillActions || reviewing ? button('close', skillActions ? 'Cancel' : 'Close', '', busy || !reviewing) : ''}
            ${skillActions || (reviewing && canMerge) ? button('save', skillActions ? 'Save' : 'Save instructions', 'primary', busy || refresh || !reviewing || !canMerge) : ''}
          </div>
        </div>
        ${onSkills && current && hasSettings ? `<fieldset class="card preferences" ${busy || refresh ? 'disabled' : ''}>
          ${skillGroups.map(group => {
            const members = skills.filter(skill => skill.group === group)
            const expanded = expandedSkills.has(group)
            return `<div class="skill-group">
          <button type="button" class="item-main item-toggle" data-action="group-${group}" aria-expanded="${expanded}">
            ${expanded ? '&#9662;' : '&#9656;'} ${t(group)}
            <span class="muted">${members.filter(skill => selected[skill.id]).length}/${members.length}</span>
          </button>
          <div ${expanded ? '' : 'hidden'}>
          ${members.map(skill => `<div class="row">
            <label class="item-main">
              <input type="checkbox" id="skill-${skill.id}" ${selected[skill.id] ? 'checked' : ''}>
              <span>${t(skill.label)}</span>
            </label>
            <button type="button" class="link" data-action="docs-${skill.id}" aria-label="${t(skill.label)} · ${t('Docs')} (GitHub)">${t('Docs')} ↗</button>
          </div>`).join('')}
          </div></div>`
          }).join('')}
          <p class="muted">${t('Saving installs the full pstack library. Select automatic triggers for new chats.')}</p>
        </fieldset>` : ''}
        ${reviewing && !(onSkills && draftState?.kind === 'settings') ? `<p class="muted">${t(showDiff ? 'Template changes (+ added, − removed)' : canMerge ? 'This preview uses the template from the orca-plugin project.' : 'Current shared file')}</p>
          <pre class="preview"><code>${showDiff ? diff() : escapeHtml(draft)}</code></pre>`
          : current && showDiff && (!onSkills || !hasSettings) ? `<p class="muted">${t('A template update is available. Review it before saving.')}</p>` : ''}
        ${current && !common.trim() && current.targets.some(target => target.state === 'unconnected' || target.state === 'migration')
          ? `<p class="muted">${t('Save shared instructions to connect Codex or Claude Code.')}</p>` : ''}
      </section>
      ${!onSkills && current ? `<section><h2>${t('System instruction files')}</h2><div class="card group">
        ${current.targets.map(target => {
          const proposed = preview?.targetId === target.id ? preview : undefined
          const connect = canApply() && !proposed && target.state === 'unconnected'
          return `<div class="item">
            <div class="item-main">
              <img src="../assets/${target.id}.png" alt="">
              <div class="item-text"><span class="item-title">${t(targetLabels[target.id])}</span><span class="item-desc path">${escapeHtml(target.path)}</span></div>
              ${connect ? button(target.id, 'Connect', 'primary') : badge(target.state, stateLabels[target.state])}
            </div>
            ${target.state === 'migration' && canApply() && !proposed ? button(target.id, 'Preview migration') : ''}
            ${proposed ? `<div class="migration-preview">
              ${proposed.path !== target.path ? `<p class="muted">${t('Target path')}</p>${code(proposed.path)}` : ''}
              ${proposed.addition ? `<p class="muted">${t('Content to add')}</p>${code(proposed.addition)}` : ''}
              ${proposed.removePath ? `<p class="muted">${t('Legacy file to remove')}</p>${code(proposed.removePath)}` : ''}
              <div class="actions">${button('apply', 'Apply', 'primary', busy || !canApply())}${button('cancel', 'Cancel preview')}</div>
            </div>` : ''}
          </div>`
        }).join('')}
      </div></section>` : ''}
      ${!onSkills && (toolStatuses.some(status => status.state !== 'unsupported') || otherServers().length) ? `<section><h2>${t('MCP')}</h2><div class="card group">
        ${toolStatuses.some(status => status.state !== 'unsupported') ? mcpTools.map(tool => {
          const state = toolState(tool.id)
          return `<div class="item">
            <div class="item-main">
              <div class="item-text">
                <span class="item-title">${t(tool.name)}${versionLabel(tool.id)}<button type="button" class="link" data-action="github-${tool.id}" aria-label="GitHub" title="GitHub">${githubMark}</button></span>
                <span class="item-desc"><code>${tool.server}</code>${offNote(offered(tool.server))}</span>
              </div>
              ${toolBadge(tool)}
            </div>
            <div class="actions">${state === 'unsupported' ? '' : toolActions(tool.id, state)}</div>
          </div>`
        }).join('') : ''}
        ${otherServers().length ? `<div class="item">
          <button type="button" class="item-main item-toggle" data-action="toggle-others" aria-expanded="${othersOpen}">
            <span class="item-text"><span class="item-title">${t('Other MCP servers')}</span><span class="item-desc">${otherServers().map(server => escapeHtml(server.plugin ?? server.name)).join(', ')}</span></span>
            ${otherServers().some(server => server.state !== 'on') ? badge('partial', 'Needs attention') : badge('', String(otherServers().length))}
            <svg class="chevron" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="${othersOpen ? 'M3 10l5-5 5 5' : 'M3 6l5 5 5-5'}"/></svg>
          </button>
          ${othersOpen ? `<div class="sub">${otherServers().map(server => `<div class="item-main">
            <div class="item-text">
              <span class="item-title">${escapeHtml(server.plugin ?? server.name)}</span>
              <span class="item-desc"><code>${escapeHtml(server.name)}</code>${offNote(server)}</span>
              ${server.name === 'mantisbt' ? `<span class="item-desc">${t('Browse and update issues in MantisBT 2.18.0.')}</span>` : ''}
            </div>
            ${serverBadge(server)}
          </div>`).join('')}</div>` : ''}
        </div>` : ''}
      </div></section>` : ''}
      ${!onSkills && showWindowsTools ? `<section><h2>${t('Windows tools')}</h2><div class="card group">
        <div class="item"><div class="item-main">
          <span class="item-title">MacKeys<button type="button" class="link" data-action="github-mac-keys" aria-label="MacKeys GitHub" title="GitHub">${githubMark}</button></span>
        </div></div>
      </div></section>` : ''}
      `}
      </div>`)
  }

  async function run(action: () => Promise<void>, fallback: string) {
    if (busy || signal.aborted) return
    // A read started before a save or tool action must not replace its result.
    ++refreshId
    busy = true
    error = ''
    notice = ''
    render()
    try {
      await action()
    } catch (cause) {
      if (signal.aborted) return
      const message = cause instanceof Error ? cause.message : ''
      const readable = knownErrors.find(text => message.includes(text))
      if (readable === 'Instructions changed on disk. Refresh and try again.') stale = true
      error = readable || fallback
    } finally {
      busy = false
      render()
    }
  }

  function toolActions(id: McpToolId, state: McpToolStatus['state']) {
    const install = button(`install-${id}`, 'Install', 'primary')
    const update = versions.some(entry => entry.id === id && entry.updateAvailable) ? button(`update-${id}`, 'Update', 'ghost') : ''
    const uninstall = button(`uninstall-${id}`, 'Uninstall', 'ghost')
    if (state === 'installed') return testButton(id) + update + uninstall
    return state === 'partial' ? install + uninstall : install
  }

  // The version lookup is slow, so the panel renders first and shows versions and Update once it answers.
  async function loadUpdates(id: number) {
    const updates = await Promise.all([
      plugin.request('tools.versions', undefined, { signal }).catch(() => []),
      plugin.request('plugin.version', undefined, { signal }).catch((): PluginUpdate => ({ kind: 'current', installed: undefined })),
    ])
    if (signal.aborted || id !== refreshId) return
    ;[versions, pluginUpdate] = updates
    render()
  }

  async function refresh() {
    if (busy || signal.aborted) return
    const background = !!current && !needsRefresh()
    async function read() {
      const id = ++refreshId
      const [instructions, windows, tools, servers, statuses] = await Promise.all([
        plugin.request('instructions.read', undefined, { signal }),
        plugin.request('windows-tools.available', undefined, { signal }),
        plugin.request('tools.status', undefined, { signal }),
        plugin.request('mcp.servers', undefined, { signal }),
        plugin.request('skills.status', undefined, { signal }).catch(() => agentSkillIds.map((id): AgentSkillStatus => ({ id, state: 'unavailable' }))),
      ])
      if (signal.aborted || id !== refreshId) return
      if (!background || (!draftState && !preview)) current = instructions
      if (!background) preview = undefined
      stale = false
      showWindowsTools = windows
      toolStatuses = tools
      mcpServers = servers
      agentSkills = statuses
      for (const [key, change] of pendingSkills) {
        if (!statuses.some(skill => skill.id === key && skillControls[skill.state].action === change)) pendingSkills.delete(key)
      }
      return id
    }
    if (background) {
      // Keep the last usable view on transient focus-refresh failures.
      const id = await read().catch(() => undefined)
      if (id === undefined || id !== refreshId) return
      render()
      await loadUpdates(id)
    } else {
      await run(async () => { await read() }, 'Could not read instructions.')
      await loadUpdates(refreshId)
    }
  }

  async function apply(change: InstructionPreview) {
    current = await plugin.request('instructions.apply', { targetId: change.targetId, revision: change.revision }, { signal })
    preview = undefined
    notice = 'Reference added. Orca syncs system instructions to managed profiles at launch. Start a new agent session to load them.'
  }

  return {
    refresh,
    chooseSkill(setting: SkillId, checked: boolean) {
      if (busy || signal.aborted || !current || needsRefresh()) return
      const options = workflowSkills(draftState ? draftInstructions(current.common) : current.common)
      if (options[setting] === undefined) return
      chooseOptions({ [setting]: checked })
    },
    act(action: string) {
      if (busy || signal.aborted) return
      if (action === 'general' || action === 'pstack' || action === 'skills') {
        tab = action
        return render()
      }
      const skill = skills.find(item => action === 'docs-' + item.id)
      const repo = skill ? `${skillSource}/${skill.id}/SKILL.md`
        : action === 'github-plugin' ? pluginRepo
        : action === 'github-mac-keys' && showWindowsTools ? macKeysRelease
        : mcpTools.find(tool => action === `github-${tool.id}`)?.repo
      if (repo) return void frame.shell?.openExternal(repo).catch(() => {})
      const group = skillGroups.find(name => action === 'group-' + name)
      if (group) {
        if (!expandedSkills.delete(group)) expandedSkills.add(group)
        return render()
      }
      if (action === 'toggle-others') {
        othersOpen = !othersOpen
        return render()
      }
      if (action === 'reset') {
        return chooseOptions(defaultSkills)
      }
      if (action === 'refresh') return refresh()
      if (tab === 'skills' && action === 'cancel-skills') {
        pendingSkills.clear()
        return render()
      }
      for (const { id, state } of agentSkills) {
        const change = skillControls[state].action
        if (!change || tab !== 'skills') continue
        if (action === 'toggle-' + id) {
          if (!pendingSkills.delete(id)) pendingSkills.set(id, change)
          notice = ''
          return render()
        }
      }
      if (tab === 'skills' && action === 'save-skills' && pendingSkills.size) {
        return run(async () => {
          const multiple = pendingSkills.size > 1
          for (const [id, change] of pendingSkills) {
            if (!agentSkills.some(skill => skill.id === id && skillControls[skill.state].action === change)) {
              pendingSkills.delete(id)
              return
            }
            agentSkills = await plugin.request('skills.manage', { id, action: change }, { signal })
            pendingSkills.delete(id)
            const expected = change === 'install' ? 'installed' : 'missing'
            if (!agentSkills.some(skill => skill.id === id && skill.state === expected)) return
            if (!multiple) notice = change === 'install' ? 'Skill installed for Codex and Claude Code. Start a new session to use it.' : 'Skill removed from Codex and Claude Code. The change takes effect in new sessions.'
          }
          if (multiple) notice = 'Skills saved for Codex and Claude Code. Start a new session to use the changes.'
        }, 'Could not change the skill. Refresh and try again.')
      }
      if (action === 'upgrade-plugin') {
        return run(async () => {
          const { tabId } = await plugin.request('plugin.upgrade', undefined, { signal })
          if (tabId) launchedTabs.add(tabId)
          notice = launchedNotice
        }, 'Could not start the install agent.')
      }
      const testId = mcpTools.find(tool => action === `test-${tool.id}`)?.id
      if (testId) {
        if (busy) return
        testing = testId
        delete toolTests[testId]
        return run(async () => {
          try {
            const result = await plugin.request('tools.test', { toolId: testId }, { signal })
            toolTests[testId] = result
            if (result.connected && result.version) versions = [...versions.filter(entry => entry.id !== testId), { id: testId, version: result.version, updateAvailable: versions.some(entry => entry.id === testId && entry.updateAvailable) }]
            // The result is brief: the button returns to its label after a few seconds.
            setTimeout(() => {
              delete toolTests[testId]
              if (!signal.aborted && testing !== testId) render()
            }, 4000)
          } finally {
            testing = undefined
          }
        }, 'Could not test the connection.')
      }
      const managed = toolActionNames.flatMap(name => mcpTools.filter(tool => action === `${name}-${tool.id}`).map(tool => ({ toolId: tool.id, action: name })))[0]
      if (managed) {
        return run(async () => {
          const { tabId } = await plugin.request('tools.manage', managed, { signal })
          if (tabId) launchedTabs.add(tabId)
          notice = launchedNotice
        }, 'Could not start the install agent.')
      }
      if (action === 'review' && current && !needsRefresh()) {
        draftState = { kind: 'template', choices: {} }
        preview = undefined
        notice = ''
      } else if (action === 'close') {
        draftState = undefined
      } else if (action === 'cancel') {
        preview = undefined
      } else if (action === 'save' && current && draftState && !needsRefresh()) {
        const revision = current.commonRevision
        const content = draftInstructions(current.common)
        if (content === current.common) return
        return run(async () => {
          current = await plugin.request('instructions.save-common', { content, revision }, { signal })
          preview = undefined
          draftState = undefined
          notice = 'Shared instructions saved.'
        }, 'Could not save instructions.')
      } else if (action === 'apply' && preview && canApply()) {
        const change = preview
        return run(async () => {
          preview = undefined
          await apply(change)
        }, 'Could not apply the instructions.')
      } else if (canApply()) {
        const target = current?.targets.find(item => item.id === action && (item.state === 'unconnected' || item.state === 'migration'))
        if (!target) return
        return run(async () => {
          preview = undefined
          const change = await plugin.request('instructions.preview', { targetId: target.id }, { signal })
          if (signal.aborted) return
          if (change.removePath || target.state === 'migration') preview = change
          else await apply(change)
        }, target.state === 'migration' ? 'Could not preview the change.' : 'Could not apply the instructions.')
      }
      render()
    },
  }
}

if (typeof window !== 'undefined') {
  const app = document.querySelector('main')
  const frame = window.orca
  if (app && frame) {
    const lifecycle = new AbortController()
    const narrowTabs = window.matchMedia('(max-width: 280px)')
    const updateTabOrientation = () => app.querySelector('.setup-tabs')?.setAttribute('aria-orientation', narrowTabs.matches ? 'vertical' : 'horizontal')
    narrowTabs.addEventListener('change', updateTabOrientation, { signal: lifecycle.signal })
    document.documentElement.lang = frame.locale
    let previous = ''
    let pressed = false
    let pending: string | undefined
    // Replacing the pressed element before click would discard that click.
    app.addEventListener('pointerdown', () => { pressed = true }, true)
    function release() {
      pressed = false
      setTimeout(() => {
        if (!pressed && pending !== undefined) draw(pending)
      }, 0)
    }
    window.addEventListener('pointerup', release, true)
    window.addEventListener('pointercancel', release, true)
    window.addEventListener('blur', release)
    function draw(html: string) {
      if (pressed) {
        pending = html
        return
      }
      pending = undefined
      if (previous === html || lifecycle.signal.aborted || !app) return
      previous = html
      const focus = document.activeElement instanceof HTMLButtonElement ? document.activeElement.dataset.action : undefined
      const checkboxId = document.activeElement instanceof HTMLInputElement ? document.activeElement.id : undefined
      app.innerHTML = html
      updateTabOrientation()
      if (focus) Array.from(app.querySelectorAll('button')).find(button => button.dataset.action === focus)?.focus({ preventScroll: true })
      if (checkboxId) document.getElementById(checkboxId)?.focus({ preventScroll: true })
    }
    const panel = createInstructionsPanel({
      frame, signal: lifecycle.signal, draw,
    })
    app.addEventListener('keydown', event => {
      const target = event.target
      if (!(target instanceof HTMLButtonElement) || target.role !== 'tab') return
      const tabs = ['general', 'pstack', 'skills']
      const index = tabs.indexOf(target.id)
      const previousKey = narrowTabs.matches ? 'ArrowUp' : 'ArrowLeft'
      const nextKey = narrowTabs.matches ? 'ArrowDown' : 'ArrowRight'
      const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[tabs.length - 1]
        : event.key === previousKey ? tabs[(index + tabs.length - 1) % tabs.length]
        : event.key === nextKey ? tabs[(index + 1) % tabs.length] : undefined
      if (!next) return
      event.preventDefault()
      void panel.act(next)
      document.getElementById(next)?.focus()
    })
    app.addEventListener('click', event => {
      const button = event.target instanceof Element ? event.target.closest('button[data-action]') : null
      if (button instanceof HTMLButtonElement && button.dataset.action) void panel.act(button.dataset.action)
    })
    app.addEventListener('change', event => {
      const input = event.target
      if (!(input instanceof HTMLInputElement)) return
      if (input.id.startsWith('agent-')) void panel.act('toggle-' + input.id.slice(6))
      const skill = skills.find(item => input.id === 'skill-' + item.id)
      if (skill) panel.chooseSkill(skill.id, input.checked)
    })
    // Installs done outside this panel, such as in a chat, show when the person comes back.
    window.addEventListener('focus', () => void panel.refresh())
    window.addEventListener('pagehide', () => lifecycle.abort(), { once: true })
    void panel.refresh()
  }
}
