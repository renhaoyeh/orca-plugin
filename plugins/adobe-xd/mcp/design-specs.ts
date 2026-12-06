import { z } from 'zod';
import { children, ux, type ArtboardPayload } from './source.ts';
import type { XDNode } from './model.ts';
import { resolveFont } from './font-model.ts';
import { colorSchema, colorValue, colorVariable, designVariables, entries, variable } from './design-variables.ts';

const stateSchema = z.object({ stateId: z.string(), stateName: z.string().optional(), default: z.boolean().optional() });
const symbolSchema = z.object({ usedIn: z.array(z.string()).default([]), states: z.array(stateSchema).default([]) });
export type SymbolInfo = z.infer<typeof symbolSchema>;

export function symbolsOf(globals: Record<string, unknown>): Map<string, SymbolInfo> {
  return new Map(entries(globals.symbols).flatMap(([id, value]) => {
    const symbol = symbolSchema.safeParse(value);
    return symbol.success ? [[id, symbol.data]] : [];
  }));
}

/** The state an instance shows when it records no stateId: the flagged default, else the one sharing the symbol ID. */
export function defaultStateId(symbolId: string, info?: SymbolInfo) {
  return info?.states.find(state => state.default ?? state.stateId === symbolId)?.stateId ?? symbolId;
}

const safeId = /^[A-Za-z0-9_-]+$/;
const wireSchema = z.object({
  id: z.string().optional(), action: z.string().regex(safeId), triggerEvent: z.string().regex(safeId),
  properties: z.object({ destination: z.string().regex(safeId).optional(), transition: z.string().regex(safeId).optional(),
    easing: z.string().regex(safeId).optional(), duration: z.number().optional() }).optional(),
});
const bindingSchema = z.object({
  guid: z.string().optional(), enabled: z.boolean().optional(), valid: z.boolean().optional(),
  data: z.object({ interaction: z.unknown() }).optional(),
});
export function interactionReader(interactions: Record<string, unknown>) {
  const wires = new Map<string, z.output<typeof wireSchema>>();
  for (const [, group] of entries(interactions.interactions)) {
    if (!Array.isArray(group)) continue;
    for (const value of group) {
      const wire = wireSchema.safeParse(value);
      if (wire.success && wire.data.id) wires.set(wire.data.id, wire.data);
    }
  }
  return (node: XDNode, states: SymbolInfo['states'] = []) => {
    const bindings: unknown = ux(node).interactions;
    if (!Array.isArray(bindings)) return [];
    return bindings.flatMap(binding => {
      const reference = bindingSchema.safeParse(binding);
      if (!reference.success || reference.data.enabled === false || reference.data.valid === false) return [];
      const id = reference.data.guid;
      const inline = wireSchema.safeParse(reference.data.data?.interaction ?? binding);
      const wire = (id ? wires.get(id) : undefined) ?? (inline.success ? inline.data : undefined);
      if (!wire) return [];
      const { destination, transition, easing, duration } = wire.properties ?? {};
      return [{
        trigger: wire.triggerEvent, action: wire.action,
        ...(destination && { destination: { id: destination,
          kind: wire.action === 'state-transition' ? 'state' : /^(artboard|overlay)-transition$/.test(wire.action) ? 'screen' : 'layer',
          name: states.find(state => state.stateId === destination)?.stateName } }),
        animation: transition, easing, duration: duration === undefined ? undefined : Math.round(duration * 1000) / 1000,
      }];
    });
  };
}

export type Box = { x: number; y: number; width: number; height: number };
export type Matrix = { a: number; b: number; c: number; d: number; tx: number; ty: number };
const identity: Matrix = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
export const matrix = (node: XDNode): Matrix => ({ ...identity, ...node.transform });
export function multiply(p: Matrix, q: Matrix): Matrix {
  return { a: p.a*q.a+p.c*q.b, b: p.b*q.a+p.d*q.b, c: p.a*q.c+p.c*q.d, d: p.b*q.c+p.d*q.d,
    tx: p.a*q.tx+p.c*q.ty+p.tx, ty: p.b*q.tx+p.d*q.ty+p.ty };
}
function union(boxes: Box[]): Box | undefined {
  if (!boxes.length) return;
  const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y));
  return { x, y, width: Math.max(...boxes.map(box => box.x+box.width))-x, height: Math.max(...boxes.map(box => box.y+box.height))-y };
}
function transformed(box: Box, m: Matrix): Box {
  const points = [[box.x,box.y], [box.x+box.width,box.y], [box.x,box.y+box.height], [box.x+box.width,box.y+box.height]];
  const xs = points.map(([x,y]) => m.a*x+m.c*y+m.tx), ys = points.map(([x,y]) => m.b*x+m.d*y+m.ty);
  return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs)-Math.min(...xs), height: Math.max(...ys)-Math.min(...ys) };
}
/** Axis-aligned bounds of a layer in screen coordinates, as Adobe's View Specs shows them. */
export function screenBounds(node: XDNode, transform: Matrix, screen: Box): Box | undefined {
  const local = layerBounds(node);
  const box = local && transformed(local, transform);
  return box && { x: numeric(box.x - screen.x), y: numeric(box.y - screen.y), width: numeric(box.width), height: numeric(box.height) };
}
const circleSchema = z.object({ cx: z.number(), cy: z.number(), r: z.number().nonnegative() });
const lineSchema = z.object({ x1: z.number(), y1: z.number(), x2: z.number(), y2: z.number() });

export function layerBounds(node: XDNode, depth = 0): Box | undefined {
  if (depth > 150) throw Error('XD tree exceeds the supported nesting depth.');
  const metadata = ux(node), s = node.shape;
  if (node.text) {
    if (node.text.frame?.type === 'area' && node.text.frame.width !== undefined && node.text.frame.height !== undefined)
      return { x: 0, y: 0, width: node.text.frame.width, height: node.text.frame.height };
    const align = node.style?.textAttributes?.paragraphAlign;
    const lines = metadata.outlinesLayout?.static?.paragraphs?.flatMap(paragraph => paragraph.lines ?? []) ?? [];
    const bounds = lines.flatMap(line => {
      const b = line.layoutBounds;
      if (!b || b.right === undefined || b.ascent === undefined || b.descent === undefined) return [];
      const left = b.left ?? 0, width = b.right - left;
      return [{ x: left - (align === 'center' ? width / 2 : align === 'right' ? width : 0),
        y: (line.position ?? 0) + b.ascent, width, height: b.descent - b.ascent }];
    });
    if (bounds.length) return union(bounds);
  }
  if (s?.width !== undefined && s.height !== undefined) return { x: s.x ?? 0, y: s.y ?? 0, width: s.width, height: s.height };
  if (s?.type === 'circle') {
    const circle = circleSchema.safeParse(s);
    if (circle.success) {
      const {cx,cy,r} = circle.data;
      return { x: cx-r, y: cy-r, width: 2*r, height: 2*r };
    }
  }
  if (s?.type === 'line') {
    const line = lineSchema.safeParse(s);
    if (line.success) {
      const {x1,y1,x2,y2} = line.data;
      return { x: Math.min(x1,x2), y: Math.min(y1,y2), width: Math.abs(x2-x1), height: Math.abs(y2-y1) };
    }
  }
  if (metadata.width !== undefined && metadata.height !== undefined) return { x: 0, y: 0, width: metadata.width, height: metadata.height };
  return union(children(node).filter(child => child.visible !== false).flatMap(child => {
    const bounds = layerBounds(child, depth + 1);
    return bounds ? [transformed(bounds, matrix(child))] : [];
  }));
}

type Selection = { node: XDNode; transform: Matrix; component?: XDNode };

/** A state is drawn from its own frame origin at its symbol padding; this moves it onto the instance's frame. */
export function stateFrame(instance: XDNode, state: XDNode): Matrix {
  const outer = ux(instance), inner = ux(state);
  return { ...identity, tx: (outer.symbolPaddingLeft ?? 0) - (inner.symbolPaddingLeft ?? 0),
    ty: (outer.symbolPaddingTop ?? 0) - (inner.symbolPaddingTop ?? 0) };
}
function* layerSelections(root: XDNode): Generator<Selection & { alternative: boolean }> {
  function* visit(node: XDNode, transform: Matrix, component?: XDNode, depth = 0, alternative = false): Generator<Selection & { alternative: boolean }> {
    if (depth > 150) throw Error('XD tree exceeds the supported nesting depth.');
    const owner = ux(node).symbolId ? node : component;
    yield { node, transform, component: owner, alternative };
    for (const child of children(node)) yield* visit(child, multiply(transform, matrix(child)), owner, depth + 1, alternative);
    for (const state of ux(node).states ?? []) yield* visit(state, multiply(transform, stateFrame(node, state)), owner, depth + 1, true);
  }
  yield* visit(root, matrix(root));
}

export function findLayer(root: XDNode, selector: string): Selection {
  const found: Selection[] = [];
  for (const selection of layerSelections(root)) {
    const { node, alternative } = selection;
    if (node.id === selector) return selection;
    if (!alternative && (node.name === selector || node.text?.rawText === selector)) found.push(selection);
  }
  if (found.length > 1) throw Error('Layer name is ambiguous. Use one of these node IDs: ' + found.map(item => item.node.id).join(', '));
  if (!found.length) throw Error('Layer was not found in the selected screen.');
  return found[0];
}

const imageSchema = z.object({ pattern: z.object({ meta: z.object({ ux: z.object({ uid: z.string().regex(safeId) }) }) }) });
const gradientSchema = z.object({ gradient: z.object({
  x1: z.number().optional(), y1: z.number().optional(), x2: z.number().optional(), y2: z.number().optional(),
  meta: z.object({ ux: z.object({ gradientResources: z.object({
    type: z.string(), stops: z.array(z.object({ offset: z.number(), color: colorSchema })),
  }) }) }),
}) });
const strokeSchema = z.object({ type: z.string().optional(), color: colorSchema, width: z.number().optional(), align: z.string().optional(),
  dash: z.array(z.number().nonnegative()).optional() });
const radiusSchema = z.object({ r: z.union([z.number(), z.array(z.number())]).optional(), rx: z.number().optional() });
const numeric = (value: number) => Math.round(value * 1000) / 1000;

export function layerAppearance(node: XDNode) {
  const paint = colorSchema.safeParse(node.style?.fill?.color);
  const image = imageSchema.safeParse(node.style?.fill);
  const gradient = gradientSchema.safeParse(node.style?.fill);
  const rawStroke = strokeSchema.safeParse(node.style?.stroke);
  const stroke = rawStroke.success && rawStroke.data.type !== 'none' ? {
    color: colorValue(rawStroke.data.color), width: rawStroke.data.width ?? 1, align: rawStroke.data.align,
    dash: rawStroke.data.dash?.length ? rawStroke.data.dash : undefined,
  } : undefined;
  const radius = node.shape?.type === 'rect' ? radiusSchema.safeParse(node.shape) : undefined;
  const corners = radius?.success ? radius.data.r ?? radius.data.rx : undefined;
  const font = node.text ? resolveFont(node.style?.font) : undefined;
  const attributes = node.style?.textAttributes;
  const range = ux(node).rangedStyles?.[0];
  const color = paint.success ? colorValue(paint.data) : undefined;
  const stops = gradient.success ? gradient.data.gradient.meta.ux.gradientResources : undefined;
  const g = gradient.success ? gradient.data.gradient : undefined;
  const angle = g ? numeric(Math.atan2((g.x2 ?? 0) - (g.x1 ?? 0), (g.y1 ?? 0) - (g.y2 ?? 1)) * 180 / Math.PI) : undefined;
  const gradientCss = stops?.stops.length && (stops.type === 'linear' || stops.type === 'radial') ?
    (stops.type === 'linear' ? 'linear-gradient(' + angle + 'deg, ' : 'radial-gradient(')
      + stops.stops.map(stop => colorValue(stop.color) + ' ' + numeric(stop.offset * 100) + '%').join(', ') + ')' : undefined;
  return {
    text: node.text?.rawText, image: image.success ? image.data.pattern.meta.ux.uid : undefined,
    visible: node.visible !== false, color, gradient: gradientCss, stroke, corners,
    opacity: node.style?.opacity ?? 1,
    typography: font ? {
      family: font.family, style: node.style?.font?.style || node.style?.font?.fontStyle || 'Regular',
      postscriptName: node.style?.font?.postscriptName, weight: font.weight, italic: font.italic, size: font.size,
      lineHeight: attributes?.lineHeight, letterSpacing: numeric((range?.charSpacing ?? font.charSpacing ?? 0) * font.size / 1000),
      alignment: attributes?.paragraphAlign ?? 'left', transform: attributes?.textTransform,
      ranges: ux(node).rangedStyles?.map(r => ({
        length: r.length, family: r.fontFamily, style: r.fontStyle, size: r.fontSize, spacing: r.charSpacing,
        color: r.fill?.value, underline: r.underline, strikethrough: r.strikethrough,
      })),
    } : undefined,
  };
}

export function layoutPins(node: XDNode) {
  return Object.fromEntries(Object.entries(ux(node)).filter(([key, value]) => /^(constraint|symbolPadding)/.test(key)
    && (typeof value === 'number' || typeof value === 'boolean')));
}

export function screenSpecs(data: ArtboardPayload, selector?: string, screens: ReadonlyMap<string, string> = new Map()) {
  const variables = designVariables(data.globals);
  const screen = { id: data.board.id, name: data.board.name, width: data.bounds.width, height: data.bounds.height };
  if (!selector) return { screen, colors: variables.colors.filter(color => !color.skip && color.usedIn.includes(screen.id)),
    characterStyles: variables.characterStyles.filter(style => !style.skip && style.usedIn.includes(screen.id)),
  };
  return { screen, ...layerSpec(findLayer(data.node, selector), data.bounds, { variables, screens,
    symbols: symbolsOf(data.globals), boundWires: interactionReader(data.interactions) }) };
}

export type PreviewLayerSpec = {
  geometry?: Box;
  css: string;
  cssWithVariables: string;
  component?: { name?: string; current?: string; states: { id: string; name: string }[] };
  typography?: { family: string; style: string; size: number; lineHeight?: number; letterSpacing: number; alignment: string };
  color?: string;
  opacity: number;
  text?: string;
};

export function previewSpecs(data: ArtboardPayload, variables = designVariables(data.globals)) {
  const context = { variables, symbols: symbolsOf(data.globals),
    boundWires: interactionReader(data.interactions), screens: new Map<string, string>() };
  const specs = new Map<string, PreviewLayerSpec>();
  for (const selection of layerSelections(data.node)) {
    const { node } = selection;
    if (node === data.node || specs.has(node.id)) continue;
    const { layer, css, cssWithVariables } = layerSpec(selection, data.bounds, context);
    const { component, typography, color, opacity, text } = layer;
    specs.set(node.id, { geometry: layer.geometry, css, cssWithVariables, color, opacity, text,
      ...(typography && { typography: { family: typography.family, style: typography.style, size: typography.size,
        lineHeight: typography.lineHeight, letterSpacing: typography.letterSpacing, alignment: typography.alignment } }),
      ...(component && { component: { name: component.name, current: component.stateId,
        states: component.states.map(state => ({ id: state.stateId, name: state.stateName ?? state.stateId })),
      } }),
    });
  }
  return Object.fromEntries(specs);
}

function layerSpec(selected: Selection, bounds: Box, { variables, symbols, boundWires, screens }: {
  variables: ReturnType<typeof designVariables>;
  symbols: ReturnType<typeof symbolsOf>;
  boundWires: ReturnType<typeof interactionReader>;
  screens: ReadonlyMap<string, string>;
}) {
  const { node, transform, component: owner } = selected;
  const appearance = layerAppearance(node);
  const preciseBounds = screenBounds(node, transform, bounds);
  const rotation = numeric(Math.atan2(transform.b, transform.a) * 180 / Math.PI);
  const geometry = preciseBounds && { x: Math.round(preciseBounds.x), y: Math.round(preciseBounds.y),
    width: Math.round(preciseBounds.width), height: Math.round(preciseBounds.height), rotation };
  const symbolId = owner && ux(owner).symbolId;
  const states = symbolId ? symbols.get(symbolId)?.states ?? [] : [];
  const interactions = [...boundWires(node, states), ...(owner && owner !== node ? boundWires(owner, states) : [])]
    .map(wire => wire.destination?.kind === 'screen' ? { ...wire, destination: { ...wire.destination, name: screens.get(wire.destination.id) } } : wire);
  const rules: [string, string, string?][] = [['position', 'absolute']];
  if (geometry) rules.push(['left', geometry.x + 'px'], ['top', geometry.y + 'px'], ['width', geometry.width + 'px'], ['height', geometry.height + 'px']);
  if (rotation) rules.push(['transform', 'rotate(' + rotation + 'deg)']);
  if (!appearance.visible) rules.push(['visibility', 'hidden']);
  if (appearance.opacity !== 1) rules.push(['opacity', String(appearance.opacity)]);
  const typography = appearance.typography;
  if (typography) {
    const style = typography.italic ? 'italic' : 'normal';
    const weight = typography.weight === 400 ? 'normal' : typography.weight === 700 ? 'bold' : String(typography.weight);
    rules.push(['font-family', typography.family, variable('font-family', typography.family)],
      ['font-style', style, variable('font-style', style)], ['font-weight', weight, variable('font-weight', weight)],
      ['font-size', typography.size + 'px', variable('font-size', typography.size)]);
    if (typography.lineHeight !== undefined) rules.push(['line-height', typography.lineHeight + 'px', variable('line-spacing', typography.lineHeight)]);
    rules.push(['letter-spacing', typography.letterSpacing + 'px', variable('character-spacing', typography.letterSpacing)], ['text-align', typography.alignment]);
    if (typography.transform && /^(uppercase|lowercase|capitalize)$/.test(typography.transform)) rules.push(['text-transform', typography.transform]);
  }
  const variableForColor = (value: string) => variables.colors.find(item => item.value === value && item.isFromAsset)?.variable ?? colorVariable(value);
  if (appearance.color) rules.push([typography ? 'color' : 'background-color', appearance.color, variableForColor(appearance.color)]);
  if (appearance.gradient) rules.push(['background-image', appearance.gradient]);
  if (appearance.stroke) rules.push(['border', appearance.stroke.width + 'px ' + (appearance.stroke.dash ? 'dashed' : 'solid') + ' ' + appearance.stroke.color]);
  if (appearance.corners !== undefined) rules.push(['border-radius', [appearance.corners].flat().map(value => value + 'px').join(' ')]);
  const css = rules.map(([property,value]) => property + ': ' + value + ';').join('\n');
  const cssWithVariables = rules.map(([property,value,name]) => property + ': ' + (name ? 'var(' + name + ')' : value) + ';').join('\n');
  const referencedVariables = Object.fromEntries(rules.flatMap(([,value,name]) => name ? [[name,value]] : []));
  return { layer: { id: node.id, name: node.name, type: node.type, geometry, preciseBounds, ...appearance,
    colorVariable: appearance.color && variableForColor(appearance.color), pins: layoutPins(node),
    component: owner && { id: symbolId, name: owner.name, instanceId: owner.id, stateId: ux(owner).stateId, states },
  }, interactions, css, cssWithVariables, referencedVariables };
}

