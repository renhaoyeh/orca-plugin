import { children, ux, limitations, type ArtboardPayload } from './source.ts';
import { defaultStateId, matrix, multiply, screenBounds, type Matrix, layerAppearance, layoutPins, symbolsOf, type Box } from './design-specs.ts';
import type { XDNode } from './model.ts';

export type ArtboardData = { node: XDNode };
export function walk(node: XDNode, visit: (node: XDNode) => void, depth = 0): void {
  if (depth > 150) throw Error('XD tree exceeds the supported nesting depth.');
  visit(node);
  for (const child of children(node)) walk(child, visit, depth + 1);
  for (const state of ux(node).states || []) walk(state, visit, depth + 1);
}

export function inspectBoard(data: ArtboardData) {
  const counts: Record<string, number> = {}, components: { id: string; name?: string; states: number }[] = [], text: { id: string; text: string }[] = [], unsupported = new Set<string>();
  walk(data.node, node => {
    counts[node.type] = (counts[node.type] || 0) + 1;
    if (node.text && typeof node.text.rawText === 'string' && text.length < 100) text.push({ id: node.id, text: node.text.rawText });
    const states = ux(node).states;
    if (states?.length) components.push({ id: node.id, name: node.name, states: states.length + 1 });
    if (node.shape && !['rect', 'circle', 'line', 'polygon', 'path'].includes(node.shape.type)) unsupported.add(node.shape.type);
  });
  return { counts, components, text, unsupported: [...unsupported], limitations };
}

export function getNode(data: ArtboardPayload, id: string, depth = 1) {
  const symbols = symbolsOf(data.globals);
  let selected: XDNode | undefined;
  walk(data.node, node => { if (node.id === id && !selected) selected = node; });
  if (!selected) throw Error('Node ID was not found in this artboard.');
  let remaining = 500;
  function project(node: XDNode, level: number): Record<string, unknown> {
    if (--remaining < 0) throw Error('Node result exceeds 500 nodes; request a smaller subtree.');
    const u = ux(node);
    return { id: node.id, name: node.name, type: node.type, visible: node.visible !== false,
      transform: node.transform, style: node.style, shape: node.shape, text: node.text?.rawText,
      width: u.width, height: u.height, rangedStyles: u.rangedStyles, mask: u.isMaskGroup ? u.clipPathResources : undefined,
      constraints: Object.fromEntries(Object.entries(u).filter(([k]) => k.startsWith('constraint'))),
      component: componentRef(node, symbols),
      state: u.stateId || u.symbolId, states: (u.states || []).map(s => ({ id: ux(s).stateId || ux(s).symbolId, name: s.name })),
      interactions: u.interactions, childCount: children(node).length,
      children: level > 0 ? children(node).map(c => project(c, level - 1)) : undefined };
  }
  return { node: project(selected, depth), coordinateSpace: 'Local to the parent; compose ancestor transform matrices for artboard coordinates.', limitations };
}

/** The component an instance or canvas master belongs to, and the state it shows. */
function componentRef(node: XDNode, symbols: ReturnType<typeof symbolsOf>) {
  const { symbolId, stateId, stateName, isMaster } = ux(node);
  if (!symbolId) return undefined;
  const info = symbols.get(symbolId), defaultId = defaultStateId(symbolId, info), shown = stateId || defaultId;
  return { id: symbolId, stateId: shown, master: isMaster ? true as const : undefined,
    stateName: info?.states.find(state => state.stateId === shown)?.stateName ?? stateName ?? (shown === defaultId ? 'Default State' : undefined) };
}

/** Layers of one component instance that carry content a prop could set, keyed by master layer ID when syncMap has it. */
function instanceContent(instance: XDNode) {
  const masterLayer = new Map(Object.entries(ux(instance).syncMap ?? {}).map(([master, own]) => [own, master]));
  const content: { nodeId: string; masterLayer?: string; text?: string; image?: string; hidden?: true }[] = [];
  function visit(node: XDNode, depth: number) {
    if (depth > 150) throw Error('XD tree exceeds the supported nesting depth.');
    const { text, image, visible } = layerAppearance(node);
    if (text !== undefined || image || !visible)
      content.push({ nodeId: node.id, masterLayer: masterLayer.get(node.id), text, image, hidden: visible ? undefined : true });
    if (visible) children(node).forEach(child => visit(child, depth + 1));
  }
  children(instance).forEach(child => visit(child, 0));
  return content;
}

type LayoutNode = {
  id: string; name?: string; type: string; hidden?: true;
  bounds?: Box; pins?: ReturnType<typeof layoutPins>; text?: string;
  component?: NonNullable<ReturnType<typeof componentRef>> & { content: ReturnType<typeof instanceContent> };
  children?: LayoutNode[];
};

/** One screen as a layer tree in parent coordinates, with component instances collapsed to references. */
export function getLayout(data: ArtboardPayload) {
  const symbols = symbolsOf(data.globals);
  let remaining = 3000;
  function project(node: XDNode, parent: Matrix, depth: number): LayoutNode {
    const transform = multiply(parent, matrix(node));
    if (depth > 150) throw Error('XD tree exceeds the supported nesting depth.');
    if (--remaining < 0) throw Error('Screen layout exceeds 3000 layers; use get_node on a subtree.');
    const pins = layoutPins(node);
    const base = { id: node.id, name: node.name, type: node.type, hidden: node.visible === false ? true as const : undefined,
      bounds: screenBounds(node, transform, data.bounds), pins: Object.keys(pins).length ? pins : undefined };
    const component = componentRef(node, symbols);
    if (component) return { ...base, component: { ...component, content: instanceContent(node) } };
    const nested = children(node);
    return { ...base, text: node.text?.rawText, children: nested.length ? nested.map(child => project(child, transform, depth + 1)) : undefined };
  }
  return {
    screen: { id: data.board.id, name: data.board.name, width: data.bounds.width, height: data.bounds.height },
    layout: children(data.node).map(child => project(child, matrix(data.node), 0)),
    coordinateSpace: 'Bounds are axis-aligned screen coordinates, matching get_specs and Adobe View Specs.',
    limitations,
  };
}

