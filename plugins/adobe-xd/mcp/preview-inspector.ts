import type { previewSpecs } from './design-specs.ts';

function required<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw Error('Missing Specs control: ' + selector);
  return element;
}

function boundsOf(rects: DOMRect[]): DOMRect | undefined {
  if (!rects.length) return;
  const left = Math.min(...rects.map(rect => rect.left)), top = Math.min(...rects.map(rect => rect.top));
  return new DOMRect(left, top, Math.max(...rects.map(rect => rect.right)) - left,
    Math.max(...rects.map(rect => rect.bottom)) - top);
}

function maskBounds(owner: HTMLElement) {
  if (!owner.style.clipPath.startsWith('url(')) return;
  const shapes = owner.querySelector(':scope > svg > clipPath')?.children;
  const boxes = [...shapes ?? []].flatMap(shape => {
    if (!(shape instanceof SVGGraphicsElement)) return [];
    const matrix = shape.getScreenCTM();
    if (!matrix) return [];
    const box = shape.getBBox();
    const points = [
      new DOMPoint(box.x, box.y), new DOMPoint(box.x + box.width, box.y),
      new DOMPoint(box.x, box.y + box.height), new DOMPoint(box.x + box.width, box.y + box.height),
    ].map(point => point.matrixTransform(matrix));
    return [new DOMRect(Math.min(...points.map(point => point.x)), Math.min(...points.map(point => point.y)),
      Math.max(...points.map(point => point.x)) - Math.min(...points.map(point => point.x)),
      Math.max(...points.map(point => point.y)) - Math.min(...points.map(point => point.y)))];
  });
  return boundsOf(boxes);
}

function renderedBounds(layer: HTMLElement): DOMRect | undefined {
  const masks = new Map<HTMLElement, DOMRect | undefined>();
  function visibleRect(rect: DOMRect, element: Element): DOMRect | undefined {
    let { left, top, right, bottom } = rect;
    for (let parent: Element | null = element; parent && parent.id !== 'artboard'; parent = parent.parentElement) {
      if (!(parent instanceof HTMLElement)) continue;
      if (!masks.has(parent)) masks.set(parent, maskBounds(parent));
      const mask = masks.get(parent);
      if (!mask) continue;
      left = Math.max(left, mask.left);
      top = Math.max(top, mask.top);
      right = Math.min(right, mask.right);
      bottom = Math.min(bottom, mask.bottom);
      if (left > right || top > bottom) return;
    }
    return new DOMRect(left, top, right - left, bottom - top);
  }
  const ownBounds = layer.getBoundingClientRect();
  if (layer.dataset.xdSymbol && layer.style.width && layer.style.height && ownBounds.width && ownBounds.height)
    return visibleRect(ownBounds, layer);
  const paint = '.xd-node[data-xd-type=shape] > img,.xd-node[data-xd-type=shape] > div,' +
    '.xd-node[data-xd-type=shape] > svg > :is(rect,path,circle,line,polygon),.xd-node[data-xd-type=text] span';
  const rects = [...layer.querySelectorAll(paint)].flatMap(content => {
    if (!content.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
    return [...content.getClientRects()].flatMap(rect => {
      const visible = (rect.width || rect.height) && visibleRect(rect, content);
      return visible ? [visible] : [];
    });
  });
  return boundsOf(rects) ?? (ownBounds.width || ownBounds.height ? visibleRect(ownBounds, layer) : undefined);
}

function row(label: string, value: string, swatch?: string) {
  const pair = document.createElement('div');
  const dt = document.createElement('dt');
  const dd = document.createElement('dd');
  dt.textContent = label;
  if (swatch) {
    const chip = document.createElement('span');
    chip.className = 'specs-swatch';
    chip.style.backgroundColor = swatch;
    dd.append(chip);
  }
  dd.append(value);
  pair.append(dt, dd);
  return pair;
}

/** Switches a rendered component instance to one of its states, or back to the state it had before. */
export type StateSwitch = { show(instance: HTMLElement, state: string): void; restore(instance: HTMLElement): void };

export function enableSpecs(artboard: HTMLElement, specs: ReturnType<typeof previewSpecs>, states: StateSwitch, resizeCanvas: () => void): void {
  const toggle = required<HTMLButtonElement>('#specs-toggle');
  const paletteToggle = required<HTMLButtonElement>('#palette-toggle');
  const previewToggle = required<HTMLButtonElement>('#preview-tool');
  const panel = required<HTMLElement>('#specs-panel');
  const heading = required<HTMLElement>('#specs-heading');
  const palette = required<HTMLElement>('#specs-palette');
  const empty = required<HTMLElement>('#specs-empty');
  const selection = required<HTMLElement>('#specs-selection');
  const name = required<HTMLElement>('#specs-name');
  const kind = required<HTMLElement>('#specs-kind');
  const ancestors = required<HTMLElement>('#specs-ancestors');
  const geometry = required<HTMLElement>('#specs-geometry');
  const code = required<HTMLElement>('#specs-code');
  const useVars = required<HTMLInputElement>('#specs-variables');
  const variableLabel = required<HTMLElement>('#specs-variable-label');
  const status = required<HTMLElement>('#specs-copy-status');
  const component = required<HTMLElement>('#specs-component');
  const componentName = required<HTMLButtonElement>('#specs-component-name');
  const stateList = required<HTMLElement>('#specs-states');
  const typography = required<HTMLElement>('#specs-typography');
  const font = required<HTMLElement>('#specs-font');
  const fontValues = required<HTMLElement>('#specs-font-values');
  const appearance = required<HTMLElement>('#specs-appearance');
  const content = required<HTMLElement>('#specs-content');
  const text = required<HTMLElement>('#specs-text');
  const outline = document.createElement('div');
  outline.className = 'specs-outline';
  outline.hidden = true;
  outline.setAttribute('aria-hidden', 'true');
  artboard.append(outline);

  let current: ReturnType<typeof previewSpecs>[string] | undefined;
  let selectedLayer: HTMLElement | undefined;
  // Components switched to another state from the panel, outermost first. A nested component can be
  // pinned inside a pinned one; each is restored once the selection leaves it, innermost first.
  let pinned: HTMLElement[] = [];
  function unpin(keep?: HTMLElement) {
    for (const instance of [...pinned].reverse()) {
      if (keep && instance.contains(keep)) continue;
      states.restore(instance);
      pinned = pinned.filter(other => other !== instance);
    }
  }
  let mode: 'preview' | 'inspect' | 'colors' = 'preview';

  function refreshOutline() {
    const rect = selectedLayer?.isConnected && renderedBounds(selectedLayer);
    outline.hidden = !rect;
    if (!rect) return;
    const board = artboard.getBoundingClientRect();
    const zoom = artboard.currentCSSZoom || 1;
    Object.assign(outline.style, {
      left: (rect.left - board.left) / zoom + 'px', top: (rect.top - board.top) / zoom + 'px',
      width: Math.max(1, rect.width / zoom) + 'px', height: Math.max(1, rect.height / zoom) + 'px',
      outlineWidth: 1.5 / zoom + 'px',
    });
  }
  const stage = document.querySelector('#stage');
  if (stage) new ResizeObserver(refreshOutline).observe(stage);
  new MutationObserver(refreshOutline).observe(required<HTMLElement>('#canvas'), { attributes: true, attributeFilter: ['style'] });

  function showCode() {
    if (!current) return;
    code.textContent = useVars.checked ? current.cssWithVariables : current.css;
    status.textContent = '';
  }

  function clear() {
    unpin();
    current = undefined;
    selectedLayer = undefined;
    refreshOutline();
    empty.hidden = mode !== 'inspect';
    selection.hidden = true;
    palette.hidden = mode === 'preview';
  }

  function show(element: HTMLElement) {
    const id = element.dataset.xdId;
    if (!id || !Object.hasOwn(specs, id)) return;
    const spec = specs[id];
    unpin(element);
    current = spec;
    selectedLayer = element;
    empty.hidden = true;
    selection.hidden = false;
    palette.hidden = true;
    name.textContent = element.dataset.xdName ?? 'Layer';
    kind.textContent = element.dataset.xdType ?? 'Layer';
    variableLabel.hidden = spec.css === spec.cssWithVariables;
    geometry.replaceChildren();
    ancestors.replaceChildren();
    const parent = element.parentElement?.closest<HTMLElement>('.xd-node[data-xd-id]');
    if (parent) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '↑ ' + (parent.dataset.xdName ?? 'Parent layer');
      button.title = 'Select parent layer';
      button.addEventListener('click', () => show(parent));
      ancestors.append(button);
    }
    const boardRect = artboard.getBoundingClientRect();
    const hitRect = renderedBounds(element);
    const zoom = artboard.currentCSSZoom || 1;
    const box = spec.geometry ?? (hitRect && { x: (hitRect.x - boardRect.x) / zoom, y: (hitRect.y - boardRect.y) / zoom,
      width: hitRect.width / zoom, height: hitRect.height / zoom });
    if (box) geometry.replaceChildren(...Object.entries({ W: box.width, X: box.x, H: box.height, Y: box.y })
      .map(([label, value]) => row(label, Math.round(value) + ' px')));

    component.hidden = !spec.component?.name;
    componentName.textContent = spec.component?.name ?? '';
    componentName.disabled = element.dataset.xdSymbol !== undefined;
    // States switch the instance on screen when it is rendered with them.
    const owner = element.closest<HTMLElement>('[data-xd-symbol]');
    const instance = owner?.dataset.xdState !== undefined ? owner : undefined;
    const shown = instance?.dataset.xdState ?? spec.component?.current;
    stateList.replaceChildren(...(spec.component?.states ?? []).map(state => {
      const item = document.createElement('li');
      if (state.id === shown) item.setAttribute('aria-current', 'true');
      if (!instance) {
        item.textContent = state.name;
        return item;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = state.name;
      button.title = 'Show this state';
      button.addEventListener('click', () => {
        unpin(instance);
        if (!pinned.includes(instance)) pinned.push(instance);
        states.show(instance, state.id);
        show(instance);
      });
      item.append(button);
      return item;
    }));
    typography.hidden = !spec.typography;
    if (spec.typography) {
      const type = spec.typography;
      font.textContent = type.family + ', ' + type.style;
      fontValues.replaceChildren(row('Size', type.size + ' px'), row('Align', type.alignment),
        row('Spacing', type.letterSpacing + ' px'),
        ...(type.lineHeight === undefined ? [] : [row('Line height', type.lineHeight + ' px')]));
    }
    appearance.replaceChildren(...(spec.color ? [row('Color', spec.color, spec.color)] : []),
      row('Opacity', Math.round(spec.opacity * 100) + '%'));
    content.hidden = !spec.text;
    text.textContent = spec.text ?? '';
    refreshOutline();
    showCode();
  }

  function setTool(next: typeof mode) {
    if (next === 'inspect' && document.querySelector('#canvas')?.getAttribute('data-view') === 'reference')
      document.querySelector<HTMLButtonElement>('[data-mode=preview]')?.click();
    mode = next;
    document.documentElement.toggleAttribute('data-xd-inspect', mode === 'inspect');
    document.documentElement.toggleAttribute('data-xd-sidebar', mode !== 'preview');
    panel.hidden = mode === 'preview';
    resizeCanvas();
    heading.textContent = mode === 'colors' ? 'Screen colors' : 'Inspect';
    toggle.setAttribute('aria-pressed', String(mode === 'inspect'));
    paletteToggle.setAttribute('aria-pressed', String(mode === 'colors'));
    previewToggle.setAttribute('aria-pressed', String(mode === 'preview'));
    panel.scrollTop = 0;
    clear();
  }

  toggle.addEventListener('click', () => setTool(mode === 'inspect' ? 'preview' : 'inspect'));
  paletteToggle.addEventListener('click', () => setTool(mode === 'colors' ? 'preview' : 'colors'));
  previewToggle.addEventListener('click', () => setTool('preview'));
  panel.querySelector('#specs-close')?.addEventListener('click', () => {
    const previous = mode;
    setTool('preview');
    (previous === 'colors' ? paletteToggle : toggle).focus();
  });
  document.querySelector('[data-mode=reference]')?.addEventListener('click', () => {
    if (mode === 'inspect') setTool('preview');
  });
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && mode !== 'preview') {
      const previous = mode;
      setTool('preview');
      (previous === 'colors' ? paletteToggle : toggle).focus();
    }
  });
  artboard.addEventListener('click', event => {
    if (mode !== 'inspect' || !(event.target instanceof Element)) return;
    event.preventDefault();
    event.stopPropagation();
    const layer = event.target.closest<HTMLElement>('.xd-node[data-xd-id]');
    if (layer) {
      const component = event.target instanceof HTMLImageElement && !event.altKey
        ? layer.closest<HTMLElement>('[data-xd-symbol]')
        : null;
      show(component ?? layer);
    }
    else clear();
  }, true);
  const paletteStatus = panel.querySelector<HTMLElement>('#palette-status');
  palette.addEventListener('click', async event => {
    const swatch = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-color]') : undefined;
    const value = swatch?.dataset.color;
    if (!value || !paletteStatus) return;
    try {
      await navigator.clipboard.writeText(value);
      paletteStatus.textContent = value + ' copied.';
    } catch {
      paletteStatus.textContent = value;
    }
  });
  useVars.addEventListener('change', showCode);
  componentName.addEventListener('click', () => {
    const owner = selectedLayer?.closest<HTMLElement>('[data-xd-symbol]');
    if (owner) show(owner);
  });
  panel.querySelector('#specs-copy')?.addEventListener('click', async () => {
    if (!code.textContent) return;
    try {
      await navigator.clipboard.writeText(code.textContent);
      status.textContent = 'Copied CSS.';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selected = window.getSelection();
      selected?.removeAllRanges();
      selected?.addRange(range);
      status.textContent = 'CSS selected. Press Ctrl+C or ⌘C to copy.';
    }
  });
}
