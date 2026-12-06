import { atom, read, set, env, plugin, type PanelContext, Badge, Box, Button, Callout, Code, CodeView, Heading, Image, Row, Stack, Text } from 'orca'
import { type InstructionPreview, type InstructionTarget, type InstructionsView } from './protocol'
import { translate } from './i18n'
import { updateWorkflowPreset, workflowUpdateDiff } from './instructions-preset'

const view = atom<InstructionsView | null>(null)
const pending = atom(false)
const preview = atom<InstructionPreview | null>(null)
const error = atom('')
const notice = atom('')
const reviewing = atom(false)
const staleRevision = atom(false)
const stateLabels = { connected: 'Connected', unconnected: 'Not connected', migration: 'Using legacy rules file', overridden: 'AGENTS.override.md is active', unavailable: 'Instruction file unavailable' } as const
const targetLabels = { codex: 'Codex', claude: 'Claude Code' } as const

let panelSignal: AbortSignal | undefined

export function setup({ signal }: PanelContext) {
  panelSignal = signal
  set(view, null); set(pending, false); set(preview, null); set(error, ''); set(notice, ''); set(reviewing, false); set(staleRevision, false)
  void loadInstructions(signal)
}

async function run(signal: AbortSignal | undefined, action: () => Promise<void>, fallback: string) {
  if (read(pending) || signal?.aborted) return
  set(pending, true); set(error, ''); set(notice, '')
  try { await action() }
  catch (cause) {
    if (!signal?.aborted) {
      const message = cause instanceof Error ? cause.message : ''
      const readable = ['Instructions changed on disk. Refresh and try again.', 'Save shared instructions before connecting an account.', 'This account is no longer available.', 'This instruction file cannot be connected. Refresh and try again.', 'Close the Markdown code block or comment in CLAUDE.md before connecting.', 'Instruction path is unavailable or contains a link.', 'Instruction file is unavailable or too large.', 'Instruction files must be UTF-8 Markdown.'].find(text => message.includes(text))
      if (readable === 'Instructions changed on disk. Refresh and try again.') set(staleRevision, true)
      set(error, readable || fallback)
    }
  } finally { if (!signal?.aborted) set(pending, false) }
}

function show(result: InstructionsView) {
  set(view, result)
  set(preview, null)
}

async function loadInstructions(signal: AbortSignal | undefined) {
  await run(signal, async () => {
    set(preview, null)
    const result = await plugin.request('instructions.read', undefined, { signal })
    if (!signal?.aborted) {
      show(result)
      set(staleRevision, false)
    }
  }, 'Could not read instructions.')
}

export default function Panel() {
  const signal = panelSignal
  const t = (key: string) => translate(key, env.locale)
  const current = read(view), busy = read(pending), problem = read(error), status = read(notice), proposed = read(preview)
  const text = current?.common ?? ''
  const isReviewing = read(reviewing)
  const stale = read(staleRevision)
  const workflowDraft = updateWorkflowPreset(text)
  const workflowAction = text.trim() ? 'Update from template' : 'Use starter template'
  const canMerge = !!current && workflowDraft !== text
  const showDiff = canMerge && !!text.trim()
  const needsRefresh = stale || !!problem && (!current || problem === 'This instruction file cannot be connected. Refresh and try again.' || problem === 'Could not read instructions.')
  const canApply = !!text.trim() && !isReviewing && !needsRefresh

  function reviewWorkflowPreset() {
    set(reviewing, true)
    set(preview, null)
    set(notice, '')
  }

  async function save() {
    if (!current || !isReviewing || !canMerge || needsRefresh) return
    await run(signal, async () => {
      const next = await plugin.request('instructions.save-common', { content: workflowDraft, revision: current.commonRevision }, { signal })
      if (!signal?.aborted) { show(next); set(reviewing, false); set(notice, 'Shared instructions saved.') }
    }, 'Could not save instructions.')
  }
  async function applyConnection(change: InstructionPreview) {
    const next = await plugin.request('instructions.apply', { targetId: change.targetId, revision: change.revision }, { signal })
    if (!signal?.aborted) { show(next); set(notice, 'Reference added. Orca syncs system instructions to managed profiles at launch. Start a new agent session to load them.') }
  }
  async function connect(target: InstructionTarget) {
    if (!canApply) return
    await run(signal, async () => {
      set(preview, null)
      const change = await plugin.request('instructions.preview', { targetId: target.id }, { signal })
      if (signal?.aborted) return
      if (change.removePath || target.state === 'migration') set(preview, change)
      else await applyConnection(change)
    }, target.state === 'migration' ? 'Could not preview the change.' : 'Could not apply the instructions.')
  }
  async function apply() {
    if (!canApply || !proposed) return
    await run(signal, async () => {
      set(preview, null)
      await applyConnection(proposed)
    }, 'Could not apply the instructions.')
  }

  return <Stack gap="md">
    {problem && <Callout tone="danger">{t(problem)}</Callout>}
    {status && <Callout tone="success">{t(status)}</Callout>}
    <Stack gap="sm">
      <Row align="center" justify="between" gap="sm" wrap>
        <Heading level={3}>{t('Shared instructions')}</Heading>
        <Row gap="sm" wrap>
          {needsRefresh && <Button size="md" icon="refresh" variant="outline" onPress={() => void loadInstructions(signal)} disabled={busy}>{t('Refresh instructions')}</Button>}
          {!isReviewing && !needsRefresh && <Button size="md" icon={canMerge ? 'add' : 'file-text'} tone="accent" variant="solid" disabled={busy || !current}
            onPress={reviewWorkflowPreset}>{t(canMerge ? workflowAction : 'View instructions')}</Button>}
          {isReviewing && canMerge && <Button size="md" icon="check" tone="accent" variant="solid" onPress={save} disabled={busy || needsRefresh}>{t('Save instructions')}</Button>}
          {isReviewing && <Button size="md" icon="close" variant="outline" onPress={() => set(reviewing, false)} disabled={busy}>{t('Close')}</Button>}
        </Row>
      </Row>
      {current && <Code block>{current.commonPath}</Code>}
      {isReviewing
        ? <Stack gap="xs">
          <Text size="sm" muted>{t(showDiff ? 'Template changes (+ added, − removed)' : canMerge ? 'This preview uses the template from the orca-plugin project.' : 'Current shared file')}</Text>
          <CodeView code={showDiff ? workflowUpdateDiff(text, workflowDraft) : workflowDraft} language={showDiff ? 'diff' : undefined} wrap maxHeight="none" />
        </Stack>
        : current && canMerge && !!text.trim() && <Text size="sm" muted>{t('A template update is available. Review it before saving.')}</Text>}
      {current && !text.trim() && current.targets.some(target => target.state === 'unconnected' || target.state === 'migration') &&
        <Text size="sm" muted>{t('Save shared instructions to connect Codex or Claude Code.')}</Text>}
    </Stack>
    {current && <Stack gap="sm">
      <Heading level={3}>{t('System instruction files')}</Heading>
      {current.targets.map(target => <Box key={target.id} direction="column" padding="sm" border radius="md" gap="xs" background="card">
        <Row align="center" justify="between" gap="sm" wrap>
          <Row align="center" gap="xs"><Box width={16} shrink={false}><Image src={`assets/${target.id}.png`} size="xs" alt="" /></Box><Text weight="semibold">{t(targetLabels[target.id])}</Text></Row>
          {target.state === 'unconnected' && canApply && proposed?.targetId !== target.id
            ? <Button size="sm" tone="accent" variant="solid" onPress={() => void connect(target)} disabled={busy}>{t('Connect')}</Button>
            : <Badge tone={target.state === 'connected' ? 'success' : target.state === 'unconnected' ? 'neutral' : target.state === 'overridden' ? 'warning' : 'danger'}>
              {t(stateLabels[target.state])}
            </Badge>}
        </Row>
        <Code block>{target.path}</Code>
        {target.state === 'migration' && canApply && proposed?.targetId !== target.id &&
          <Button size="md" icon="search" variant="outline" onPress={() => void connect(target)} disabled={busy}>{t('Preview migration')}</Button>}
        {proposed?.targetId === target.id && <Stack gap="xs">
          {proposed.path !== target.path && <><Text size="xs" muted>{t('Target path')}</Text><Code block>{proposed.path}</Code></>}
          {proposed.addition && <><Text size="xs" muted>{t('Content to add')}</Text><Code block>{proposed.addition}</Code></>}
          {proposed.removePath && <><Text size="xs" muted>{t('Legacy file to remove')}</Text><Code block>{proposed.removePath}</Code></>}
          <Row gap="xs" wrap>
            <Button size="md" icon="check" tone="accent" variant="solid" onPress={apply} disabled={busy || !canApply}>{t('Apply')}</Button>
            <Button size="md" icon="close" variant="outline" onPress={() => set(preview, null)}>{t('Cancel preview')}</Button>
          </Row>
        </Stack>}
      </Box>)}
    </Stack>}
  </Stack>
}
