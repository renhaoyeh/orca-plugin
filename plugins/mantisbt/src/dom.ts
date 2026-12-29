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
