import { atom, read, set, plugin, Badge, Box, Button, Callout, Code, Collapsible, Heading, Row, Stack, Text, Textarea } from 'orca'
import { type InstructionPreview, type InstructionTarget, type InstructionsView } from './protocol'
import { ProviderIcon } from './provider-icon'
import { orcaWorkflowPreset } from './instructions-preset'

const view = atom<InstructionsView | null>(null)
const draft = atom('')
const pending = atom(false)
const preview = atom<InstructionPreview | null>(null)
const error = atom('')
const notice = atom('')
const editing = atom(false)
const stateLabels = { connected: 'Connected', unconnected: 'Not connected', overridden: 'AGENTS.override.md is active', unavailable: 'Instruction file unavailable' } as const
const targetLabels = { codex: 'Codex', claude: 'Claude Code' } as const

export function resetInstructions() {
  set(view, null); set(draft, ''); set(pending, false); set(preview, null); set(error, ''); set(notice, ''); set(editing, false)
}

async function run(signal: AbortSignal | undefined, action: () => Promise<void>, fallback: string) {
  if (read(pending) || signal?.aborted) return
  set(pending, true); set(error, ''); set(notice, '')
  try { await action() }
  catch (cause) {
    if (!signal?.aborted) {
      const message = cause instanceof Error ? cause.message : ''
      const readable = ['Instructions changed on disk. Refresh and try again.', 'Save shared instructions before connecting an account.', 'This account is no longer available.', 'This instruction file cannot be connected. Refresh and try again.', 'Instruction path is unavailable or contains a link.', 'Instruction file is unavailable or too large.', 'Instruction files must be UTF-8 Markdown.'].find(text => message.includes(text))
      set(error, readable || fallback)
    }
  } finally { if (!signal?.aborted) set(pending, false) }
}

function show(result: InstructionsView, replaceDraft: boolean) {
  set(view, result)
  if (replaceDraft) set(draft, result.common)
  set(preview, null)
}

export async function loadInstructions(signal: AbortSignal | undefined) {
  await run(signal, async () => {
    set(preview, null)
    const result = await plugin.request('instructions.read', undefined, { signal })
    if (!signal?.aborted) show(result, true)
  }, 'Could not read instructions.')
}

export function openInstructions(signal: AbortSignal | undefined) {
  if (!read(view)) void loadInstructions(signal)
}

type Props = { t: (key: string) => string; signal?: AbortSignal }

export function InstructionsPanel({ t, signal }: Props) {
  const current = read(view), text = read(draft), busy = read(pending), problem = read(error), status = read(notice), proposed = read(preview)
  const dirty = !!current && text !== current.common
  const canApply = !!current?.common.trim() && !dirty
  const hasWorkflowPreset = text.includes('## Orca workflow')

  function insertWorkflowPreset() {
    if (hasWorkflowPreset || busy) return
    const separator = !text ? '' : text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n'
    set(draft, text + separator + orcaWorkflowPreset)
    set(preview, null)
    set(notice, '')
  }

  async function save() {
    if (!current || !dirty) return
    await run(signal, async () => {
      const next = await plugin.request('instructions.save-common', { content: text, revision: current.commonRevision }, { signal })
      if (!signal?.aborted) { show(next, true); set(editing, false); set(notice, 'Shared instructions saved.') }
    }, 'Could not save instructions.')
  }
  async function previewTarget(targetId: InstructionTarget['id']) {
    if (!canApply) return
    await run(signal, async () => {
      set(preview, null)
      const next = await plugin.request('instructions.preview', { targetId }, { signal })
      if (!signal?.aborted) set(preview, next)
    }, 'Could not preview the change.')
  }
  async function apply() {
    if (!canApply || !proposed) return
    await run(signal, async () => {
      set(preview, null)
      const next = await plugin.request('instructions.apply', { targetId: proposed.targetId, revision: proposed.revision }, { signal })
      if (!signal?.aborted) { show(next, false); set(notice, 'Reference added. Orca syncs system instructions to managed profiles at launch. Start a new agent session to load them.') }
    }, 'Could not apply the instructions.')
  }

  return <Stack gap="md">
    {problem && <Callout tone="danger">{t(problem)}</Callout>}
    {status && <Callout tone="success">{t(status)}</Callout>}
    <Stack gap="sm">
      <Row align="center" justify="between" gap="sm" wrap>
        <Heading level={3}>{t('Shared instructions')}</Heading>
        <Row gap="sm" wrap>
          {!read(editing) && <Button size="md" icon="edit" tone="accent" variant="solid" onPress={() => set(editing, true)} disabled={busy || !current}>{t('Edit instructions')}</Button>}
          {read(editing) && dirty && <Button size="md" icon="check" tone="accent" variant="solid" onPress={save} disabled={busy}>{t('Save instructions')}</Button>}
          {read(editing) && <Button size="md" icon="close" variant="outline" onPress={() => { if (current) show(current, true); set(editing, false) }} disabled={busy}>{t('Cancel editing')}</Button>}
          {!read(editing) && <Button size="md" icon="refresh" variant="outline" onPress={() => void loadInstructions(signal)} disabled={busy}>{t('Refresh instructions')}</Button>}
        </Row>
      </Row>
      {read(editing)
        ? <>
          <Text size="xs" muted>{t('Source')}: ~/.agents/AGENTS.md</Text>
          <Textarea label={t('Shared instructions')} value={text} rows={8} disabled={busy || !current}
            onChange={value => { set(draft, value); set(preview, null); set(notice, '') }} />
          <Row gap="sm" wrap>
            <Button size="sm" icon="add" variant="outline" onPress={insertWorkflowPreset} disabled={busy || hasWorkflowPreset}>{t('Insert Orca workflow')}</Button>
          </Row>
        </>
        : current && <Collapsible title={t('View shared instructions')} defaultOpen={false}><Code block>{text}</Code></Collapsible>}
      <Text size="sm" muted>{t('Start a new agent session to load changes.')}</Text>
      {current && !canApply && <Text size="sm" muted>{t('Save shared instructions before applying to an entry.')}</Text>}
    </Stack>
    {current && <Stack gap="sm">
      <Heading level={3}>{t('System instruction files')}</Heading>
      {current.targets.map(target => <Box key={target.id} direction="column" padding="sm" border radius="md" gap="xs" background="card">
        <Row align="center" justify="between" gap="sm" wrap>
          <Row align="center" gap="xs"><ProviderIcon provider={target.id} /><Text weight="semibold">{t(targetLabels[target.id])}</Text></Row>
          <Badge tone={target.state === 'connected' ? 'success' : target.state === 'unconnected' ? 'neutral' : target.state === 'overridden' ? 'warning' : 'danger'}>
            {t(target.state === 'unconnected' && target.exists === false ? 'Will create on apply' : stateLabels[target.state])}
          </Badge>
        </Row>
        {target.state === 'unconnected' && <Button size="md" icon="search" variant="outline" onPress={() => void previewTarget(target.id)} disabled={busy || !canApply}>{t('Preview')}</Button>}
        {proposed?.targetId === target.id && <Stack gap="xs">
          <Text size="xs" muted>{t('Target path')}</Text><Code block>{proposed.path}</Code>
          <Text size="xs" muted>{t('Content to add')}</Text><Code block>{proposed.addition}</Code>
          <Row gap="xs" wrap>
            <Button size="md" icon="check" tone="accent" variant="solid" onPress={apply} disabled={busy || !canApply}>{t('Apply')}</Button>
            <Button size="md" icon="close" variant="outline" onPress={() => set(preview, null)}>{t('Cancel preview')}</Button>
          </Row>
        </Stack>}
      </Box>)}
    </Stack>}
  </Stack>
}
