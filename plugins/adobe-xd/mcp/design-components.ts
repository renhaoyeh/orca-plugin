import { children, ux, type ArtboardPayload, type LoadedDesign } from './source.ts';
import type { XDNode } from './model.ts';
import { defaultStateId, interactionReader, layerAppearance, layerBounds, layoutPins, symbolsOf, type SymbolInfo } from './design-specs.ts';

type Sample = { node: XDNode; data: ArtboardPayload };
type Component = { id: string; info: SymbolInfo; samples: Sample[] };
type Variant = { sample: Sample; node: XDNode; stateId: string };
const rootKey = 'root';
const baseName = (name?: string) => name?.replace(/\s+[–—-]\s+\d+$/u, '').trim();
const instanceRef = ({ node, data }: Sample) => ({ nodeId: node.id, screenId: data.board.id, screen: data.board.name });

function mostCommon<T>(values: T[]): T | undefined {
  const counts = new Map<string, { value: T; count: number }>();
  let best: { value: T; count: number } | undefined;
  for (const value of values) {
    const key = JSON.stringify(value);
    const entry = counts.get(key) ?? { value, count: 0 };
    counts.set(key, entry);
    if (++entry.count > (best?.count ?? 0)) best = entry;
  }
  return best?.value;
}

function metadata(component: Component, design: LoadedDesign) {
  const { id, info, samples } = component;
  const master = samples.find(sample => ux(sample.node).isMaster);
  const used = new Set([...info.usedIn, ...samples.map(sample => sample.data.board.id)]);
  const states = new Map(info.states.map(state => [state.stateId, {
    id: state.stateId, name: state.stateName ?? state.stateId, default: state.default ?? state.stateId === id,
  }]));
  const defaultId = defaultStateId(id, info);
  for (const sample of samples) {
    for (const { node, stateId } of variants(sample, defaultId)) {
      if (!states.has(stateId)) states.set(stateId, {
        id: stateId, name: ux(node).stateName ?? (stateId === defaultId ? 'Default State' : stateId), default: stateId === defaultId,
      });
    }
  }
  return {
    id, name: master?.node.name || mostCommon(samples.flatMap(({ node }) => baseName(node.name) || [])) || id,
    states: [...states.values()],
    screens: design.prototype.manifest.artboards.filter(board => used.has(board.id)).map(({ id, name }) => ({ id, name })),
    instanceCount: samples.filter(({ node }) => !ux(node).isMaster).length,
    hasCanvasMaster: Boolean(master),
  };
}

async function componentIndex(design: LoadedDesign) {
  const symbols = symbolsOf(await design.globalResources());
  const components = new Map<string, Component>([...symbols].map(([id, info]) => [id, { id, info, samples: [] }]));
  const warnings: { screenId: string; error: string }[] = [];
  function scan(node: XDNode, data: ArtboardPayload, depth = 0) {
    if (depth > 150) throw Error('XD tree exceeds the supported nesting depth.');
    const id = ux(node).symbolId;
    if (id) {
      const component = components.get(id) ?? { id, info: { usedIn: [], states: [] }, samples: [] };
      component.samples.push({ node, data });
      components.set(id, component);
    }
    children(node).forEach(child => scan(child, data, depth + 1));
  }
  const boards = design.prototype.manifest.artboards;
  for (let offset = 0; offset < boards.length; offset += 4) {
    const batch = boards.slice(offset, offset + 4);
    const results = await Promise.allSettled(batch.map(board => design.readArtboard(board)));
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') scan(result.value.node, result.value);
      else warnings.push({ screenId: batch[i].id, error: 'Could not read this screen’s component instances.' });
    });
  }
  return { components, warnings };
}

export async function listComponents(design: LoadedDesign) {
  const { components, warnings } = await componentIndex(design);
  return { components: [...components.values()].map(component => metadata(component, design)), warnings };
}

function variants(sample: Sample, defaultId: string): Variant[] {
  return [sample.node, ...(ux(sample.node).states ?? [])].map(node => ({
    sample, node, stateId: ux(node).stateId || (node === sample.node ? defaultId : node.id),
  }));
}

function layerKeys(variant: Variant) {
  const syncMap = { ...ux(variant.sample.node).syncMap, ...ux(variant.node).syncMap };
  const ids = new Map(Object.entries(syncMap).map(([master, instance]) => [instance, master]));
  const master = ux(variant.sample.node).isMaster;
  function walk(node: XDNode, path: string): LayerKey {
    const id = ids.get(node.id) ?? (master ? node.id : undefined);
    const key = path === '' ? rootKey : id ? 'master:' + id : 'path:' + path;
    return { key, node, children: children(node).map((child, i) => walk(child, path + '/' + i + ':' + (child.type ?? 'layer'))) };
  }
  return walk(variant.node, '');
}

type LayerKey = { key: string; node: XDNode; children: LayerKey[] };
function indexLayers(tree: LayerKey, output = new Map<string, LayerKey>()) {
  output.set(tree.key, tree);
  tree.children.forEach(layer => indexLayers(layer, output));
  return output;
}

function propValues(node: XDNode) {
  const { text, image, visible, color } = layerAppearance(node);
  return { text: text ?? null, image: image ?? null, visible, color: color ?? null };
}

function layerProperties(node: XDNode, root: boolean) {
  const appearance = layerAppearance(node);
  const transform = root && node.transform
    ? Object.fromEntries(Object.entries(node.transform).filter(([key]) => key !== 'tx' && key !== 'ty'))
    : node.transform;
  return { type: node.type, bounds: layerBounds(node),
    transform: transform && Object.keys(transform).length ? transform : undefined, ...appearance,
    text: appearance.text ?? null, image: appearance.image ?? null, color: appearance.color ?? null, pins: layoutPins(node) };
}

function stateModel(variant: Variant, examples: Variant[]) {
  const tree = layerKeys(variant);
  const fromMaster = Boolean(ux(variant.sample.node).isMaster);
  const samples = examples.map(example => indexLayers(layerKeys(example)));
  function project({ key, node, children }: LayerKey): LayerModel {
    const matched = samples.flatMap(sample => sample.get(key)?.node ?? []);
    const properties = layerProperties(node, key === rootKey);
    if (!fromMaster && matched.length && !key.startsWith('path:')) {
      const values = matched.map(propValues);
      Object.assign(properties, {
        text: mostCommon(values.map(value => value.text)), image: mostCommon(values.map(value => value.image)),
        visible: mostCommon(values.map(value => value.visible)), color: mostCommon(values.map(value => value.color)),
      });
    }
    return { key, name: node.name, ...properties, examplesWithLayer: matched.length, children: children.map(project) };
  }
  return { tree: project(tree), origin: fromMaster ? 'canvas-master' : 'instance-consensus', example: instanceRef(variant.sample) };
}

type LayerModel = ReturnType<typeof layerProperties> & {
  key: string; name?: string; examplesWithLayer: number; children: LayerModel[];
};
type StateModel = ReturnType<typeof stateModel>;
function flatten({ key, children, name: _name, examplesWithLayer: _count, ...properties }: LayerModel, output = new Map<string, typeof properties>()) {
  output.set(key, properties);
  children.forEach(child => flatten(child, output));
  return output;
}

function changes(before: object, after: object) {
  const oldValues = new Map<string, unknown>(Object.entries(before));
  return Object.entries(after).flatMap(([field, value]: [string, unknown]) => {
    const previous = oldValues.get(field);
    oldValues.delete(field);
    return JSON.stringify(previous) !== JSON.stringify(value) ? [{ field, from: previous ?? null, to: value ?? null }] : [];
  }).concat([...oldValues].flatMap(([field, from]) => from === undefined ? [] : [{ field, from, to: null }]));
}

function stateDifferences(base: StateModel, state: StateModel) {
  const reference = flatten(base.tree), layers = flatten(state.tree);
  return {
    added: [...layers.keys()].filter(key => !reference.has(key)),
    removed: [...reference.keys()].filter(key => !layers.has(key)),
    changed: [...layers].flatMap(([key, layer]) => {
      const original = reference.get(key);
      const fields = original ? changes(original, layer) : [];
      return fields.length ? [{ key, fields }] : [];
    }),
  };
}

export async function resolveComponent(design: LoadedDesign, selector: string) {
  const { components, warnings } = await componentIndex(design);
  const catalog = [...components.values()].map(entry => ({ entry, summary: metadata(entry, design) }));
  const exact = catalog.find(({ summary }) => summary.id === selector);
  const matches = exact ? [exact] : catalog.filter(({ summary }) => summary.name === selector);
  if (!matches.length) throw Error('Component not found. Use list_components to find its symbol ID.');
  if (matches.length !== 1) throw Error('Component name is ambiguous. Matching IDs: ' + matches.map(match => match.summary.id).join(', '));
  const { entry, summary } = matches[0];
  const defaultId = summary.states.find(state => state.default)?.id ?? summary.id;
  const allVariants = entry.samples.flatMap(sample => variants(sample, defaultId));
  function representative(examples: Variant[], preferred?: Sample) {
    return examples.map(example => ({
      example, master: Number(Boolean(ux(example.sample.node).isMaster)),
      preferred: Number(example.sample === preferred),
      coverage: indexLayers(layerKeys(example)).size,
    })).sort((a, b) => b.master - a.master || b.preferred - a.preferred || b.coverage - a.coverage)[0]?.example;
  }
  const defaultSample = representative(allVariants.filter(variant => variant.stateId === defaultId))?.sample;
  const states = summary.states.map(state => {
    const examples = allVariants.filter(variant => variant.stateId === state.id);
    const variant = representative(examples, defaultSample);
    return { ...state, variant, model: variant && stateModel(variant, examples) };
  });
  return { summary, entry, states, warnings };
}

export async function getComponent(design: LoadedDesign, selector: string) {
  const { summary, entry, states, warnings } = await resolveComponent(design, selector);
  const baseline = states.find(state => state.default)?.model;
  const models = new Map(states.flatMap(state => state.model ? [[state.id, flatten(state.model.tree)] as const] : []));
  const defaultId = states.find(state => state.default)?.id ?? summary.id;
  const instances = entry.samples.filter(({ node }) => !ux(node).isMaster).map(sample => {
    const [variant] = variants(sample, defaultId);
    const reference = models.get(variant.stateId);
    const overrides = [...indexLayers(layerKeys(variant)).values()].flatMap(({ key, node }) => {
      const model = reference?.get(key);
      if (!model || key.startsWith('path:')) return [];
      const { text, image, visible, color } = model;
      const fields = changes({ text, image, visible, color }, propValues(node));
      return fields.length ? [{ key, nodeId: node.id, fields }] : [];
    });
    return { ...instanceRef(sample), stateId: variant.stateId, overrides };
  });
  return { component: summary, structure: baseline ?? null, states: states.map(({ variant, model, ...state }) => ({
    ...state, available: Boolean(model), structure: model ?? null,
    differences: baseline && model ? stateDifferences(baseline, model) : null,
    interactions: variant ? interactionReader(variant.sample.data.interactions)(variant.node,
      entry.info.states) : [],
  })), instances, warnings };
}
