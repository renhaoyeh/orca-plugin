export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', ...children: (Node | string)[]) {
  const node = document.createElement(tag)
  if (className) node.className = className
  node.append(...children)
  return node
}

export type Action = () => unknown
export function button(className: string, action: Action, ...children: (Node | string)[]) {
  const node = element('button', className, ...children)
  node.type = 'button'
  node.addEventListener('click', action)
  return node
}

export function reorderRows(list: HTMLElement, move: (from: number, to: number) => void, disabled: () => boolean) {
  let draggedIndex: number | undefined
  function clearTarget() {
    list.querySelector('.drop-before, .drop-after')?.classList.remove('drop-before', 'drop-after')
  }
  return (row: HTMLElement, grip: HTMLElement, index: number, label: string) => {
    grip.draggable = !disabled()
    grip.addEventListener('dragstart', event => {
      if (!event.dataTransfer || disabled()) return event.preventDefault()
      draggedIndex = index
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/plain', label)
    })
    grip.addEventListener('dragend', () => {
      draggedIndex = undefined
      clearTarget()
    })
    const isAfter = (event: DragEvent) => {
      const { top, height } = row.getBoundingClientRect()
      return event.clientY >= top + height / 2
    }
    row.addEventListener('dragover', event => {
      if (draggedIndex === undefined || disabled()) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      clearTarget()
      if (draggedIndex !== index) row.classList.add(isAfter(event) ? 'drop-after' : 'drop-before')
    })
    row.addEventListener('drop', event => {
      if (draggedIndex === undefined || disabled()) return
      event.preventDefault()
      const from = draggedIndex
      draggedIndex = undefined
      clearTarget()
      const insertion = index + Number(isAfter(event))
      const to = insertion > from ? insertion - 1 : insertion
      if (from !== to) move(from, to)
    })
  }
}
