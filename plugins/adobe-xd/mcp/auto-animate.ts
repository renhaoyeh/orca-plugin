type AnimationProperties = { transition?: string; duration?: number; easing?: string };

const easing: Record<string, string> = {
  linear: 'linear', 'ease-in': 'ease-in', 'ease-out': 'ease-out', 'ease-in-out': 'ease-in-out',
};

export function animationTiming(properties?: AnimationProperties): KeyframeAnimationOptions | undefined {
  const seconds = properties?.duration;
  if (properties?.transition !== 'auto-animate' || typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0
      || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const timing = properties.easing;
  return { duration: seconds * 1000, easing: timing && Object.hasOwn(easing, timing) ? easing[timing] : 'linear' };
}

const properties = [
  'transform', 'opacity', 'color', 'backgroundColor', 'borderRadius', 'backdropFilter',
  'left', 'top', 'width', 'height', 'x', 'y', 'cx', 'cy', 'r', 'rx', 'ry', 'd',
  'fill', 'stroke', 'strokeWidth', 'fontSize', 'letterSpacing',
];

type Layer = { key: string; id?: string; kind: string; label?: string; look?: string; element: Element; shift: Point; style: Record<string, string>; children: Layer[] };
type Point = [x: number, y: number];

/** How far a component's current state content is moved so its frame lines up with the instance's frame. */
export const frameShifts = new WeakMap<Element, Point>();

/** Layer children, looking through the wrapper that holds a component's current state. */
function layerChildren(element: Element): Element[] {
  // Skip layers still fading out from an earlier transition; they are not part of any state.
  return Array.from(element.children).flatMap(child => child.localName === 'defs' || (child instanceof HTMLElement && child.inert) ? []
    : child.classList.contains('state-content') ? layerChildren(child) : [child]);
}
type Effect = { element: Element; frames: Keyframe[]; outgoing?: true };

function identity(element: Element): Pick<Layer, 'key' | 'id' | 'kind' | 'label'> {
  const data = element instanceof HTMLElement ? element.dataset : undefined;
  const kind = data?.xdType ?? element.localName;
  const label = kind === 'group' && element.querySelector('[data-xd-type=text]') ? element.textContent.trim() : undefined;
  return { kind, key: JSON.stringify([kind, data?.xdSymbol || data?.xdName]), id: data?.xdId, label };
}

function styles(element: Element): Record<string, string> {
  if (element.localName === 'defs') return {};
  const style = getComputedStyle(element);
  return Object.fromEntries(properties.map(property => [property, style.getPropertyValue(property.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`))]).filter(([, value]) => value && !value.includes('url(')));
}

/**
 * What a layer shows beyond the styles that interpolate: text content, or a shape's markup when it
 * paints with a gradient or pattern. Generated IDs are left out so equal paints compare equal.
 */
function look(element: Element): string | undefined {
  if (!(element instanceof HTMLElement)) return;
  if (element.dataset.xdType === 'text') return element.textContent;
  if (element.dataset.xdType !== 'shape' || !element.querySelector('[fill^="url("], [stroke^="url("]')) return;
  return element.innerHTML.replace(/\sid="[^"]*"|url\(#[^)]*\)/g, '');
}

export function snapshotLayers(root: Element): Layer {
  return { ...identity(root), look: look(root), element: root, shift: frameShifts.get(root) ?? [0, 0], style: styles(root),
    children: layerChildren(root).map(snapshotLayers) };
}

export function animateLayers(root: Element, previous: Layer, timing: KeyframeAnimationOptions): Animation[] {
  const effects: Effect[] = [];
  // The instance's placement belongs to its parent, even while this instance changes state.
  queueLayers(root, previous, effects, false);
  const start = document.timeline.currentTime;
  return effects.map(({ element, frames, outgoing }) => {
    const animation = element.animate(frames, { ...timing, fill: outgoing ? 'forwards' : timing.fill });
    animation.startTime = start;
    if (outgoing) {
      const remove = () => element.remove();
      animation.addEventListener('finish', remove);
      animation.addEventListener('cancel', remove);
    }
    return animation;
  });
}

/**
 * Put a layer of the previous state back above `anchor` so it dissolves, the way XD, Figma Smart Animate
 * and Framer Motion fade layers that leave or change in ways styles cannot interpolate.
 */
function dissolve(previous: Layer, offset: Point, place: (element: Element) => void, effects: Effect[]): void {
  const { element } = previous;
  if (!(element instanceof HTMLElement) || element.isConnected || !element.dataset.xdType) return;
  if (offset[0] || offset[1]) element.style.transform = `translate(${offset[0]}px, ${offset[1]}px) ${element.style.transform}`;
  for (const node of [element, ...element.querySelectorAll<HTMLElement>('[data-xd-id]')]) {
    delete node.dataset.xdId;
    delete node.dataset.xdState;
  }
  element.inert = true;
  element.setAttribute('aria-hidden', 'true');
  element.style.pointerEvents = 'none';
  for (const node of element.querySelectorAll<HTMLElement>('*')) node.style.pointerEvents = 'none';
  place(element);
  effects.push({ element, frames: [{ opacity: previous.style.opacity ?? '1' }, { opacity: '0' }], outgoing: true });
}

export type Matrix = [a: number, b: number, c: number, d: number, tx: number, ty: number];
function parseMatrix(value: string): Matrix | undefined {
  if (value === 'none') return [1, 0, 0, 1, 0, 0];
  const numbers = /^matrix\(([^)]+)\)$/.exec(value)?.[1].split(',').map(Number);
  return numbers?.length === 6 && numbers.every(Number.isFinite) ? [numbers[0], numbers[1], numbers[2], numbers[3], numbers[4], numbers[5]] : undefined;
}

/** The center of a layer's drawn content in its own coordinates, measured with its transform removed. */
function contentCenter(element: HTMLElement): [number, number] | undefined {
  const saved = element.style.transform;
  element.style.transform = 'none';
  const probe = document.createElement('div');
  Object.assign(probe.style, { position: 'absolute', left: '0', top: '0', width: '100px', height: '0' });
  element.append(probe);
  const origin = probe.getBoundingClientRect(), scale = origin.width / 100;
  probe.remove();
  const boxes = Array.from(element.querySelectorAll('svg *, img, span')).map(child => child.getBoundingClientRect())
    .filter(box => box.width || box.height);
  element.style.transform = saved;
  if (!boxes.length || !scale) return;
  const left = Math.min(...boxes.map(box => box.left)), right = Math.max(...boxes.map(box => box.right));
  const top = Math.min(...boxes.map(box => box.top)), bottom = Math.max(...boxes.map(box => box.bottom));
  return [((left + right) / 2 - origin.left) / scale, ((top + bottom) / 2 - origin.top) / scale];
}

/**
 * XD turns a layer around its own center. Interpolating the raw matrices would rotate it around its
 * top-left corner instead, so express both ends as center translation, rotation and scale.
 */
function rotationFrames(element: Element, from: string, to: string): [string, string] | undefined {
  const start = parseMatrix(from), end = parseMatrix(to);
  if (!start || !end || !(element instanceof HTMLElement) || !turns(start, end)) return;
  const pivot = contentCenter(element);
  return pivot && centeredRotation(start, end, pivot);
}

const angle = ([a, b]: Matrix) => Math.atan2(b, a) * 180 / Math.PI;
const sheared = ([a, b, c, d]: Matrix) => Math.abs(a * c + b * d) > 1e-6;
const turns = (start: Matrix, end: Matrix) => Math.abs(angle(start) - angle(end)) >= 0.01 && !sheared(start) && !sheared(end);

/** Both matrices as transform lists that interpolate the angle while the pivot moves in a straight line. */
export function centeredRotation(start: Matrix, end: Matrix, [px, py]: [number, number]): [string, string] {
  const frame = (m: Matrix) => {
    const [a, b, c, d, tx, ty] = m, scaleX = Math.hypot(a, b), scaleY = (a * d - b * c) / scaleX;
    return `translate(${a * px + c * py + tx}px, ${b * px + d * py + ty}px) rotate(${angle(m)}deg) scale(${scaleX}, ${scaleY}) translate(${-px}px, ${-py}px)`;
  };
  return [frame(start), frame(end)];
}

/** A transform moved by `offset` in its parent's coordinates. */
function translated(transform: string | undefined, [x, y]: Point): string | undefined {
  if (!x && !y) return transform;
  const m = parseMatrix(transform ?? 'none');
  return m ? `matrix(${m[0]}, ${m[1]}, ${m[2]}, ${m[3]}, ${m[4] + x}, ${m[5] + y})` : transform;
}

/**
 * `offset` moves the previous layer into the current parent's coordinates. It is nonzero when the parent
 * component's new state is drawn from a shifted frame, so matching layers keep their place on screen.
 */
function queueLayers(root: Element, previous: Layer, effects: Effect[], animateTransform = true, offset: Point = [0, 0]): void {
  if (previous.element !== root && previous.look !== look(root)) dissolve(previous, offset, element => root.after(element), effects);
  const before: Record<string, string> = { ...previous.style };
  const moved = translated(previous.style.transform, offset);
  if (moved) before.transform = moved;
  const next = styles(root);
  // A component's frame shift is compensated in its children below, so its own box does not move.
  const instance = root instanceof HTMLElement && root.dataset.xdState !== undefined;
  const shift = frameShifts.get(root) ?? [0, 0];
  const childOffset: Point = instance ? [previous.shift[0] - shift[0], previous.shift[1] - shift[1]] : [0, 0];
  const changed = Object.keys(next).filter(property => (animateTransform || property !== 'transform')
    && !(instance && ['left', 'top', 'width', 'height'].includes(property))
    && before[property] !== undefined && before[property] !== next[property]);
  if (changed.length) {
    const frames = [before, next].map(values => Object.fromEntries(changed.map(property => [property, values[property]])));
    const turn = changed.includes('transform') ? rotationFrames(root, before.transform, next.transform) : undefined;
    if (turn) [frames[0].transform, frames[1].transform] = turn;
    effects.push({ element: root, frames });
  }
  const children = layerChildren(root);
  const identities = children.map(identity);
  const available = new Set(previous.children);
  const matched = identities.map(({ id, kind }) => {
    const match = id && Array.from(available).find(layer => layer.id === id && layer.kind === kind);
    if (match) available.delete(match);
    return match || undefined;
  });
  identities.forEach(({ key }, index) => {
    if (matched[index]) return;
    const match = [...available].find(layer => layer.key === key);
    if (match) { matched[index] = match; available.delete(match); }
  });
  identities.forEach(({ label }, index) => {
    if (!label || matched[index] || identities.some((other, i) => i !== index && other.label === label)) return;
    const candidates = [...available].filter(layer => layer.label === label);
    if (candidates.length === 1) { matched[index] = candidates[0]; available.delete(candidates[0]); }
  });
  children.forEach((child, index) => {
    const match = matched[index];
    if (match) queueLayers(child, match, effects, true, childOffset);
    else if (child instanceof HTMLElement && child.dataset.xdType)
      effects.push({ element: child, frames: [{ opacity: 0 }, { opacity: getComputedStyle(child).opacity }] });
  });
  // Layers that left keep their previous place in the stacking order while they fade out.
  previous.children.forEach((layer, index) => {
    if (!available.has(layer)) return;
    const after = previous.children.slice(0, index).reverse().map(earlier => matched.indexOf(earlier)).find(i => i >= 0);
    dissolve(layer, childOffset, element => after !== undefined ? children[after].after(element)
      : children[0] ? children[0].before(element) : root.append(element), effects);
  });
}
