import { readFile } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { z } from 'zod';
import { agcSchema, boundsSchema, componentSchema, manifestSchema, remotePrototypeSchema, snapshotPrototypeSchema } from './model.ts';
import type { Bounds, XDArtboard, XDComponent, XDNode, XDMetadata, XDPrototype } from './model.ts';
import { downloadHttps } from './download.ts';

const storageComponentSchema = componentSchema.extend({
  version: z.string().optional(), 'uxdesign#containingArtboards': z.array(z.string()).optional(),
});
const storageBoundsSchema = boundsSchema.extend({ x: z.number().default(0), y: z.number().default(0) });
const storageNodeSchema = z.object({
  path: z.string().optional(), name: z.string().optional(), 'uxdesign#bounds': storageBoundsSchema.optional(),
  components: z.array(storageComponentSchema).optional(),
  get children() { return z.array(storageNodeSchema).optional(); },
});
const storageManifestSchema = storageNodeSchema.extend({ 'manifest-format-version': z.number().positive(), children: z.array(storageNodeSchema) });
type StorageComponent = z.infer<typeof storageComponentSchema>;
type Manifest = z.infer<typeof manifestSchema>;
export type ArtboardPayload = { board: XDArtboard; agc: z.infer<typeof agcSchema>; node: XDNode; bounds: Bounds; interactions: Record<string, unknown>; globals: Record<string, unknown> };
export type LoadedDesign = {
  directory: string | null; prototype: XDPrototype; share?: ShareUrl;
  artboard(selector?: string): Promise<ArtboardPayload>;
  readArtboard(board: XDArtboard): Promise<ArtboardPayload>;
  globalResources(): Promise<Record<string, unknown>>;
  image(component: XDComponent | undefined, key: string): Promise<Buffer>;
};
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function componentRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw Error('XD component data must be a JSON object.');
  return value;
}

export const children = (node: XDNode): XDNode[] => node.children || node.group?.children || node.artboard?.children || [];
export const ux = (node: XDNode): XDMetadata => node.meta?.ux || {};
export const limitations = ['Fixed coordinates; responsive constraints are not implemented.',
  'Auto-Animate approximates matched layer geometry and styles; gradient paints, unmatched outgoing layers and other Adobe-specific effects may differ.',
  'Alpha/image masks, compound winding and asymmetric corner radii are not implemented.',
  'Font availability depends on installed fonts and access to Google Fonts; unavailable faces fall back to Arial/sans-serif.'];
function json(text: string): unknown {
  try { return JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { throw Error('XD source contains invalid JSON.'); }
}
const MAX_ARTBOARD_PIXELS = 20 * 1024 * 1024;

function adobeUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port
    || !['xd.adobe.com', 'cdn-sharing.adobecc.com'].includes(url.hostname))
    throw Error('Use an HTTPS Adobe XD share or cdn-sharing.adobecc.com manifest URL.');
  return url;
}

type ShareUrl = { id: string; screenId?: string };
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const sharePath = new RegExp(`^/view/(${uuid}(?:-[0-9a-f]{1,32})?)(?:/grid|/screen/(${uuid}))?/?$`, 'i');
/** The public Adobe share page for a share or one of its screens. Share IDs are validated by parseShareUrl. */
export function adobeShareUrl(share: ShareUrl, screenId?: string): string {
  return `https://xd.adobe.com/view/${share.id}/` + (screenId ? `screen/${encodeURIComponent(screenId)}/` : '');
}

export function parseShareUrl(source: string): ShareUrl | undefined {
  const url = adobeUrl(source);
  if (url.hostname !== 'xd.adobe.com' || !/^\/view\//i.test(url.pathname)) return;
  const match = sharePath.exec(url.pathname);
  if (!match) throw Error('Use an Adobe XD /view/<share>, /grid, or /screen/<screenId> URL with a valid share and screen ID.');
  return { id: match[1].toLowerCase(), ...(match[2] && { screenId: match[2].toLowerCase() }) };
}

export function download(value: string, fetcher: typeof fetch = fetch): Promise<Buffer> {
  return downloadHttps(value, { validate: adobeUrl, service: 'Adobe',
    httpHint: ' The share may be private or expired.', fetcher });
}

export function componentUrl(prototype: XDPrototype, component: XDComponent | undefined): string {
  if (!component?.id) throw Error('XD component is missing.');
  if (!prototype.linkTemplate) throw Error('XD remote component link is unavailable for this local snapshot.');
  const base = prototype.linkTemplate.href.split('{')[0];
  const url = adobeUrl(`${base};revision=${encodeURIComponent(component.revision ?? '0')}`);
  for (const [key, value] of Object.entries(prototype.linkTemplate.data || {})) url.searchParams.set(key, String(value));
  url.searchParams.set('component_id', component.id);
  return url.href;
}

function normalizeStorage(value: z.output<typeof storageManifestSchema>): Manifest {
  const component = (c: StorageComponent): XDComponent => ({ ...c, revision: c.revision ?? c.version ?? '0' });
  const branch = (path: string) => value.children.find(node => node.path === path);
  const resources = branch('resources')?.components ?? [];
  const interaction = branch('interactions')?.components?.[0];
  const globalResource = branch('globalResources')?.components?.[0];
  return {
    name: value.name ?? '',
    interactions: interaction ? component(interaction) : undefined,
    globalResources: globalResource ? component(globalResource) : undefined,
    resources: Object.fromEntries(resources.flatMap(c => c.path === undefined ? [] : [[c.path, component(c)]])),
    artboards: (branch('artwork')?.children ?? []).flatMap(node => {
      if (!node.path?.startsWith('artboard-')) return [];
      const id = node.path.slice('artboard-'.length);
      const components = [...(node.components ?? []), ...(node.children ?? []).flatMap(child => child.components ?? [])];
      return [{
        id, name: node.name ?? id, bounds: node['uxdesign#bounds'] ?? { x: 0, y: 0, width: 0, height: 0 },
        components: components.map(component),
        resources: resources.flatMap(c => c.path && c['uxdesign#containingArtboards']?.includes(id) ? [c.path] : []),
      }];
    }),
  };
}

export function validatePrototype(input: unknown, source: string): XDPrototype {
  const embedded = remotePrototypeSchema.safeParse(input);
  if (embedded.success) return embedded.data;
  // The CDN returns a storage tree or a flat manifest; the sharing bootstrap wraps the manifest and link.
  const flat = manifestSchema.safeParse(input);
  const storage = flat.success ? undefined : storageManifestSchema.safeParse(input);
  const manifest = flat.success ? flat.data : storage?.success ? normalizeStorage(storage.data) : undefined;
  if (!manifest) throw Error('The source is not an XD prototype manifest.');
  const url = adobeUrl(source), data = Object.fromEntries(url.searchParams);
  delete data.component_id;
  delete data.component_path;
  url.search = '';
  url.pathname = url.pathname.replace(/;revision=[^/;]+$/, '');
  return { manifest, linkTemplate: { href: url.href, data } };
}

// Parse embedded JSON as data, never execute the Adobe page's JavaScript.
export function embeddedPrototype(html: string): XDPrototype | null {
  function find(value: unknown, depth = 0): XDPrototype | null {
    if (depth > 10) return null;
    if (isRecord(value) && 'manifest' in value && 'linkTemplate' in value) {
      const prototype = remotePrototypeSchema.safeParse(value);
      if (prototype.success) return prototype.data;
    }
    const values: readonly unknown[] = Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : [];
    for (const child of values) {
      const found = find(child, depth + 1);
      if (found) return found;
    }
    return null;
  }
  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    const script = match[1].trim();
    try { const found = find(json(script)); if (found) return found; } catch {}
    // JSON object assignments used by the public sharing bootstrap.
    for (const start of script.matchAll(/(?:=|\()\s*(\{)/g)) {
      const offset = start.index + start[0].lastIndexOf('{');
      let depth = 0, quoted = false, escaped = false;
      for (let i = offset; i < script.length; i++) {
        const c = script[i];
        if (quoted) { if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') quoted = false; }
        else if (c === '"') quoted = true;
        else if (c === '{') depth++;
        else if (c === '}' && --depth === 0) {
          try { const found = find(json(script.slice(offset, i + 1))); if (found) return found; } catch {}
          break;
        }
      }
    }
  }
  return null;
}

export async function loadDesign(source: string, { fetcher = fetch }: { fetcher?: typeof fetch } = {}): Promise<LoadedDesign> {
  let directory: string | null = null;
  let prototype: XDPrototype;
  let share: ShareUrl | undefined;
  if (isAbsolute(source)) {
    directory = source;
    const snapshot = snapshotPrototypeSchema.safeParse(json(await readFile(join(directory, 'prototype.json'), 'utf8')));
    if (!snapshot.success) throw Error('Snapshot prototype.json has invalid artboard metadata.');
    prototype = snapshot.data;
  } else {
    share = parseShareUrl(source);
    const url = share ? adobeShareUrl(share) : source;
    const bytes = await download(url, fetcher), text = bytes.toString('utf8');
    try { prototype = validatePrototype(json(text), source); }
    catch {
      const embedded = embeddedPrototype(text);
      if (!embedded) throw Error('This sharing page does not expose an embedded XD manifest. Use its prototype/manifest JSON URL or a downloaded snapshot directory.');
      prototype = embedded;
    }
  }
  const boards = prototype.manifest.artboards;
  const screen = share?.screenId ? boards.find(board => board.id.toLowerCase() === share.screenId) : undefined;
  if (share?.screenId && !screen) {
    const available = boards.map(board => `${board.name} (${board.id})`).join(', ');
    throw Error(`Screen ${share.screenId} was not found. Available screens: ${available || 'none'}.`);
  }
  const read = async (name: string, component?: XDComponent): Promise<unknown> => {
    if (directory) return json(await readFile(join(directory, name), 'utf8'));
    if (!component) return {};
    return json((await download(componentUrl(prototype, component), fetcher)).toString('utf8'));
  };
  let globals: Promise<Record<string, unknown>> | undefined;
  let interactions: Promise<Record<string, unknown>> | undefined;
  const globalResources = () => globals ??= read('globalResources.json', prototype.manifest.globalResources).then(componentRecord);
  async function readArtboard(board: XDArtboard): Promise<ArtboardPayload> {
    const parsed = agcSchema.safeParse(await read('artboard.json', board.components?.find(c => c.rel === 'primary')));
    if (!parsed.success) throw Error('Artboard geometry is missing, invalid, or unavailable in this snapshot.');
    const agc = parsed.data;
    const node = agc.children.find(n => n.id === board.id);
    const bounds = agc.artboards[board.id];
    if (!node || !bounds || bounds.width <= 0 || bounds.height <= 0)
      throw Error('Artboard geometry is missing, invalid, or unavailable in this snapshot.');
    if (bounds.width > 16384 || bounds.height > 16384 || bounds.width * bounds.height > MAX_ARTBOARD_PIXELS)
      throw Error('Artboard exceeds the 16384-pixel edge or 20 Mi-pixel area limit.');
    const [events, resources] = await Promise.all([
      interactions ??= read('interactions.json', prototype.manifest.interactions).then(componentRecord),
      globalResources(),
    ]);
    return { board, agc: { ...agc, children: [node] }, node, bounds, interactions: events, globals: resources };
  }
  return { directory, prototype, share, globalResources, readArtboard,
    async artboard(selector) {
      if (screen && selector && selector.toLowerCase() !== screen.id.toLowerCase() && selector !== screen.name)
        throw Error(`The artboard argument does not match the screen URL (${screen.name}, ${screen.id}).`);
      const matches = screen ? [screen] : selector ? boards.filter(a => a.id === selector || a.name === selector) : boards.length === 1 ? boards : [];
      if (matches.length !== 1) throw Error('Choose one artboard ID returned by inspect_xd.');
      return readArtboard(matches[0]);
    },
    async image(component: XDComponent | undefined, key: string): Promise<Buffer> {
      if (directory) return readFile(join(directory, `${key}.png`));
      return download(componentUrl(prototype, component), fetcher);
    } };
}

