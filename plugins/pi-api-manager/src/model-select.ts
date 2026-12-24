import { models, type Model } from './protocol'

export const modelTitles: Record<Model, string> = {
  'gpt-6.1-sol': 'GPT-6.1 Sol', 'gpt-6-astra': 'GPT-6 Astra',
  'gpt-6-sol': 'GPT-6 Sol', 'gpt-6-luna': 'GPT-6 Luna',
}
const chevron = '<svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>'
const check = '<svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4L19 6"/></svg>'

export function modelSelectHtml(selected: Model, disabled: boolean): string {
  return `<div class="model-select" data-model-select>
    <button class="model-trigger" type="button" id="project-model" data-model-trigger role="combobox" aria-labelledby="project-model-label project-model-value" aria-haspopup="listbox" aria-expanded="false" aria-controls="project-model-options" ${disabled ? 'disabled' : ''}><span id="project-model-value">${modelTitles[selected]}</span>${chevron}</button>
    <div class="model-popover" id="project-model-options" role="listbox" aria-labelledby="project-model-label" hidden>
      ${models.map(model => `<button type="button" role="option" tabindex="-1" class="model-option" data-model-option="${model}" aria-selected="${selected === model}"><span>${modelTitles[model]}</span><span class="model-indicator">${selected === model ? check : ''}</span></button>`).join('')}
    </div>
  </div>`
}

export function nextOption(key: string, current: number, count: number): number | undefined {
  if (count <= 0) return undefined
  switch (key) {
    case 'ArrowDown': return Math.min(count - 1, current + 1)
    case 'ArrowUp': return current < 0 ? count - 1 : Math.max(0, current - 1)
    case 'Home': return 0
    case 'End': return count - 1
    default: return undefined
  }
}

export function typeaheadOption(labels: readonly string[], input: string, current: number): number | undefined {
  const needle = input.trim().toLowerCase()
  if (!needle || labels.length === 0) return undefined
  // Cycle through matching labels after the focused item.
  for (let step = 1; step <= labels.length; step++) {
    const index = (current + step + labels.length) % labels.length
    if (labels[index]?.toLowerCase().startsWith(needle)) return index
  }
  return undefined
}

export function connectModelSelect(root: HTMLElement, choose: (model: Model) => void, signal: AbortSignal) {
  // Resolve the live DOM on each event so a workspace refresh cannot leave us
  // holding a trigger or option belonging to the previous project.
  function elements() {
    const trigger = root.querySelector<HTMLButtonElement>('[data-model-trigger]')
    const menu = root.querySelector<HTMLElement>('#project-model-options')
    const container = root.querySelector<HTMLElement>('[data-model-select]')
    return trigger && menu && container ? { trigger, menu, container } : null
  }
  let typed = ''
  let lastTyped = 0
  function close(restore = false) {
    const target = elements()
    if (!target || target.menu.hidden) return
    target.menu.hidden = true
    target.trigger.setAttribute('aria-expanded', 'false')
    typed = ''
    if (restore) target.trigger.focus({ preventScroll: true })
  }
  function open(focus: 'first' | 'last' | 'selected' = 'selected') {
    const target = elements()
    if (!target || target.trigger.disabled) return
    const { trigger, menu } = target
    menu.hidden = false
    menu.dataset.side = 'bottom'
    trigger.setAttribute('aria-expanded', 'true')
    const rect = trigger.getBoundingClientRect()
    if (menu.getBoundingClientRect().bottom > window.innerHeight - 6 && rect.top > menu.offsetHeight + 6) menu.dataset.side = 'top'
    const options = Array.from(menu.querySelectorAll<HTMLButtonElement>('[data-model-option]'))
    const selected = options.find(option => option.getAttribute('aria-selected') === 'true')
    const item = focus === 'first' ? options[0] : focus === 'last' ? options.at(-1) : selected ?? options[0]
    item?.focus({ preventScroll: true })
  }
  function select(button: HTMLButtonElement) {
    const model = models.find(item => item === button.dataset.modelOption)
    if (!model) return
    close(true)
    choose(model)
  }
  root.addEventListener('click', event => {
    const target = event.target instanceof Element ? event.target.closest('button') : null
    if (!(target instanceof HTMLButtonElement)) return
    if (target.hasAttribute('data-model-trigger')) {
      const current = elements()
      if (current?.menu.hidden) open()
      else close(true)
    } else if (target.hasAttribute('data-model-option')) select(target)
  }, { signal })
  root.addEventListener('keydown', event => {
    const target = elements()
    if (!target) return
    if (event.target === target.trigger && ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(event.key)) {
      event.preventDefault()
      open(event.key === 'Home' || event.key === 'Enter' ? 'first' : event.key === 'End' ? 'last' : 'selected')
      return
    }
    if (target.menu.hidden || !target.menu.contains(event.target instanceof Node ? event.target : null)) return
    if (event.key === 'Escape') { event.preventDefault(); close(true); return }
    if (event.key === 'Tab') { close(true); return }
    const options = Array.from(target.menu.querySelectorAll<HTMLButtonElement>('[data-model-option]'))
    const current = options.findIndex(option => option === document.activeElement)
    let index = nextOption(event.key, current, options.length)
    if (index === undefined && event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      const now = Date.now()
      typed = now - lastTyped > 700 ? event.key : typed + event.key
      lastTyped = now
      index = typeaheadOption(options.map(option => option.textContent?.trim() ?? ''), typed, current)
    }
    if (index !== undefined) { event.preventDefault(); options[index]?.focus({ preventScroll: true }) }
  }, { signal })
  document.addEventListener('pointerdown', event => {
    const target = elements()
    if (target && !target.container.contains(event.target instanceof Node ? event.target : null)) close()
  }, { signal })
  document.addEventListener('focusin', event => {
    const target = elements()
    if (target && !target.container.contains(event.target instanceof Node ? event.target : null)) close()
  }, { signal })
  window.addEventListener('resize', () => close(), { signal })
}
