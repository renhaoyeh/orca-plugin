import { resolveComponent } from './design-components.ts';
import { layerAppearance, layerBounds } from './design-specs.ts';
import { exportShare } from './export.ts';
import type { ArtboardPayload, LoadedDesign } from './source.ts';
import { ux } from './source.ts';
import { walk } from './scene.ts';
import { verifyExport } from './verify.ts';

export async function exportComponentStates(home: string, design: LoadedDesign, selector: string) {
  const { summary, states, warnings } = await resolveComponent(design, selector);
  const frames = new Map<string, ArtboardPayload>();
  for (const { id, name, variant } of states) {
    if (!variant) continue;
    const box = layerBounds(variant.node);
    if (!box || box.width <= 0 || box.height <= 0) continue;
    const { sample: { data }, node } = variant;
    const bounds = { x: 0, y: 0, width: Math.ceil(box.width), height: Math.ceil(box.height) };
    if (bounds.width > 16384 || bounds.height > 16384 || bounds.width * bounds.height > 20 * 1024 * 1024) continue;
    const root = { ...node, transform: { tx: -box.x, ty: -box.y },
      meta: { ...node.meta, ux: { ...ux(node), states: undefined, interactions: undefined } } };
    const resources = new Set<string>();
    walk(root, layer => {
      const { image } = layerAppearance(layer);
      if (image) resources.add(image);
    });
    const board = { id, name, bounds, components: [], resources: [...resources] };
    const artboard = { id, type: 'artboard', artboard: { children: [root] } };
    frames.set(id, { ...data, board, bounds, node: artboard,
      agc: { children: [artboard], artboards: { [id]: { ...bounds, name } } } });
  }
  if (!frames.size) throw Error('No states have enough canvas geometry to render a preview.');
  const readFrame = async (id?: string) => {
    const frame = id && frames.get(id);
    if (!frame) throw Error('Component state frame is unavailable.');
    return frame;
  };
  const isolated: LoadedDesign = { ...design, share: undefined,
    prototype: { manifest: { name: summary.name, artboards: [...frames.values()].map(frame => frame.board),
      resources: design.prototype.manifest.resources } },
    artboard: readFrame, readArtboard: board => readFrame(board.id),
  };
  const exported = await exportShare(home, isolated, { requireThumbnails: false });
  const verification = await verifyExport(home, exported.directory);
  if (!('screens' in verification)) throw Error('The component preview was not verified as a state set.');
  const previews = new Map(verification.screens.map(screen => [screen.id, screen]));
  return { component: summary, directory: exported.directory, html: exported.html, manifest: exported.manifest,
    verificationReport: verification.report, pass: verification.pass && frames.size === states.length,
    complete: verification.complete && frames.size === states.length,
    states: states.map(({ id, name }) => {
      const preview = previews.get(id);
      return { id, name, html: exported.screens.find(screen => screen.id === id)?.html ?? null,
        image: preview && 'preview' in preview ? preview.preview : null,
        pass: preview?.pass ?? false, complete: preview?.complete ?? false,
        warnings: preview && 'warnings' in preview ? preview.warnings : undefined,
        error: preview?.error ?? (!frames.has(id) ? 'No usable canvas geometry for this state.' : undefined),
      };
    }), warnings };
}
