import { z } from 'zod';
import { readEmbeddedSymbols, type XDNode } from './model.ts';
import { ux, type ArtboardPayload } from './source.ts';

const wire = z.object({
  action: z.string(),
  properties: z.object({ destination: z.string().optional() }).optional(),
});
const binding = z.object({
  guid: z.string().optional(), enabled: z.boolean().optional(), valid: z.boolean().optional(),
  data: z.object({ interaction: wire }).optional(),
});
const wireGroups = z.record(z.string(), z.array(z.unknown()));
const identifiedWire = wire.extend({ id: z.string() });
const imageFill = z.object({
  type: z.literal('pattern'), pattern: z.object({ meta: z.object({ ux: z.object({ uid: z.string().regex(/^[\w-]+$/) }) }) }),
});
const stateId = (node: XDNode) => ux(node).stateId ?? ux(node).symbolId;

export function withEmbeddedStates(data: ArtboardPayload): ArtboardPayload {
  const masters = new Map<string, XDNode>();
  for (const master of readEmbeddedSymbols(data.agc.resources)) {
    const id = ux(master).symbolId;
    if (id) masters.set(id, master);
  }
  if (!masters.size) return data;

  const wires = new Map<string, z.output<typeof wire>>();
  const groups = wireGroups.safeParse(data.interactions.interactions ?? {});
  if (groups.success) for (const raw of Object.values(groups.data).flat()) {
    const parsed = identifiedWire.safeParse(raw);
    if (parsed.success) wires.set(parsed.data.id, parsed.data);
  }

  const resources = new Set(data.board.resources);
  function visit(node: XDNode, active = new Set<string>(), embedded = false): XDNode {
    const metadata = ux(node);
    const symbol = metadata.symbolId;
    const master = symbol ? masters.get(symbol) : undefined;
    const included = new Set([stateId(node), ...(metadata.states ?? []).map(stateId)]);
    const states = [...metadata.states ?? []].map(state => ({ node: state, embedded }));
    const available = new Map(master ? [master, ...ux(master).states ?? []].map(state => [stateId(state), state]) : []);
    if (symbol && !active.has(symbol) && available.size) {
      const queue = [node, ...metadata.states ?? []];
      for (const state of queue) {
        const bindings = ux(state).interactions;
        if (!Array.isArray(bindings)) continue;
        for (const raw of bindings) {
          const parsed = binding.safeParse(raw);
          if (!parsed.success || parsed.data.enabled === false || parsed.data.valid === false) continue;
          const { guid, data } = parsed.data;
          const action = (guid ? wires.get(guid) : undefined) ?? data?.interaction;
          const target = action?.properties?.destination;
          if (action?.action !== 'state-transition' || !target || included.has(target)) continue;
          const fallback = available.get(target);
          if (!fallback) continue;
          included.add(target);
          const { states: _otherStates, ...fallbackMeta } = ux(fallback);
          const variant = { ...fallback, meta: { ...fallback.meta, ux: fallbackMeta } };
          states.push({ node: variant, embedded: true });
          queue.push(variant);
        }
      }
    }
    if (embedded) {
      const image = imageFill.safeParse(node.style?.fill);
      if (image.success) resources.add(image.data.pattern.meta.ux.uid);
    }
    const nextActive = symbol ? new Set([...active, symbol]) : active;
    const descend = (child: XDNode) => visit(child, nextActive, embedded);
    return {
      ...node,
      ...(node.children && { children: node.children.map(descend) }),
      ...(node.group?.children && { group: { ...node.group, children: node.group.children.map(descend) } }),
      ...(node.artboard?.children && { artboard: { ...node.artboard, children: node.artboard.children.map(descend) } }),
      ...(states.length && { meta: { ...node.meta, ux: { ...metadata,
        states: states.map(state => visit(state.node, nextActive, state.embedded)),
      } } }),
    };
  }
  const node = visit(data.node);
  return { ...data, board: { ...data.board, resources: [...resources] }, node, agc: { ...data.agc, children: [node] } };
}
