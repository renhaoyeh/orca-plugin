import { lstat, lutimes, mkdir, mkdtemp, open, readFile, readdir, writeFile, realpath, rm } from 'node:fs/promises';
import { join, relative, isAbsolute, parse, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { adobeShareUrl, limitations, loadDesign, parseShareUrl, type ArtboardPayload, type LoadedDesign } from './source.ts';
import { inspectBoard } from './scene.ts';
import { boundsSchema, type XDComponent } from './model.ts';
import { collectFontUsages, cssString, type FontUsage } from './font-model.ts';
import { localFontCss } from './fonts.ts';
import { galleryStyles, viewerStyles } from './preview-ui.ts';
import { withEmbeddedStates } from './embedded-states.ts';
import { previewSpecs } from './design-specs.ts';
import { designVariables } from './design-variables.ts';
import { screenPalette } from './screen-palette.ts';
import { exportFontWarnings, exportWarningSchema, fontWarningsForScreen, type FontAvailability } from './export-fonts.ts';
import { outgoingLinks, outgoingSchema, screenPage, type Outgoing } from './navigation.ts';

export function requireAbsoluteHome(home: string): string {
  if (!isAbsolute(home) || (sep === '\\' && parse(home).root.length === 1)) {
    throw Error('Adobe XD MCP home must be an absolute path.');
  }
  return home;
}

export const exportRoot = (home: string): string => join(requireAbsoluteHome(home), 'exports');
export const lastReuseMarker = '.last-reused';
const warningSchema = exportWarningSchema;
const screenSchema = z.object({
  id: z.string(), name: z.string(), size: z.object({ width: z.number().positive(), height: z.number().positive() }),
  page: z.string().regex(/^screen-[A-Za-z0-9_-]+\.html$/),
  thumbnail: z.string().regex(/^assets\/[a-f0-9]{64}\.(?:png|jpg|gif|webp)$/).nullable(),
  outgoing: z.array(outgoingSchema), warnings: z.array(warningSchema),
  adobeUrl: z.string().regex(/^https:\/\/xd\.adobe\.com\/view\//).nullable(),
});
const exportManifestSchema = z.discriminatedUnion('version', [
  z.object({
    version: z.literal(1), kind: z.literal('orca-adobe-xd-export'),
    artboard: z.object({ name: z.string().optional(), bounds: boundsSchema }),
    screens: z.tuple([screenSchema.extend({ page: z.literal('index.html'), thumbnail: z.null() })]).optional(),
    warnings: z.array(warningSchema), limitations: z.array(z.string()),
  }),
  z.object({
    version: z.literal(2), kind: z.literal('orca-adobe-xd-export'), index: z.literal('index.html'),
    name: z.string().optional(),
    screens: z.array(screenSchema).min(1), warnings: z.array(warningSchema), limitations: z.array(z.string()),
  }),
]);
type Screen = z.infer<typeof screenSchema>;
type Warning = z.infer<typeof warningSchema>;

export async function checkedExportFile(directory: string, path: string): Promise<string> {
  if (isAbsolute(path)) throw Error('The preview file is outside its export directory.');
  const target = await realpath(join(directory, path));
  const rel = relative(directory, target);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
    throw Error('The preview file is outside its export directory.');
  return target;
}

export async function checkedExportRoot(home: string): Promise<string> {
  const root = exportRoot(await realpath(home));
  if (!(await lstat(root)).isDirectory() || await realpath(root) !== root) {
    throw Error('The XD exports folder must be inside the Orca Adobe XD data folder.');
  }
  return root;
}

export async function checkedExport(home: string, directory: string) {
  const root = await checkedExportRoot(home);
  let target: string;
  try {
    if (!isAbsolute(directory)) throw Error('Expected an absolute export directory.');
    // Accept an older export path spelled beneath the configured home alias.
    const fromAlias = relative(exportRoot(home), directory);
    const candidate = !isAbsolute(fromAlias) && fromAlias !== '..' && !fromAlias.startsWith('..' + sep)
      ? fromAlias : relative(root, directory);
    target = await checkedExportFile(root, candidate);
  } catch { throw Error('Use a directory returned by export_xd in the local Orca app data directory.'); }
  const marker = exportManifestSchema.safeParse(JSON.parse(await readFile(await checkedExportFile(target, 'export.json'), 'utf8')));
  if (!marker.success) throw Error('This is not an XD export or its manifest is invalid.');
  return { directory: target, manifest: marker.data };
}

function imageType(bytes: Buffer): string {
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216) return 'image/jpeg';
  if (bytes.subarray(0, 3).toString() === 'GIF') return 'image/gif';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  throw Error('Unsupported image encoding.');
}

type ImageWriter = (component: XDComponent | undefined, key: string) => Promise<string>;
async function screenImages(design: LoadedDesign, data: ArtboardPayload, writeImage: ImageWriter, includeReference = true) {
  const images: Record<string, string> = Object.create(null);
  const warnings: Warning[] = [];
  const thumbnail = data.board.components?.find(c => c.rel === 'thumbnail');
  const resources = (data.board.resources ?? []).map(key => ({ key, component: design.prototype.manifest.resources?.[key] }));
  if (includeReference && (thumbnail || design.directory)) resources.push({ key: 'reference', component: thumbnail });
  for (const { key, component } of resources) {
    if (!/^[a-zA-Z0-9_-]+$/.test(key)) throw Error('Invalid XD image resource ID.');
    try { images[key] = await writeImage(component, key); }
    catch (error) {
      warnings.push({ resource: key, error: error instanceof Error ? error.message.replace(/https?:\/\/\S+/g, '[Adobe URL]') : 'Image could not be loaded.' });
    }
  }
  return { images, warnings };
}

function linkWarnings(outgoing: Outgoing[]): Warning[] {
  return outgoing.filter(link => !link.page).map(link => ({ resource: 'navigation: ' + link.target,
    error: ['tap', 'hover'].includes(link.trigger) ? 'The destination screen is outside this export.' : 'This navigation trigger is not supported.' }));
}

/** Position of a page in a share export. Pages sit beside index.html and assets/ so no link climbs to a parent folder. */
type ScreenSwitcher = { share: string; current: number; screens: { name: string; page: string }[] };

const icon = (path: string) => `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="${path}"/></svg>`;
const gridIcon = icon('M1 1h6v6H1zm8 0h6v6H9zM1 9h6v6H1zm8 0h6v6H9z');
const homeIcon = icon('M8 1.5 1 7.5h2V14h4v-4h2v4h4V7.5h2z');

/** Like Adobe's share viewer: the share name links to the grid, and the bottom bar steps through screens. */
function breadcrumbHtml({ share }: ScreenSwitcher) {
  return `<a class="breadcrumb" href="index.html" title="All screens">${gridIcon}<span>${escapeHtml(share)}</span></a><span class="breadcrumb-sep" aria-hidden="true">›</span>`;
}

function switcherHtml({ current, screens }: ScreenSwitcher) {
  const step = (offset: number, rel: string, label: string, symbol: string) => {
    const target = screens[current + offset];
    return target ? `<a href="${target.page}" rel="${rel}" aria-label="${label}: ${escapeHtml(target.name)}" title="${escapeHtml(target.name)}">${symbol}</a>`
      : `<span class="switch-end" aria-hidden="true">${symbol}</span>`;
  };
  const items = screens.map((screen, index) => `<li><a href="${screen.page}"${index === current ? ' aria-current="page"' : ''}>`
    + `<span>${index + 1}</span>${escapeHtml(screen.name)}</a></li>`).join('');
  return `<footer class="screen-switch"><nav aria-label="Screens">`
    + `<a href="${screens[0].page}" aria-label="First screen: ${escapeHtml(screens[0].name)}" title="${escapeHtml(screens[0].name)}">${homeIcon}</a>`
    + `${step(-1, 'prev', 'Previous screen', '‹')}<details><summary>${current + 1} of ${screens.length}</summary><ol>${items}</ol></details>`
    + `${step(1, 'next', 'Next screen', '›')}</nav></footer>`
    + `<script>addEventListener('keydown',e=>{if(e.altKey||e.ctrlKey||e.metaKey||e.shiftKey||e.target.closest?.('input,textarea,select,[contenteditable]'))return;`
    + `const rel={ArrowLeft:'prev',ArrowRight:'next'}[e.key],link=rel&&document.querySelector('.screen-switch a[rel='+rel+']');if(link){e.preventDefault();link.click()}})</script>`;
}

function previewHtml(data: ArtboardPayload, script: string, images: Record<string, string>, navigation: Outgoing[],
  fonts: FontUsage[], { switcher, adobeUrl }: { switcher?: ScreenSwitcher; adobeUrl: string | null }) {
  const shared = Boolean(switcher);
  const fontCss = localFontCss(fonts);
  const variables = designVariables(data.globals);
  const input = JSON.stringify({ images, agc: data.agc, interactions: data.interactions, globals: shared ? {} : data.globals,
    navigation, specs: previewSpecs(data, variables) }).replace(/</g, '\\u003c');
  const local = shared ? " 'self' file:" : '';
  const colors = shared ? '<link rel="stylesheet" href="assets/colors.css">' : '';
  const swatches = screenPalette(data.node, variables.colors).map(({ value, name, hex }) => {
    const description = name ? `${name} · ${hex}` : hex;
    return `<li><button type="button" class="palette-swatch" style="--swatch:${escapeHtml(value)}" data-color="${escapeHtml(hex)}"
title="${escapeHtml(description)}" aria-label="Copy ${escapeHtml(description)}"></button></li>`;
  }).join('');
  const boardTitle = escapeHtml(data.board.name);
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' https://fonts.googleapis.com${local}; img-src data:${local}; font-src https://fonts.gstatic.com">${colors}
<title>${boardTitle} · XD Preview</title><style>${fontCss}${viewerStyles}</style>
<main class="viewer"><header class="toolbar">${switcher ? breadcrumbHtml(switcher) : ''}
<div class="toolbar-title"><h1>${boardTitle}</h1></div>
<div class="toolbar-actions">${adobeLink(adobeUrl)}
<div id="preview-mode" class="toolbar-group" role="group" aria-label="Compare with Adobe reference"${images.reference ? '' : ' hidden'}>
<button type="button" data-mode="preview" aria-pressed="true">Preview</button>
<button type="button" data-mode="reference" aria-pressed="false">Adobe</button>
<button type="button" data-mode="split" aria-pressed="false">Side by side</button>
</div>
<label id="overlay-control" class="toolbar-check" title="Show the Adobe reference at 50% opacity over the preview"${images.reference ? '' : ' hidden'}><input type="checkbox" id="overlay-toggle">Overlay</label>
<div class="toolbar-group" role="group" aria-label="Zoom">
<button type="button" id="zoom-out" aria-label="Zoom out">−</button>
<button type="button" id="zoom-fit" title="Fit to window" aria-label="Fit to window" aria-pressed="true">Fit</button>
<button type="button" id="zoom-in" aria-label="Zoom in">+</button>
</div>
</div></header>
<div class="workspace"><div id="stage" tabindex="-1"><div id="canvas" data-view="preview">
<section class="pane"><p class="pane-label">Preview</p><div class="board-viewport" tabindex="0" aria-label="Preview canvas"><div id="artboard"><img id="original" alt="Adobe reference" draggable="false"></div></div></section>
<section id="reference-pane" class="pane" hidden><p class="pane-label">Adobe reference</p><div class="board-viewport" tabindex="0" aria-label="Adobe reference canvas"><div class="reference-artboard"></div></div></section>
</div></div>
<aside id="specs-panel" aria-labelledby="specs-heading" hidden>
<header class="specs-header"><h2 id="specs-heading">Inspect</h2><button type="button" id="specs-close" aria-label="Close side panel">×</button></header>
<section id="specs-empty" class="specs-section">
<h3>Screen details</h3>
<dl class="specs-values"><div><dt>Design size</dt><dd>${data.bounds.width} × ${data.bounds.height}</dd></div></dl>
<p class="inspect-hint">Click to inspect. Hold Alt to select an image inside a component.</p>
</section>
<section id="specs-palette" class="specs-section">
<div class="specs-code-header"><h3>Colors</h3><span class="palette-format">Hex</span></div>
${swatches ? `<ul id="specs-swatches">${swatches}</ul><p id="palette-status" role="status">Click a swatch to copy its value.</p>` : '<p class="inspect-hint">No colors published for this screen.</p>'}
</section>
<section id="specs-selection" hidden>
<section class="specs-section" id="specs-component" hidden><h3>Component</h3><button type="button" id="specs-component-name" title="Select the whole component"></button><ul id="specs-states"></ul></section>
<section class="specs-section">
<p id="specs-kind"></p><h3 id="specs-name"></h3><div id="specs-ancestors" aria-label="Parent layers"></div><dl id="specs-geometry" class="specs-values"></dl>
</section>
<section class="specs-section" id="specs-typography" hidden><h3>Typography</h3><p id="specs-font"></p><dl id="specs-font-values" class="specs-values"></dl></section>
<section class="specs-section"><h3>Appearance</h3><dl id="specs-appearance" class="specs-values"></dl></section>
<section class="specs-section" id="specs-content" hidden><h3>Content</h3><p id="specs-text"></p></section>
<section class="specs-section">
<div class="specs-code-header"><h3>CSS</h3><button type="button" id="specs-copy">Copy CSS</button></div>
<label id="specs-variable-label"><input type="checkbox" id="specs-variables"> Use variables</label>
<pre id="specs-code" tabindex="0"></pre><p id="specs-copy-status" role="status"></p>
</section>
</section>
<details class="specs-details"><summary>Preview details</summary><div><p class="pan-help">Hold <kbd>Space</kbd> and drag to pan. Use <kbd>Ctrl</kbd> + scroll to zoom.</p><div id="status"></div><p id="reference-size" hidden></p><ul id="font-warnings" hidden></ul></div></details>
</aside>
<nav class="viewer-rail" aria-label="Canvas tools">
<button type="button" id="preview-tool" aria-pressed="true" title="Interact with the prototype"><span aria-hidden="true" class="rail-play"></span>Preview</button>
<button type="button" id="specs-toggle" aria-controls="specs-panel" aria-pressed="false" title="Click layers to see measurements and CSS"><span aria-hidden="true" class="rail-code">&lt;/&gt;</span>Inspect</button>
<button type="button" id="palette-toggle" aria-controls="specs-panel" aria-pressed="false" title="Browse and copy colors on this screen"><span aria-hidden="true" class="rail-palette"></span>Colors</button>
</nav></div>${switcher ? switcherHtml(switcher) : ''}</main>
<script>window.xdInput=${input};</script><script>${script.replace(/<\/script/gi, '<\\/script')}</script></html>`;
}

async function newExport(home: string) {
  await mkdir(exportRoot(home), { recursive: true });
  return mkdtemp(join(await checkedExportRoot(home), 'xd-'));
}

function exportResult(directory: string, screens: Screen[], warnings: Warning[], reused = false) {
  const manifest = join(directory, 'export.json');
  return {
    directory, html: join(directory, 'index.html'), manifest, report: manifest,
    screens: screens.map(({ id, name, page, thumbnail }) => ({
      id, name, html: join(directory, page), thumbnail: thumbnail ? join(directory, thumbnail) : null,
    })),
    warnings, limitations, reused,
  };
}

const savedGalleryInput = z.object({ images: z.record(z.string(), z.string().regex(/^assets\/[a-f0-9]{64}\.(?:png|jpg|gif|webp)$/)) });

async function hasCompleteHtml(path: string) {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const tail = Buffer.alloc(Math.min(size, 64));
    const { bytesRead } = await file.read(tail, 0, tail.length, size - tail.length);
    return tail.toString('utf8', 0, bytesRead).trimEnd().endsWith('</html>');
  } finally {
    await file.close();
  }
}

async function findSavedExport(home: string, share: NonNullable<ReturnType<typeof parseShareUrl>>, artboard?: string) {
  const root = await checkedExportRoot(home).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  });
  if (!root) return;
  const folders = await readdir(root, { withFileTypes: true });
  const candidates = await Promise.all(folders.filter(folder => folder.isDirectory() && /^xd-[a-zA-Z0-9]{6}$/.test(folder.name))
    .map(async folder => {
      const path = join(root, folder.name);
      try {
        const { directory, manifest } = await checkedExport(home, path);
        if (directory !== path || !manifest.screens) return;
        const [first] = manifest.screens;
        if (!first.adobeUrl) return;
        const savedShare = parseShareUrl(first.adobeUrl);
        if (savedShare?.id !== share.id) return;
        if (share.screenId) {
          if (manifest.version !== 1 || savedShare.screenId !== share.screenId) return;
          if (artboard && artboard.toLowerCase() !== first.id.toLowerCase() && artboard !== first.name) return;
        } else if (manifest.version !== 2 || artboard) return;

        const files = new Set<string>();
        const index = await checkedExportFile(directory, 'index.html');
        if (index !== join(directory, 'index.html') || !(await lstat(index)).isFile() || !(await hasCompleteHtml(index))) return;
        if (manifest.version === 2) {
          files.add('assets/colors.css');
          for (const { page, thumbnail } of manifest.screens) {
            const htmlPath = await checkedExportFile(directory, page);
            if (htmlPath !== join(directory, page) || !(await lstat(htmlPath)).isFile()) return;
            const html = await readFile(htmlPath, 'utf8');
            // Older galleries store the screen's image paths only in the renderer input.
            const input = /<script>window\.xdInput=([^]*?);<\/script>/.exec(html)?.[1];
            if (input === undefined || !html.trimEnd().endsWith('</html>')) return;
            const { images } = savedGalleryInput.parse(JSON.parse(input));
            for (const asset of Object.values(images)) files.add(asset);
            if (thumbnail) files.add(thumbnail);
          }
        }
        for (const file of files) {
          const filePath = await checkedExportFile(directory, file);
          if (filePath !== join(directory, file) || !(await lstat(filePath)).isFile()) return;
        }
        return { directory, manifest, screens: manifest.screens, savedAt: (await lstat(path)).birthtimeMs };
      } catch {
        // A deleted, incomplete, or invalid export cannot be reopened.
      }
    }));
  const newest = candidates.filter(candidate => candidate !== undefined)
    .sort((a, b) => b.savedAt - a.savedAt || a.directory.localeCompare(b.directory))[0];
  if (newest) return { ...exportResult(newest.directory, newest.screens, newest.manifest.warnings, true),
    limitations: newest.manifest.limitations };
}

export async function exportFromSource(home: string, { source, artboard, refresh }: { source: string; artboard?: string; refresh?: boolean }) {
  const share = isAbsolute(source) ? undefined : parseShareUrl(source);
  if (share && !refresh) {
    const saved = await findSavedExport(home, share, artboard);
    if (saved) {
      const marker = join(saved.directory, lastReuseMarker);
      try {
        await writeFile(marker, '', { flag: 'wx' });
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
          const file = await lstat(marker).catch(() => undefined);
          if (file?.isFile()) {
            const now = new Date();
            await lutimes(marker, now, now).catch(() => {});
          }
        }
        // A readable preview can still be reused when its folder is read-only.
      }
      return saved;
    }
  }
  return exportSource(home, await loadDesign(source), artboard);
}

export async function exportSource(home: string, design: LoadedDesign, artboard?: string) {
  if (design.share && !design.share.screenId && !artboard) return exportShare(home, design);
  return exportDesign(home, design, await design.artboard(artboard));
}

export async function exportDesign(home: string, design: LoadedDesign, source: ArtboardPayload, fontAvailability?: FontAvailability) {
  const data = withEmbeddedStates(source);
  const { images, warnings: imageWarnings } = await screenImages(design, data, async (component, key) => {
    const bytes = await design.image(component, key);
    return 'data:' + imageType(bytes) + ';base64,' + bytes.toString('base64');
  });
  const outgoing = outgoingLinks(data, new Map([[data.board.id, 'index.html']]));
  const fonts = collectFontUsages(data.agc.children);
  const fontWarnings = await exportFontWarnings([{ screen: data.board, fonts }], fontAvailability);
  const warnings = [...imageWarnings, ...linkWarnings(outgoing), ...fontWarnings];
  const script = await readFile(join(import.meta.dirname, 'render.js'), 'utf8');
  const adobeUrl = design.share ? adobeShareUrl(design.share, data.board.id) : null;
  const html = previewHtml(data, script, images, outgoing, fonts, { adobeUrl });
  const directory = await newExport(home);
  const screens = [{ id: data.board.id, name: data.board.name, size: { width: data.bounds.width, height: data.bounds.height },
    page: 'index.html', thumbnail: null, outgoing, warnings, adobeUrl }];
  const report = { version: 1, kind: 'orca-adobe-xd-export', artboard: { id: data.board.id, name: data.board.name, bounds: data.bounds },
    ...inspectBoard(data), screens, warnings, limitations };
  const result = exportResult(directory, screens, warnings);
  await writeFile(result.html, html);
  await writeFile(result.manifest, JSON.stringify(report, null, 2));
  return result;
}

function adobeLink(url: string | null) {
  return url ? `<a class="adobe-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="Open the original Adobe XD share">Open in XD ↗</a>` : '';
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const sharedColorSchema = z.object({ name: z.string().optional(), color: z.object({
  value: z.object({ r: z.number(), g: z.number(), b: z.number() }), alpha: z.number().optional(),
}) });
function sharedColors(globals: Record<string, unknown>) {
  const colors = z.record(z.string(), z.unknown()).safeParse(globals.colors);
  const values = colors.success ? Object.values(colors.data).flatMap(value => {
    const parsed = sharedColorSchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  }) : [];
  const css = values.map(({ name, color }, index) => {
    const { r, g, b } = color.value;
    const value = `rgba(${r},${g},${b},${color.alpha ?? 1})`;
    return `.xd-color-${index}{border-left:16px solid ${value}}.xd-color-${index}::after{content:${cssString(name || value)}}`;
  }).join('\n');
  return css;
}

function indexHtml(name: string, screens: Screen[], adobeUrl: string | null): string {
  const cards = screens.map(screen => `<li><a href="${screen.page}" data-screen="${escapeHtml(screen.id)}"><div class="thumbnail">${screen.thumbnail
    ? `<img src="${screen.thumbnail}" alt="">` : 'Preview unavailable'}</div>
<div class="card-label"><strong>${escapeHtml(screen.name)}</strong><small>${screen.size.width} × ${screen.size.height}</small></div></a></li>`).join('\n');
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' file:">
<title>${escapeHtml(name)} · XD Preview</title><style>${galleryStyles}</style>
<main><header class="gallery-heading"><h1>${escapeHtml(name)}</h1><span class="count">${screens.length} ${screens.length === 1 ? 'screen' : 'screens'}</span>${adobeLink(adobeUrl)}</header><ul>${cards}</ul></main></html>`;
}

export async function exportShare(home: string, design: LoadedDesign, { requireThumbnails = true, fontAvailability }: {
  requireThumbnails?: boolean; fontAvailability?: FontAvailability;
} = {}) {
  const boards = design.prototype.manifest.artboards;
  const pages = new Map(boards.map(board => [board.id, screenPage(board.id)]));
  const siblings = boards.map(board => ({ name: board.name, page: screenPage(board.id) }));
  if (pages.size !== boards.length || !pages.size) throw Error('The XD share has no screens or contains duplicate screen IDs.');
  const directory = await newExport(home);
  try {
    await mkdir(join(directory, 'assets'));
    const script = await readFile(join(import.meta.dirname, 'render.js'), 'utf8');
    const loaded = new Map<string, string>();
    const written = new Set<string>();
    const writeImage: ImageWriter = async (component, key) => {
      const identity = JSON.stringify([component?.id, component?.revision, component ? undefined : key]);
      const cached = loaded.get(identity);
      if (cached) return cached;
      const bytes = await design.image(component, key);
      const extension = imageType(bytes).split('/')[1].replace('jpeg', 'jpg');
      const asset = 'assets/' + createHash('sha256').update(bytes).digest('hex') + '.' + extension;
      if (!written.has(asset)) {
        await writeFile(join(directory, asset), bytes);
        written.add(asset);
      }
      loaded.set(identity, asset);
      return asset;
    };
    const screens: Screen[] = [];
    const usages: Parameters<typeof exportFontWarnings>[0] = [];
    let wroteColors = false;
    for (const [current, board] of boards.entries()) {
      const data = withEmbeddedStates(await design.artboard(board.id));
      if (!wroteColors) {
        await writeFile(join(directory, 'assets', 'colors.css'), sharedColors(data.globals));
        wroteColors = true;
      }
      const { images, warnings: imageWarnings } = await screenImages(design, data, writeImage, requireThumbnails);
      const page = screenPage(board.id);
      const adobeUrl = design.share ? adobeShareUrl(design.share, board.id) : null;
      const outgoing = outgoingLinks(data, pages);
      const warnings = [...imageWarnings, ...linkWarnings(outgoing)];
      if (requireThumbnails && !images.reference && !imageWarnings.some(warning => warning.resource === 'reference'))
        warnings.push({ resource: 'reference', error: 'Adobe did not provide a thumbnail for this screen.' });
      const fonts = collectFontUsages(data.agc.children);
      await writeFile(join(directory, page), previewHtml(data, script, images, outgoing, fonts,
        { switcher: { share: design.prototype.manifest.name, current, screens: siblings }, adobeUrl }));
      const screen = { id: board.id, name: board.name };
      usages.push({ screen, fonts });
      screens.push({ ...screen, size: { width: data.bounds.width, height: data.bounds.height },
        page, thumbnail: images.reference ?? null, outgoing, warnings, adobeUrl });
    }
    const fontWarnings = await exportFontWarnings(usages, fontAvailability);
    const warnings = [...screens.flatMap(screen => screen.warnings.map(warning => ({ ...warning, screenId: screen.id }))), ...fontWarnings];
    for (const screen of screens) screen.warnings.push(...fontWarningsForScreen(fontWarnings, screen.id));
    const result = exportResult(directory, screens, warnings);
    await writeFile(result.html, indexHtml(design.prototype.manifest.name, screens, design.share ? adobeShareUrl(design.share) : null));
    await writeFile(result.manifest, JSON.stringify({ version: 2, kind: 'orca-adobe-xd-export', index: 'index.html',
      name: design.prototype.manifest.name,
      assets: { colors: 'assets/colors.css' }, screens, warnings, limitations }, null, 2));
    return result;
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

