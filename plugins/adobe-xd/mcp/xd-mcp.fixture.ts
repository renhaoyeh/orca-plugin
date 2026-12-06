import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, cp, mkdtemp, mkdir, readFile, writeFile, rm, readdir, realpath, symlink, utimes } from 'node:fs/promises';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { xdTools } from './api.ts';
import { startMcpBridge } from './bridge.ts';
import { checkedExport, exportDesign, exportShare } from './export.ts';
import { listSavedPreviews, removeSavedPreview, savedPreview, savedThumbnail } from './saved-previews.ts';
import { loadDesign, download, embeddedPrototype, parseShareUrl, validatePrototype } from './source.ts';
import type { XDNode, XDRangeStyle, XDTextRun } from './model.ts';
import { collectFontUsages, resolveFont } from './font-model.ts';
import { googleFontUrl, localFontCss } from './fonts.ts';
import { createFontAvailability } from './export-fonts.ts';
import { scanInstalledFonts } from './installed-fonts.ts';
import { centeredRotation } from './auto-animate.ts';

const shareId = '00000000-1111-4222-8333-444444444444-abcd';
const shareUrl = `https://xd.adobe.com/view/${shareId}`;
const screenOne = '11111111-2222-4333-8444-555555555555';
const screenTwo = '22222222-3333-4444-8555-666666666666';
const toolNames = ['inspect_xd', 'get_node', 'get_layout', 'export_xd', 'verify_xd', 'list_components', 'get_component',
  'get_variables', 'get_specs', 'export_component_states'];

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'orca-adobe-xd-test-')), source = join(home, 'snapshot');
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }));
  await mkdir(source);
  const board = { id: 'board', name: 'Panel', bounds: { x: 0, y: 0, width: 100, height: 100 }, resources: [], components: [{ id: 'agc', rel: 'primary' }] };
  const prototype = { manifest: { name: 'Fixture', artboards: [board] }, linkTemplate: { href: 'https://cdn-sharing.adobecc.com/content/test', data: { access_token: 'not-exported' } } };
  const nodes: XDNode[] = [{ id: 'text', type: 'text', name: 'Caption', text: { rawText: '</script><script>throw Error("injection")</script>' }, style: { font: { size: 12 } }, transform: { tx: 5, ty: 20 } }];
  const agc = { children: [{ id: 'board', type: 'artboard', artboard: { children: nodes } }],
    artboards: { href: 'https://example.test/schema?access_token=not-exported', board: board.bounds } };
  for (const [name, value] of Object.entries({ 'prototype.json': prototype, 'artboard.json': agc, 'interactions.json': {}, 'globalResources.json': {} })) await writeFile(join(source, name), JSON.stringify(value));
  return { home, source, prototype, agc, nodes };
}

async function componentFixture(t: TestContext) {
  const { home, source, agc, nodes } = await fixture(t);
  const grey = { value: { r: 200, g: 200, b: 200 } };
  const shape = (id: string, color = grey): XDNode => ({
    id, type: 'shape', name: 'Chip', shape: { type: 'rect', width: 55, height: 23 },
    style: { fill: { type: 'solid', color } },
  });
  const label = (id: string, rawText: string): XDNode => ({
    id, name: rawText, type: 'text', text: { rawText }, transform: { tx: 8, ty: 18 },
    style: { font: { family: 'Arial', size: 12 }, fill: { color: grey }, textAttributes: { lineHeight: 16 } },
    meta: { ux: { outlinesLayout: { static: { paragraphs: [{ lines: [{ position: 0, layoutBounds: { ascent: -12, descent: 4, right: 31 } }] }] } } } },
  });
  const hover: XDNode = { id: 'hover-node', type: 'group', children: [shape('hover-shape', { value: { r: 90, g: 90, b: 90 } }), label('hover-label', 'Label')],
    meta: { ux: { stateId: 'hover', syncMap: { 'master-shape': 'hover-shape', 'master-label': 'hover-label' } } } };
  nodes.push(
    { id: 'chip-master', name: 'Master chip', type: 'group', children: [shape('master-shape'), label('master-label', 'Label')],
      meta: { ux: { symbolId: 'chip', isMaster: true, states: [hover] } } },
    { id: 'chip-instance', name: 'Chip – 1', type: 'group', transform: { tx: 14, ty: 5 },
      children: [shape('instance-shape'), label('instance-label', 'Female')],
      meta: { ux: { symbolId: 'chip', syncMap: { 'master-shape': 'instance-shape', 'master-label': 'instance-label' },
        interactions: [{ guid: 'wire' }] } } },
  );
  for (const [index, caption] of ['Default', 'Default', 'Alternate'].entries()) {
    const id = 'badge-' + index, textId = id + '-text';
    nodes.push({ id, name: 'Badge – ' + index, type: 'group', children: [label(textId, caption)],
      meta: { ux: { symbolId: 'badge', syncMap: { 'badge-label': textId } } } });
  }
  const usage = { usedIn: ['board'] };
  const globals = {
    symbols: { chip: { ...usage, states: [
      { stateId: 'chip', stateName: 'Default State', default: true }, { stateId: 'hover', stateName: 'Hover State' },
      { stateId: 'unobserved', stateName: 'Unobserved State' },
    ] }, badge: { ...usage, states: [{ stateId: 'badge', stateName: 'Default State', default: true }] } },
    colors: {
      '70,70,70,1.00': { ...usage, color: { value: { r: 70, g: 70, b: 70 } }, isFromAsset: true, name: '#464646 (text disable)' },
      '200,200,200,1.00': { ...usage, color: grey },
    },
    characterStyles: { Arial: { Regular: { '12': { '200,200,200,1.00': { '0': { '16': { ...usage, isFromAsset: true } } } } } } },
    fonts: { Arial: { 'ArialMT,Regular': { '12': usage } } },
  };
  const interactions = { interactions: { board: [{ id: 'wire', triggerEvent: 'hover', action: 'state-transition',
    properties: { destination: 'hover', transition: 'auto-animate', easing: 'ease-out', duration: 0.3000000119 } }] } };
  await Promise.all([
    writeFile(join(source, 'artboard.json'), JSON.stringify(agc)),
    writeFile(join(source, 'globalResources.json'), JSON.stringify(globals)),
    writeFile(join(source, 'interactions.json'), JSON.stringify(interactions)),
  ]);
  return { home, source };
}

test('XD components recover master layers, state differences and syncMap overrides', async t => {
  const { home, source } = await componentFixture(t);
  const catalog = await xdTools.list_components.call(home, { source });
  assert.deepEqual(catalog.components.map(({ name, instanceCount, hasCanvasMaster }) => [name, instanceCount, hasCanvasMaster]),
    [['Master chip', 1, true], ['Badge', 3, false]]);
  const chip = await xdTools.get_component.call(home, { source, component: 'Master chip' });
  assert.equal(chip.structure?.origin, 'canvas-master');
  assert.equal(chip.structure?.tree.children[1].key, 'master:master-label');
  assert.deepEqual(chip.instances[0].overrides, [{ key: 'master:master-label', nodeId: 'instance-label',
    fields: [{ field: 'text', from: 'Label', to: 'Female' }] }]);
  assert.deepEqual(chip.states[1].differences?.changed, [
    { key: 'master:master-shape', fields: [{ field: 'color', from: '#C8C8C8', to: '#5A5A5A' }] },
  ]);
  assert.equal(chip.states[2].available, false);
  const badge = await xdTools.get_component.call(home, { source, component: 'badge' });
  assert.equal(badge.structure?.origin, 'instance-consensus');
  assert.equal(badge.structure?.tree.children[0].text, 'Default');
  assert.deepEqual(badge.instances.flatMap(instance => instance.overrides).map(layer => layer.nodeId), ['badge-2-text']);
  const node = await xdTools.get_node.call(home, { source, node: 'chip-instance', depth: 0 });
  assert.deepEqual(node.node.component, { id: 'chip', stateId: 'chip', master: undefined, stateName: 'Default State' });
  const { screen, layout } = await xdTools.get_layout.call(home, { source });
  assert.deepEqual(screen, { id: 'board', name: 'Panel', width: 100, height: 100 });
  const instance = layout.find(layer => layer.id === 'chip-instance');
  assert.equal(instance?.children, undefined);
  assert.deepEqual(instance?.bounds && [instance.bounds.x, instance.bounds.y, instance.bounds.width], [14, 5, 55]);
  assert.equal(layout.find(layer => layer.id === 'chip-master')?.component?.master, true);
  assert.deepEqual(instance?.component, { id: 'chip', stateId: 'chip', master: undefined, stateName: 'Default State',
    content: [{ nodeId: 'instance-label', masterLayer: 'master-label', text: 'Female', image: undefined, hidden: undefined }] });
  assert.deepEqual(layout.filter(layer => layer.component?.id === 'badge').map(layer => layer.component?.content[0].text),
    ['Default', 'Default', 'Alternate']);
  assert.equal(layout.find(layer => layer.id === 'text')?.text?.includes('</script>'), true);
});

test('XD variable names and layer specs follow the share CSS conventions', async t => {
  const { home, source } = await componentFixture(t);
  const variables = await xdTools.get_variables.call(home, { source });
  assert.match(variables.css, /---464646-text-disable-: #464646;/);
  assert.match(variables.css, /--unnamed-color-c8c8c8: #C8C8C8;/);
  assert.match(variables.css, /\.arial-—-12pt \{/u);
  assert.deepEqual(variables.fonts[0].usedIn, ['board']);
  const screen = await xdTools.get_specs.call(home, { source, screen: 'board' });
  assert.ok('colors' in screen);
  assert.equal(screen.colors?.length, 2);
  assert.equal(screen.characterStyles?.length, 1);
  const spec = await xdTools.get_specs.call(home, { source, node: 'Female' });
  assert.ok('layer' in spec);
  assert.deepEqual(spec.layer?.geometry, { x: 22, y: 11, width: 31, height: 16, rotation: 0 });
  assert.deepEqual(spec.interactions, [{ trigger: 'hover', action: 'state-transition',
    destination: { id: 'hover', kind: 'state', name: 'Hover State' }, animation: 'auto-animate', easing: 'ease-out', duration: 0.3 }]);
  assert.match(spec.css ?? '', /left: 22px;\ntop: 11px;/);
  assert.match(spec.cssWithVariables ?? '', /color: var\(--unnamed-color-c8c8c8\);/);
  assert.equal(spec.referencedVariables?.['--unnamed-line-spacing-16'], '16px');
  const design = await loadDesign(source);
  const exported = await exportDesign(home, design, await design.artboard(),
    createFontAvailability({ local: async () => new Set(['arial']), fetcher: async () => new Response(null, { status: 400 }) }));
  const html = await readFile(exported.html, 'utf8');
  const input = /window\.xdInput=(.*?);<\/script>/s.exec(html)?.[1];
  assert.ok(input);
  const payload = z.object({ specs: z.record(z.string(), z.object({ css: z.string(), cssWithVariables: z.string() })) }).parse(JSON.parse(input));
  assert.equal(payload.specs['instance-label'].css, spec.css);
  assert.equal(payload.specs['instance-label'].cssWithVariables, spec.cssWithVariables);
  assert.match(html, /class="viewer-rail" aria-label="Canvas tools"/);
  assert.deepEqual([...html.matchAll(/data-color="([^"]+)"/g)].map(([, color]) => color), ['#C8C8C8']);
});

test('XD component previews crop each observed state and report missing geometry', { skip: !process.env.XD_MCP_BROWSER_TEST }, async t => {
  const { home, source } = await componentFixture(t);
  const result = await xdTools.export_component_states.call(home, { source, component: 'chip' });
  assert.ok(isAbsolute(result.manifest));
  assert.equal(result.complete, false);
  assert.equal(result.states[2].image, null);
  assert.match(result.states[2].error ?? '', /geometry/);
  for (const state of result.states.slice(0, 2)) {
    assert.ok(state.image && state.html && isAbsolute(state.image) && isAbsolute(state.html));
    const png = await readFile(state.image);
    assert.equal(png.toString('ascii', 1, 4), 'PNG');
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [55, 23]);
    const html = await readFile(state.html, 'utf8');
    assert.doesNotMatch(html, /not-exported|chip-instance/);
    assert.equal(state.pass, true);
  }
});

test('XD inspect and node tools select exact boards, bound subtrees and reject invalid arguments', async t => {
  const { home, source, prototype } = await fixture(t);
  const overview = await xdTools.inspect_xd.call(home, { source });
  assert.equal(overview.artboards?.[0].id, 'board');
  const inspect = await xdTools.inspect_xd.call(home, { source, artboard: 'board' });
  assert.ok('counts' in inspect);
  assert.equal(inspect.counts.text, 1);
  const node = await xdTools.get_node.call(home, { source, artboard: 'board', node: 'text' });
  assert.deepEqual(node.node.transform, { tx: 5, ty: 20 });
  assert.ok(typeof node.node.text === 'string' && node.node.text.includes('</script>'));
  await assert.rejects(xdTools.get_node.call(home, { source, node: 'text', depth: 9 }), /depth/);
  await assert.rejects(xdTools.get_node.call(home, { source, node: 'missing' }), /not found/);
  await assert.rejects(xdTools.inspect_xd.call(home, { source, extra: true }), /arguments/);
  await assert.rejects(xdTools.inspect_xd.call(home, { source: 'x'.repeat(20001) }), /source must be at most 20,000 characters/);
  prototype.manifest.artboards.push({ ...prototype.manifest.artboards[0], id: 'other', name: 'Other' });
  await writeFile(join(source, 'prototype.json'), JSON.stringify(prototype));
  await assert.rejects(xdTools.export_xd.call(home, { source }), /Choose one/);
  await assert.rejects(xdTools.export_xd.call(home, { source, artboard: 'other' }), /unavailable/);
});

test('XD local snapshots work without a remote link template', async t => {
  const { home, source, prototype } = await fixture(t);
  await writeFile(join(source, 'prototype.json'), JSON.stringify({ manifest: prototype.manifest }));
  const result = await xdTools.inspect_xd.call(home, { source, artboard: 'board' });
  assert.ok('artboard' in result);
  assert.equal(result.artboard.id, 'board');
  const exported = await xdTools.export_xd.call(home, { source, artboard: 'board' });
  assert.ok((await readFile(exported.html, 'utf8')).includes('window.xdInput'));
});

test('XD exports are isolated and escape source text without exporting share tokens', async t => {
  const { home, source } = await fixture(t);
  await assert.rejects(xdTools.export_xd.call('.', { source }), /home must be an absolute path/);
  if (process.platform === 'win32')
    await assert.rejects(xdTools.export_xd.call('\\drive-rooted', { source }), /home must be an absolute path/);
  const a = await xdTools.export_xd.call(home, { source }), b = await xdTools.export_xd.call(home, { source });
  assert.notEqual(a.directory, b.directory);
  assert.equal((await checkedExport(home, a.directory)).directory, a.directory);
  assert.ok([a.directory, a.html, a.manifest].every(isAbsolute));
  assert.equal(a.report, a.manifest);
  assert.deepEqual(a.screens, [{ id: 'board', name: 'Panel', html: a.html, thumbnail: null }]);
  const html = await readFile(a.html, 'utf8');
  assert.ok(html.includes('Content-Security-Policy'));
  assert.ok(html.includes('<title>Panel · XD Preview</title>'));
  assert.match(html, /<div id="preview-mode"[^>]+ hidden>/);
  assert.ok(html.includes('\\xD7'), 'renderer keeps the multiplication glyph in browser code');
  assert.ok(html.includes('\\xB7'), 'renderer retains middle-dot separators');
  assert.ok(html.includes('\\u003c/script>'));
  assert.ok(!html.includes('not-exported'));
  assert.match(html, /style-src 'unsafe-inline' https:\/\/fonts.googleapis.com; img-src data:; font-src https:\/\/fonts.gstatic.com/);
  assert.doesNotMatch(html, /(?:data:font\/|font-licenses)/);
  assert.equal(a.warnings.length, 1, 'missing snapshot reference is explicit');
  await assert.rejects(xdTools.verify_xd.call(home, { directory: source }), /export_xd/);
});

test('XD CommonJS launcher preserves require exports and malformed tool input is rejected', async () => {
  const require = createRequire(join(import.meta.dirname, '..', 'package.json'));
  const compat: unknown = require('./server.cjs');
  assert.ok(compat && typeof compat === 'object' && 'start' in compat && 'tools' in compat);
  assert.equal(typeof compat.start, 'function');
  assert.deepEqual(z.array(z.object({ name: z.string() })).parse(compat.tools).map(tool => tool.name), toolNames);
  await assert.rejects(xdTools.inspect_xd.call(tmpdir(), []), /Invalid XD tool arguments/);
});

test('XD MCP reopens the latest saved screen without contacting Adobe', async t => {
  const { home, source } = await fixture(t);
  const screenUrl = `${shareUrl}/screen/${screenOne}`;
  const old = await xdTools.export_xd.call(home, { source });
  const markAsSavedScreen = async (manifest: string) => {
    const saved = JSON.parse(await readFile(manifest, 'utf8'));
    saved.screens[0].id = screenOne;
    saved.screens[0].adobeUrl = screenUrl + '/';
    await writeFile(manifest, JSON.stringify(saved));
  };
  await markAsSavedScreen(old.manifest);
  await new Promise(resolve => setTimeout(resolve, 20));
  const latest = await xdTools.export_xd.call(home, { source });
  await markAsSavedScreen(latest.manifest);
  await new Promise(resolve => setTimeout(resolve, 20));
  const unrelated = await xdTools.export_xd.call(home, { source });
  const future = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await utimes(unrelated.manifest, future, future);
  const before = await listSavedPreviews(home);
  assert.equal(before[0].id, basename(unrelated.directory));
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw Error('Adobe is offline'); });
  await chmod(latest.manifest, 0o444);
  const result = await xdTools.export_xd.call(home, { source: screenUrl + '/?tracking=1#comment' })
    .finally(() => chmod(latest.manifest, 0o644));
  assert.equal(result.directory, latest.directory);
  assert.equal(result.reused, true);
  assert.equal(result.screens[0].id, screenOne);
  assert.equal(fetch.mock.callCount(), 0);
  const latestBeforeReuse = before.find(entry => entry.id === basename(latest.directory));
  assert.deepEqual((await listSavedPreviews(home))[0], latestBeforeReuse);
  await rm(latest.html);
  assert.equal((await xdTools.export_xd.call(home, { source: screenUrl })).directory, old.directory);
  await assert.rejects(xdTools.export_xd.call(home, { source: screenUrl, refresh: true }), /Adobe request failed or timed out/);
  await assert.rejects(xdTools.export_xd.call(home, { source: `${shareUrl}/screen/${screenTwo}` }), /Adobe request failed or timed out/);
  assert.equal(fetch.mock.callCount(), 2);
});

test('XD history lists completed previews and removes only the selected export', async t => {
  const { home, source } = await fixture(t);
  assert.deepEqual(await listSavedPreviews(home), []);
  const first = await xdTools.export_xd.call(home, { source });
  const second = await xdTools.export_xd.call(home, { source });
  const incomplete = join(home, 'exports', 'xd-abc123');
  await mkdir(incomplete);
  await cp(first.manifest, join(incomplete, 'export.json'));
  await symlink(second.directory, join(home, 'exports', 'xd-linked'), 'junction');
  const id = basename(first.directory);
  const entries = await listSavedPreviews(home);
  assert.equal(entries.length, 2);
  assert.ok(entries[0].savedAt >= entries[1].savedAt);
  assert.equal(entries.find(entry => entry.id === id)?.name, 'Panel');
  assert.equal((await savedPreview(home, id)).html, first.html);
  assert.equal(await savedThumbnail(home, id), null);
  await writeFile(first.html, '"reference":"data:image/png;base64,YWJj"');
  assert.equal(await savedThumbnail(home, id), 'data:image/png;base64,YWJj');
  await assert.rejects(removeSavedPreview(home, '../snapshot'));
  await assert.rejects(removeSavedPreview(home, 'xd-abc123'));
  await assert.rejects(removeSavedPreview(home, 'xd-linked'));
  await removeSavedPreview(home, id);
  assert.deepEqual((await listSavedPreviews(home)).map(entry => entry.id), [basename(second.directory)]);
  await assert.rejects(access(first.directory));
  await access(source);
});

test('XD export and saved history agree when the configured home is an alias', async t => {
  const { home, source } = await fixture(t);
  const realHome = join(home, 'data');
  const alias = join(home, 'alias');
  await mkdir(realHome);
  await symlink(realHome, alias, 'junction');
  const exported = await xdTools.export_xd.call(alias, { source });
  const id = basename(exported.directory);
  assert.equal(exported.directory, join(await realpath(realHome), 'exports', id));
  assert.equal((await checkedExport(alias, join(alias, 'exports', id))).directory, exported.directory);
  assert.equal((await savedPreview(alias, id)).html, exported.html);
  assert.deepEqual((await listSavedPreviews(alias)).map(entry => entry.id), [id]);
});

test('XD history rejects an exports junction before looking up or removing a preview', async t => {
  const { home, source } = await fixture(t);
  const unrelatedHome = join(home, 'outside');
  const managedHome = join(home, 'managed');
  await mkdir(managedHome);
  const existing = await xdTools.export_xd.call(unrelatedHome, { source });
  await symlink(join(unrelatedHome, 'exports'), join(managedHome, 'exports'), 'junction');
  await assert.rejects(xdTools.export_xd.call(managedHome, { source }), /exports folder must be inside/);
  await assert.rejects(checkedExport(managedHome, existing.directory), /exports folder must be inside/);
  await assert.rejects(listSavedPreviews(managedHome), /exports folder must be inside/);
  await assert.rejects(removeSavedPreview(managedHome, basename(existing.directory)), /exports folder must be inside/);
  await access(existing.html);
});

test('XD history rejects a linked index even when it points within the preview directory', {
  skip: process.platform === 'win32',
}, async t => {
  const { home, source } = await fixture(t);
  const output = await xdTools.export_xd.call(home, { source });
  await rm(output.html);
  await writeFile(join(output.directory, 'other.html'), '<title>Other</title>');
  await symlink('other.html', output.html);
  await assert.rejects(savedPreview(home, basename(output.directory)), /preview page is invalid/);
});

test('XD deletion distinguishes a locked asset from a preview that stayed in the library', {
  skip: process.platform !== 'win32',
}, async t => {
  const { home, source } = await fixture(t);
  const output = await xdTools.export_xd.call(home, { source });
  const id = basename(output.directory);
  const asset = join(output.directory, 'locked.asset');
  await writeFile(asset, 'asset in use');
  const locker = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '$file = [IO.File]::Open($env:XD_LOCK_FIXTURE, "Open", "Read", "None"); try { [Console]::WriteLine("locked"); [void][Console]::ReadLine() } finally { $file.Dispose() }'],
  { env: { ...process.env, XD_LOCK_FIXTURE: asset }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const closed = once(locker, 'close');
  try {
    const result = await Promise.race([
      once(locker.stdout, 'data', { signal: AbortSignal.timeout(5000) }).then(([data]) => String(data).trim()),
      closed.then(() => 'exited'),
    ]);
    assert.equal(result, 'locked');
    const outcome = await removeSavedPreview(home, id).catch(() => null);
    if (outcome === null) {
      assert.deepEqual((await listSavedPreviews(home)).map(entry => entry.id), [id]);
      await access(output.html);
      await access(output.manifest);
    } else {
      assert.equal(outcome.filesRemaining, true);
      assert.deepEqual(await listSavedPreviews(home), []);
      const staged = (await readdir(join(home, 'exports'))).find(name => name.startsWith('.deleted-'));
      assert.ok(staged);
      await access(join(home, 'exports', staged, id, 'locked.asset'));
    }
  } finally {
    locker.stdin.end();
    await closed;
  }
});

test('XD remote loader treats embedded JSON as data and restricts redirect destinations', async () => {
  const prototype = { manifest: { name: 'Remote', artboards: [{ id: 'one', name: 'One', bounds: { x: 0, y: 0, width: 1, height: 1 } }] }, linkTemplate: { href: 'https://cdn-sharing.adobecc.com/content/test', data: {} } };
  const html = `<script>window.bootstrap=${JSON.stringify({ nested: { prototype } })};</script>`;
  assert.deepEqual(embeddedPrototype(html), prototype);
  const design = await loadDesign(shareUrl, { fetcher: async () => new Response(html) });
  assert.equal(design.prototype.manifest.name, 'Remote');
  await assert.rejects(download('https://other.example/design'), /Adobe/);
  await assert.rejects(download('https://xd.adobe.com/view/example/', async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } })), /Adobe/);
  await assert.rejects(download('https://xd.adobe.com/view/example/', async () => new Response('x', { headers: { 'content-length': String(40 * 1024 * 1024) } })), /32 MiB/);
});

test('XD CDN storage manifests normalize component revisions, board IDs and resource membership', () => {
  const raw = { 'manifest-format-version': 1, name: 'Storage', children: [
    { path: 'artwork', children: [{ path: 'artboard-board', name: 'Panel', 'uxdesign#bounds': { width: 100, height: 100 },
      components: [{ id: 'thumb', rel: 'thumbnail', version: '2' }], children: [{ components: [{ id: 'agc', rel: 'primary', version: '3' }] }] }] },
    { path: 'resources', components: [{ id: 'image', path: 'uid', version: '1', 'uxdesign#containingArtboards': ['board'] }] },
    { path: 'interactions', components: [{ id: 'events', version: '4' }] } ] };
  const p = validatePrototype(raw, 'https://cdn-sharing.adobecc.com/content/id?component_id=manifest&access_token=test');
  assert.equal(p.manifest.artboards[0].id, 'board');
  assert.equal(p.manifest.artboards[0].components?.[1].revision, '3');
  assert.deepEqual(p.manifest.artboards[0].resources, ['uid']);
  assert.equal(p.manifest.interactions?.revision, '4');
  assert.equal(p.linkTemplate?.data?.access_token, 'test');
  assert.equal(p.linkTemplate?.data?.component_id, undefined);
});

test('XD font resolution uses declared family, PostScript name, weight and style to build local and Google sources', () => {
  const text = (family: string, style: string, postscriptName?: string): XDNode => ({ id: family + style, type: 'text',
    text: { rawText: 'Test' }, style: { font: { fontFamily: family, fontStyle: style, postscriptName } } });
  const faces = collectFontUsages([text('Source Serif 4', 'SemiBold Italic', 'SourceSerif4-SemiboldIt'),
    text('Source Serif 4', 'Regular'), text('Source Serif 4', 'Bold'), text('Custom Face', 'Regular', 'CustomFace')]);
  assert.deepEqual(faces.map(({ family, weight, italic }) => [family, weight, italic]), [
    ['Source Serif 4', 600, true], ['Source Serif 4', 400, false], ['Source Serif 4', 700, false], ['Custom Face', 400, false],
  ]);
  assert.match(localFontCss(faces), /src:local\("SourceSerif4-SemiboldIt"\),local\("Source Serif 4 SemiBold Italic"\)/);
  assert.match(localFontCss(faces), /src:local\("CustomFace"\),local\("Custom Face Regular"\)/);
  assert.equal(new URL(googleFontUrl(faces[0]) ?? '').searchParams.get('family'), 'Source Serif 4:ital,wght@1,600');
  assert.equal(new URL(googleFontUrl(faces[2]) ?? '').searchParams.get('family'), 'Source Serif 4:wght@700');
  assert.equal(new URL(googleFontUrl(faces[1]) ?? '').searchParams.get('display'), 'block');
  assert.equal(googleFontUrl({ family: 'Invalid (fixture)', weight: 400, italic: false }), undefined);
  const alias = resolveFont({ fontFamily: 'Any Family-ExtraBoldOblique' });
  assert.deepEqual([alias.family, alias.weight, alias.italic], ['Any Family', 800, true]);
  const italicOverride = resolveFont({ fontStyle: 'Regular' }, { family: 'Custom Face', postscriptName: 'CustomFace-Italic' });
  assert.equal(italicOverride.italic, false);
  assert.ok(!italicOverride.localNames.includes('CustomFace-Italic'));
});

function fontNameFixture(names: [number, string][]) {
  const records = Buffer.alloc(names.length * 12);
  let offset = 0;
  const strings = names.map(([id, name], i) => {
    const bytes = Buffer.from(name, 'utf16le').swap16();
    const record = records.subarray(i * 12);
    [3, 1, 0x409, id, bytes.length, offset].forEach((value, field) => record.writeUInt16BE(value, field * 2));
    offset += bytes.length;
    return bytes;
  });
  const header = Buffer.alloc(28);
  header.writeUInt32BE(0x00010000);
  header.writeUInt16BE(1, 4);
  header.write('name', 12);
  header.writeUInt32BE(header.length, 20);
  header.writeUInt32BE(6 + records.length + offset, 24);
  const table = Buffer.alloc(6);
  table.writeUInt16BE(names.length, 2);
  table.writeUInt16BE(6 + records.length, 4);
  return Buffer.concat([header, table, records, ...strings]);
}

test('XD exports record missing and local-only font styles by screen and cache Google CSS checks', async t => {
  const { home, source, agc, nodes, prototype } = await fixture(t);
  const directory = join(home, 'test-fonts', 'nested');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'unrelated-filename.ttf'), fontNameFixture([
    [1, 'Alternate Family'], [2, 'Regular'], [4, 'Fixture Full Name'], [6, 'FixtureLocalPS'],
  ]));
  const original = await scanInstalledFonts([join(home, 'test-fonts')]);
  assert.deepEqual([...original].sort(), ['alternate family', 'fixture full name', 'fixturelocalps']);
  const label = (id: string, family: string, style = 'Regular', postscriptName?: string): XDNode => ({
    id, type: 'text', text: { rawText: 'Label' }, style: { font: { family, style, postscriptName } },
  });
  nodes.push(label('local', 'Locally Installed', 'Regular', 'FixtureLocalPS'),
    label('google', 'Hosted Face', 'Bold Italic'), label('missing', 'Missing Face', 'Bold'));
  const second = { ...prototype.manifest.artboards[0], id: 'second', name: 'Second' };
  prototype.manifest.artboards.push(second);
  agc.children.push({ id: second.id, type: 'artboard', artboard: { children: [
    label('also-missing', 'Missing Face', 'Bold'), label('missing-upright', 'Missing Face'),
    label('also-google', 'Hosted Face', 'Bold Italic'),
  ] } });
  await Promise.all([
    writeFile(join(source, 'artboard.json'), JSON.stringify({ ...agc, artboards: { ...agc.artboards, second: second.bounds } })),
    writeFile(join(source, 'prototype.json'), JSON.stringify(prototype)),
  ]);
  let scans = 0;
  const requests: string[] = [];
  const hosts: string[] = [];
  const availability = createFontAvailability({
    local: async () => { scans++; return original; },
    fetcher: async (input, init) => {
      const url = new URL(String(input));
      hosts.push(url.hostname);
      assert.equal(url.origin, 'https://fonts.googleapis.com');
      assert.equal(init?.redirect, 'manual');
      assert.ok(init?.signal);
      const family = url.searchParams.get('family') ?? '';
      requests.push(family);
      if (family === 'Hosted Face:ital,wght@1,700') return new Response(
        "@font-face{font-family:'Hosted Face';font-style:italic;font-weight:600 800;src:url(https://fonts.gstatic.com/fixture.woff2)}",
      );
      if (family === 'Missing Face:wght@400') return new Response(null,
        { status: 302, headers: { location: 'https://fonts.gstatic.com/not-a-css-probe' } });
      return new Response(null, { status: 400 });
    },
  });
  const design = await loadDesign(source);
  const shared = await exportShare(home, design, { requireThumbnails: false, fontAvailability: availability });
  const single = await exportDesign(home, design, await design.artboard('board'), availability);
  const [local, missing] = shared.warnings.filter(warning => warning.code);
  assert.equal(local.code, 'font-local-only');
  assert.equal(local.family, 'Locally Installed');
  assert.deepEqual(local.styles, [{ weight: 400, italic: false, screens: [{ id: 'board', name: 'Panel' }] }]);
  assert.equal(missing.code, 'font-missing');
  assert.equal(missing.family, 'Missing Face');
  assert.deepEqual(missing.styles, [
    { weight: 700, italic: false, screens: [{ id: 'board', name: 'Panel' }, { id: 'second', name: 'Second' }] },
    { weight: 400, italic: false, screens: [{ id: 'second', name: 'Second' }] },
  ]);
  assert.equal(scans, 1);
  assert.deepEqual(hosts, Array(4).fill('fonts.googleapis.com'));
  assert.deepEqual(requests.sort(), ['Hosted Face:ital,wght@1,700', 'Locally Installed:wght@400', 'Missing Face:wght@400', 'Missing Face:wght@700']);
  const { manifest } = await checkedExport(home, shared.directory);
  assert.equal(manifest.version, 2);
  assert.ok(manifest.warnings.some(warning => warning.code === 'font-missing'));
  assert.deepEqual(manifest.screens[1].warnings.flatMap(warning => warning.styles ?? []).map(style => style.screens),
    [[{ id: 'second', name: 'Second' }], [{ id: 'second', name: 'Second' }]]);
  const singleManifest = (await checkedExport(home, single.directory)).manifest;
  assert.deepEqual(singleManifest.warnings, single.warnings);
  assert.deepEqual(single.warnings.filter(warning => warning.code).map(warning => warning.code), ['font-local-only', 'font-missing']);
});

test('XD headless verification reports unavailable fonts and measures text after font loading', { skip: !process.env.XD_MCP_BROWSER_TEST }, async t => {
  const { home, source, agc: snapshot, nodes } = await fixture(t);
  type Line = { position: number; layoutBounds: { left: number; right: number }; runs: XDTextRun[] };
  const textNode = (id: string, rawText: string, family: string, fontStyle: string, fontSize: number, textTransform = 'none', charSpacing = 0) => {
    const run: XDTextRun = { stringRange: { startIndex: 0, length: rawText.length }, style: { fontFamily: family, fontStyle, fontSize } };
    const lines: Line[] = [{ position: 20, layoutBounds: { left: 0, right: 150 }, runs: [run] }];
    const rangedStyles: XDRangeStyle[] = [{ length: rawText.length, fontFamily: family, fontStyle, fontSize, charSpacing, textTransform }];
    return { id, type: 'text', name: id, text: { rawText }, transform: { tx: 0, ty: 40 },
      style: { fill: { type: 'solid', color: { value: { r: 20, g: 20, b: 20 } } }, font: { family, style: fontStyle, size: fontSize } },
      meta: { ux: { width: 200, height: 40, rangedStyles, outlinesLayout: { static: { paragraphs: [{ lines }] } } } } };
  };
  const unavailable = 'XD missing fixture (offline)';
  nodes.push(textNode('medium', 'Medium italic', unavailable + '-Medium', 'Italic', 16, 'none', -15),
    textNode('semibold', 'Condensed title', unavailable + '-SemiBold', 'DemiBold', 24, 'uppercase'));
  const boldAlias = textNode('bold-alias', 'Bold alias', 'Arial', 'Regular', 18);
  boldAlias.style.font = { family: 'Arial', style: 'Regular', size: 18 };
  boldAlias.meta.ux.rangedStyles = [{ length: 10, fontFamily: unavailable + '-Bold' }];
  const { outlinesLayout: _outline, ...boldAliasRanges } = boldAlias.meta.ux;
  const inheritedOblique = textNode('inherited-oblique', 'Inherited oblique', unavailable, 'Regular', 18);
  inheritedOblique.meta.ux.rangedStyles = [{ length: 17, fontStyle: 'Oblique' }];
  inheritedOblique.meta.ux.outlinesLayout.static.paragraphs[0].lines[0].runs[0].style = {};
  const runOnlyOblique = textNode('run-only-oblique', 'Run only oblique', unavailable, 'Regular', 18);
  runOnlyOblique.meta.ux.rangedStyles = [];
  runOnlyOblique.meta.ux.outlinesLayout.static.paragraphs[0].lines[0].runs[0].style = { fontStyle: 'Oblique' };
  const uprightOverride = textNode('upright-override', 'Upright in an italic base', unavailable, 'Italic', 18);
  uprightOverride.meta.ux.rangedStyles = [];
  uprightOverride.meta.ux.outlinesLayout.static.paragraphs[0].lines[0].runs[0].style = { fontStyle: 'Regular' };
  const mixedLine = textNode('mixed-18-32', 'Mixed size line', 'Arial', 'Regular', 18);
  mixedLine.meta.ux.rangedStyles = [];
  mixedLine.meta.ux.outlinesLayout.static.paragraphs[0].lines[0].runs[0].style = { fontFamily: unavailable + '-Bold', fontSize: 32 };
  const multiLine = textNode('multi-line-ranges', 'First lineSecond line', 'Arial', 'Regular', 18);
  multiLine.meta.ux.rangedStyles = [
    { length: 10, fontFamily: 'Arial', fontStyle: 'Regular', fontSize: 18 },
    { length: 11, fontFamily: 'Arial', fontStyle: 'Regular', fontSize: 18 },
  ];
  multiLine.meta.ux.outlinesLayout.static.paragraphs[0].lines = [
    { position: 20, layoutBounds: { left: 0, right: 90 }, runs: [{ stringRange: { startIndex: 0, length: 10 }, style: { fontFamily: 'Arial', fontSize: 18 } }] },
    { position: 42, layoutBounds: { left: 0, right: 100 }, runs: [{ stringRange: { startIndex: 10, length: 11 }, style: { fontFamily: 'Arial', fontSize: 18 } }] },
  ];
  nodes.push({ ...boldAlias, meta: { ux: boldAliasRanges } }, inheritedOblique, runOnlyOblique, uprightOverride, mixedLine, multiLine);
  await writeFile(join(source, 'artboard.json'), JSON.stringify(snapshot));
  await writeFile(join(source, 'reference.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAALSURBVBhXY2AAAgAABQABqtXIUQAAAABJRU5ErkJggg==', 'base64'));
  const design = await loadDesign(source);
  const exported = await exportDesign(home, design, await design.artboard(),
    createFontAvailability({ fetcher: async () => new Response(null, { status: 400 }) }));
  assert.ok(exported.warnings.some(warning => warning.code === 'font-missing' && warning.family === unavailable));
  const previousDiagnostics = process.env.XD_MCP_FONT_DIAGNOSTICS;
  process.env.XD_MCP_FONT_DIAGNOSTICS = '1';
  let result;
  try { result = await xdTools.verify_xd.call(home, { directory: exported.directory }); }
  finally { if (previousDiagnostics === undefined) delete process.env.XD_MCP_FONT_DIAGNOSTICS; else process.env.XD_MCP_FONT_DIAGNOSTICS = previousDiagnostics; }
  assert.equal(result.pass, true);
  assert.ok('results' in result);
  assert.equal(result.complete, false, 'a font warning alone makes verification incomplete');
  assert.ok(result.warnings?.some(warning => warning.resource === `font: ${unavailable} (500 italic)` && warning.error.includes('Arial')));
  assert.equal(result.results.length, 0);
  assert.ok(result.fontDiagnostics);
  if (process.platform === 'win32') assert.ok(result.fontDiagnostics.loadedFaces.some(face => face.family.includes('XD local arial')));
  assert.ok(result.fontDiagnostics.computedFonts.some(font => font.id === 'medium' && font.family.includes('Arial') && font.weight === '500' && font.style === 'italic' && font.letterSpacing === '-0.24px'));
  assert.ok(result.fontDiagnostics.computedFonts.some(font => font.id === 'semibold' && font.weight === '600' && font.textTransform === 'uppercase'));
  assert.ok(result.fontDiagnostics.computedFonts.some(font => font.id === 'bold-alias' && font.weight === '700'), 'the bold alias renders without an outline layout');
  assert.ok(result.fontDiagnostics.computedFonts.some(font => font.id === 'inherited-oblique' && font.style === 'italic'), 'a style-only range inherits its base family');
  assert.ok(result.fontDiagnostics.computedFonts.some(font => font.id === 'run-only-oblique' && font.style === 'italic'), 'run-only style inherits its base family');
  assert.ok(result.fontDiagnostics.computedFonts.some(font => font.id === 'upright-override' && font.style === 'normal'), 'a Regular run overrides its italic base');
  assert.ok(result.fontDiagnostics.computedFonts.some(font => font.id === 'mixed-18-32' && font.size === '32px' && font.weight === '700'));
  const mixedBaseline = result.fontDiagnostics.lineBaselines.find(line => line.id === 'mixed-18-32');
  assert.ok(mixedBaseline && mixedBaseline.offset > 0 && Math.abs(mixedBaseline.top + mixedBaseline.offset - 20) < 0.01, 'mixed 18px base and 32px run keep a measured nonzero DOM baseline at XD line y=20');
  assert.deepEqual(result.fontDiagnostics.lineBaselines.filter(line => line.id === 'multi-line-ranges').map(line => line.text), ['First line', 'Second line'], 'global run indices keep later lines from repeating the prefix');
  const preview = await readFile(result.preview);
  assert.equal(preview.readUInt32BE(16), 100, 'preview is captured at native artboard width');
  assert.equal(preview.readUInt32BE(20), 100, 'preview is captured at native artboard height');
});

test('XD pointer verification follows a nested control mounted from an embedded master hover state', { skip: !process.env.XD_MCP_BROWSER_TEST }, async t => {
  const { home, source, agc } = await fixture(t);
  const hover = (destination: string) => ({ enabled: true, data: { interaction: {
    triggerEvent: 'hover', action: 'state-transition', properties: { destination, transition: 'auto-animate', duration: 0.3, easing: 'ease-out' },
  } } });
  const rect = (id: string, width: number, height: number, x: number, y: number, gray: number) => ({ id, name: 'Rect', type: 'shape', transform: { tx: x, ty: y },
    shape: { type: 'rect', width, height }, style: { fill: { type: 'solid', color: { value: { r: gray, g: gray, b: gray } } } },
  });
  const button = (id: string, x: number) => ({ id, name: id, type: 'group', transform: { tx: x, ty: 66 }, group: { children: [rect('button-bg', 24, 18, 0, 0, 100)] },
    meta: { ux: { width: 24, height: 18, symbolId: 'button-default', stateId: 'button-default', interactions: [hover('button-hover')], states: [
      { id: `${id}-hover`, type: 'group', group: { children: [rect('button-bg', 24, 18, 0, 0, 220)] }, meta: { ux: { stateId: 'button-hover' } } },
    ] } },
  });
  const layer = (id: string, x: number) => ({ id: `${id}-container`, name: 'Button container', type: 'group', transform: { tx: x, ty: 0 }, group: { children: [button(id, 65 - x)] } });
  const parent = { id: 'parent', type: 'group', group: { children: [rect('parent-bg', 100, 100, 0, 0, 20), layer('original-button', 45)] },
    meta: { ux: { width: 100, height: 100, symbolId: 'parent-default', stateId: 'parent-default', interactions: [hover('parent-hover')] } },
  };
  const master = {
    ...parent, id: 'parent-master',
    meta: { ux: { ...parent.meta.ux, states: [
      { id: 'parent-h', type: 'group', group: { children: [rect('parent-bg', 100, 100, 0, 0, 40), layer('replacement-button', 0)] },
        meta: { ux: { stateId: 'parent-hover' } } },
    ] } },
  };
  const rootLayers = { children: [rect('root-only-bg', 24, 18, 0, 0, 170)] };
  const rootOnly = { id: 'root-only', type: 'group', group: rootLayers, transform: { tx: 105, ty: 5 },
    meta: { ux: { width: 24, height: 18, stateId: 'root-only-default', interactions: [hover('root-only-hover')], states: [
      { id: 'root-only-h', type: 'group', group: rootLayers, style: { opacity: 0.5 }, meta: { ux: { stateId: 'root-only-hover' } } },
    ] } },
  };
  agc.artboards.board.width = 140;
  // Like an open menu item drawn over a button: the button cannot be hovered in Adobe's viewer either.
  const coverLayers = { children: [rect('cover-bg', 30, 24, 0, 0, 200)] };
  const cover = { id: 'cover', name: 'Cover', type: 'group', group: coverLayers, transform: { tx: 102, ty: 2 },
    meta: { ux: { width: 30, height: 24, stateId: 'cover-default', interactions: [hover('cover-hover')], states: [
      { id: 'cover-h', type: 'group', group: coverLayers, style: { opacity: 0.5 }, meta: { ux: { stateId: 'cover-hover' } } },
    ] } },
  };
  agc.children[0].artboard.children = [parent, rootOnly, cover];
  await writeFile(join(source, 'artboard.json'), JSON.stringify({ ...agc, resources: { meta: { ux: { symbols: [master] } } } }));
  const exported = await xdTools.export_xd.call(home, { source });
  const result = await xdTools.verify_xd.call(home, { directory: exported.directory });
  assert.ok('realPointer' in result);
  assert.deepEqual(result.realPointer, [
    { id: 'replacement-button', pass: true }, { id: 'parent', pass: true }, { id: 'root-only', pass: true, skipped: true, reason: 'covered by "Cover" in the design' },
    { id: 'cover', pass: true },
  ]);
  assert.equal(result.pass, true, JSON.stringify({ results: result.results, brokenImages: result.brokenImages }));
});

test('XD MCP stdio supports discovery, validation and export from the standalone launcher', async t => {
  const client = new Client({ name: 'xd-fixture', version: '1.0.0' });
  t.after(() => client.close());
  const { home, source } = await fixture(t);
  const install = join(home, 'install');
  const server = join(install, 'server.cjs');
  const dist = join(install, 'dist');
  await mkdir(dist, { recursive: true });
  await cp(join(import.meta.dirname, '..', 'server.cjs'), server);
  await cp(join(import.meta.dirname, 'server.cjs'), join(dist, 'server.cjs'));
  await cp(join(import.meta.dirname, 'render.js'), join(dist, 'render.js'));
  const rejected = spawnSync(process.execPath, [server, '.'], { cwd: home, encoding: 'utf8', timeout: 5000 });
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /home must be an absolute path/);
  const transport = new StdioClientTransport({ command: process.execPath, args: [server, home], cwd: home, stderr: 'pipe' });
  let stderr = '';
  transport.stderr?.on('data', chunk => { stderr += String(chunk); });
  await client.connect(transport);
  assert.deepEqual(client.getServerVersion(), { name: 'orca-adobe-xd', version: '0.1.0' });
  const discovered = await client.listTools();
  assert.deepEqual(discovered.tools.map(tool => tool.name), toolNames);
  assert.deepEqual(discovered.tools.map(tool => tool.inputSchema.required), [
    ['source'], ['source', 'node'], ['source'], ['source'], ['directory'], ['source'], ['source', 'component'],
    ['source'], ['source'], ['source', 'component'],
  ]);
  assert.ok(discovered.tools.every(tool => tool.inputSchema.additionalProperties === false));
  const depth = discovered.tools.find(tool => tool.name === 'get_node')?.inputSchema.properties?.depth;
  assert.deepEqual(depth, { type: 'integer', minimum: 0, maximum: 5, default: 1 });
  async function call(name: string, args?: Record<string, unknown>) {
    return client.callTool({ name, arguments: args }, CallToolResultSchema);
  }
  const overview = await call('inspect_xd', { source });
  const content = z.object({ artboards: z.array(z.object({ id: z.string() })) }).parse(overview.structuredContent);
  assert.equal(content.artboards[0].id, 'board');
  assert.deepEqual(overview.content, [{ type: 'text', text: JSON.stringify(overview.structuredContent) }]);
  const exported = z.object({ directory: z.string(), html: z.string(), manifest: z.string(),
    screens: z.array(z.object({ id: z.string(), html: z.string() })),
  }).parse((await call('export_xd', { source, artboard: 'board' })).structuredContent);
  assert.ok((await readFile(exported.html, 'utf8')).includes('window.xdInput'));
  assert.deepEqual(exported.screens, [{ id: 'board', html: exported.html }]);
  assert.equal(exported.manifest, join(exported.directory, 'export.json'));
  assert.equal((await call('get_node', { source, node: 'text', depth: -1 })).isError, true);
  assert.equal((await call('verify_xd', { directory: source })).isError, true);
  for (const name of ['inspect_xd', 'get_node', 'export_xd', 'verify_xd']) {
    const result = await call(name);
    assert.equal(result.isError, true);
    const field = name === 'verify_xd' ? 'directory' : 'source';
    assert.deepEqual(result.content, [{ type: 'text', text: `${field} is required.` }]);
  }
  await assert.rejects(call('unknown_xd_tool'), /Unknown tool/);
  await assert.rejects(client.request({ method: 'tools/call', params: { name: 'get_node', arguments: null } }, CallToolResultSchema),
    /Invalid (?:params|input)|expected object/i);
  assert.equal(stderr, '');
});

test('the installed XD contribution discovers and calls tools through its authenticated local bridge', async t => {
  const { home, source } = await fixture(t);
  const directory = join(home, '.orca-adobe-xd-mcp');
  const closeBridge = await startMcpBridge(home, directory);
  const locator = join(directory, 'bridge.json');
  const ownedPath = join(directory, await readFile(locator, 'utf8'));
  const client = new Client({ name: 'xd-plugin-fixture', version: '1.0.0' });
  try {
    const descriptor = z.object({ port: z.number() }).parse(JSON.parse(await readFile(ownedPath, 'utf8')));
    const invalidClient = connect(descriptor.port, '127.0.0.1', () => invalidClient.write('0'.repeat(64) + '\n'));
    const response: Buffer[] = [];
    invalidClient.on('data', chunk => response.push(chunk));
    await once(invalidClient, 'close');
    assert.equal(response.length, 0);

    const manifestPath = join(import.meta.dirname, 'orca-plugin', 'orca-plugin.json');
    const manifest = z.object({ contributes: z.object({
      mcpServers: z.array(z.object({ name: z.string(), args: z.array(z.string()) })),
    }) }).parse(JSON.parse(await readFile(manifestPath, 'utf8')));
    const contribution = manifest.contributes.mcpServers.find(server => server.name === 'adobe-xd');
    assert.ok(contribution);
    const env = { HOME: home, USERPROFILE: home };
    const transport = new StdioClientTransport({
      command: process.execPath, args: contribution.args, cwd: source,
      env, stderr: 'pipe',
    });
    await client.connect(transport);
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), toolNames);
    const result = await client.callTool({ name: 'inspect_xd', arguments: { source } }, CallToolResultSchema);
    const content = z.object({ artboards: z.array(z.object({ id: z.string() })) }).parse(result.structuredContent);
    assert.equal(content.artboards[0].id, 'board');
    const closeNewBridge = await startMcpBridge(home, directory);
    t.after(closeNewBridge);
    const newerPath = join(directory, await readFile(locator, 'utf8'));
    assert.notEqual(newerPath, ownedPath);
    await closeBridge();
    await assert.rejects(access(ownedPath), { code: 'ENOENT' });
    await access(newerPath);

    // Simulate the first locator read racing with a replacement that removed the old descriptor.
    const oldName = JSON.stringify(basename(ownedPath));
    const interleave = `{const fs=require('node:fs'); const read=fs.readFileSync; let first=true; fs.readFileSync=(path,...args)=>{if(first && path.endsWith('bridge.json')){first=false; return ${oldName}} return read(path,...args)}}`;
    const retryClient = new Client({ name: 'xd-retry-fixture', version: '1.0.0' });
    try {
      await retryClient.connect(new StdioClientTransport({
        command: process.execPath, args: ['-e', interleave + contribution.args[1]], cwd: source, env, stderr: 'pipe',
      }));
      assert.equal((await retryClient.listTools()).tools.length, toolNames.length);
    } finally {
      await retryClient.close();
    }

    let received = '';
    const impostor = createServer(socket => {
      socket.on('data', chunk => {
        received += String(chunk);
        if (received.includes('\n')) socket.end('0'.repeat(64) + '\n');
      });
    }).listen(0, '127.0.0.1');
    t.after(() => new Promise<void>(resolve => impostor.close(() => resolve())));
    await once(impostor, 'listening');
    const address = impostor.address();
    assert.ok(address && typeof address !== 'string');
    await writeFile(newerPath, JSON.stringify({ port: address.port, key: 'a'.repeat(64) }));
    const rejectedClient = new Client({ name: 'xd-rejected-fixture', version: '1.0.0' });
    const rejectedTransport = new StdioClientTransport({
      command: process.execPath, args: contribution.args, cwd: source,
      env, stderr: 'pipe',
    });
    try {
      await assert.rejects(rejectedClient.connect(rejectedTransport));
      assert.match(received, /^[a-f0-9]{64}\n$/);
      assert.notEqual(received.trim(), 'a'.repeat(64));
    } finally {
      await rejectedClient.close();
    }
  } finally {
    await client.close();
    await closeBridge();
  }
});

test('XD share URLs resolve root, grid and screen forms and reject bad or unknown IDs', async () => {
  assert.deepEqual(parseShareUrl(shareUrl), { id: shareId });
  assert.deepEqual(parseShareUrl(shareUrl + '/?foo=bar'), { id: shareId });
  assert.deepEqual(parseShareUrl(shareUrl + '/grid'), { id: shareId });
  assert.deepEqual(parseShareUrl(shareUrl + '/grid/?foo=bar'), { id: shareId });
  assert.deepEqual(parseShareUrl(shareUrl + '/screen/' + screenOne + '?foo=bar'), { id: shareId, screenId: screenOne });
  assert.deepEqual(parseShareUrl(shareUrl + '/screen/' + screenOne + '/'), { id: shareId, screenId: screenOne });
  assert.equal(parseShareUrl('https://cdn-sharing.adobecc.com/content/legacy'), undefined);
  assert.equal(parseShareUrl('https://xd.adobe.com/content/legacy'), undefined);
  assert.throws(() => parseShareUrl('https://xd.adobe.com/view/invalid/grid/'), /valid share and screen ID/);
  assert.throws(() => parseShareUrl(shareUrl + '/screen/not-a-screen'), /valid share and screen ID/);
  const manifest = { manifest: { name: 'Fixture', artboards: [
    { id: screenOne, name: 'First', bounds: { x: 0, y: 0, width: 100, height: 100 } },
  ] }, linkTemplate: { href: 'https://cdn-sharing.adobecc.com/content/test' } };
  const fetcher: typeof fetch = async url => {
    assert.equal(String(url), shareUrl + '/');
    return Response.json(manifest);
  };
  const screen = await loadDesign(shareUrl + '/screen/' + screenOne + '/?unused=1', { fetcher });
  assert.equal(screen.share?.screenId, screenOne);
  await assert.rejects(screen.artboard(screenTwo), /does not match the screen URL/);
  await assert.rejects(loadDesign(shareUrl + '/screen/' + screenTwo, { fetcher }), new RegExp('Available screens: First \\(' + screenOne));
});

test('XD share export preserves order, shares assets, links exported screens and reports blocked navigation', async t => {
  const { home } = await fixture(t);
  const bounds = { x: 0, y: 0, width: 100, height: 100 };
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAALSURBVBhXY2AAAgAABQABqtXIUQAAAABJRU5ErkJggg==', 'base64');
  const board = (id: string, name: string) => ({ id, name, bounds, resources: ['logo'],
    components: [{ id, rel: 'primary' }, { id: 'thumb-' + id, rel: 'thumbnail' }] });
  const outside = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const hotspot = (id: string, guid: string, y: number) => ({
    id, type: 'shape', name: id, shape: { type: 'rect', y, width: 24, height: 24 },
    style: { fill: { type: 'pattern', pattern: { meta: { ux: { uid: 'logo' } } } } },
    meta: { ux: { interactions: [{ guid, enabled: true, valid: true }] } },
  });
  const scene = (id: string) => ({ children: [{ id, type: 'artboard', artboard: { children: id === screenTwo
    ? [hotspot('go', 'go-wire', 0), hotspot('blocked', 'blocked-wire', 40)] : [] } }], artboards: { [id]: bounds } });
  const action = (id: string, destination: string) => ({ id, action: 'artboard-transition', triggerEvent: 'tap', properties: { destination } });
  const responses = new Map<string, unknown>([
    [screenOne, scene(screenOne)], [screenTwo, scene(screenTwo)],
    ['links', { interactions: { fixture: [action('go-wire', screenOne), action('blocked-wire', outside)] } }],
    ['colors', { colors: { ink: { name: 'Fixture ink', color: { value: { r: 34, g: 34, b: 34 } } } } }],
  ]);
  let logoRequests = 0;
  const source = { manifest: { name: 'Fixture', artboards: [board(screenTwo, 'Second'), board(screenOne, 'First')],
    resources: { logo: { id: 'logo' } }, interactions: { id: 'links' }, globalResources: { id: 'colors' } },
    linkTemplate: { href: 'https://cdn-sharing.adobecc.com/content/test', data: { access_token: 'never-export-token' } },
  };
  const design = await loadDesign(shareUrl + '/grid/', { fetcher: async request => {
    const url = new URL(String(request));
    if (url.hostname === 'xd.adobe.com') return Response.json(source);
    const id = url.searchParams.get('component_id') ?? '';
    assert.equal(url.searchParams.get('access_token'), 'never-export-token');
    if (id === 'logo' || id.startsWith('thumb-')) {
      if (id === 'logo') logoRequests++;
      return new Response(new Uint8Array(id === 'logo' ? Buffer.concat([png, Buffer.from([0])]) : png));
    }
    assert.ok(responses.has(id));
    return Response.json(responses.get(id));
  } });
  const output = await exportShare(home, design);
  const cached = await xdTools.export_xd.call(home, { source: shareUrl });
  assert.equal(cached.reused, true);
  assert.equal(cached.directory, output.directory);
  const { manifest } = await checkedExport(home, output.directory);
  assert.equal(manifest.version, 2);
  const savedShare = await savedPreview(home, basename(output.directory));
  assert.equal(savedShare.entry.name, 'Fixture');
  assert.equal(savedShare.entry.screenCount, 2);
  assert.match(await savedThumbnail(home, basename(output.directory)) ?? '', /^data:image\/png;base64,/);
  const legacy = join(home, 'exports', 'xd-legacy');
  await mkdir(legacy);
  const { name: _name, ...legacyManifest } = manifest;
  await writeFile(join(legacy, 'export.json'), JSON.stringify(legacyManifest));
  await writeFile(join(legacy, 'index.html'), '<title>Legacy &amp; Co. · XD Preview</title>');
  await assert.rejects(savedPreview(home, 'xd-legacy'));
  assert.equal((await listSavedPreviews(home)).some(entry => entry.id === 'xd-legacy'), false);
  for (const { page } of manifest.screens) await cp(join(output.directory, page), join(legacy, page));
  assert.equal((await savedPreview(home, 'xd-legacy')).entry.name, 'Legacy & Co.');
  assert.deepEqual(manifest.screens.map(screen => screen.id), [screenTwo, screenOne]);
  const [second, first] = manifest.screens;
  assert.equal(second.adobeUrl, `${shareUrl}/screen/${screenTwo}/`);
  assert.match(await readFile(join(output.directory, second.page), 'utf8'),
    new RegExp(`<a class="adobe-link" href="${second.adobeUrl}" target="_blank" rel="noopener noreferrer"`));
  assert.match(await readFile(output.html, 'utf8'), new RegExp(`<a class="adobe-link" href="${shareUrl}/"`));
  assert.equal(output.manifest, output.report);
  assert.deepEqual(output.screens, manifest.screens.map(screen => ({
    id: screen.id, name: screen.name, html: join(output.directory, screen.page),
    thumbnail: screen.thumbnail && join(output.directory, screen.thumbnail),
  })));
  assert.equal(second.thumbnail, first.thumbnail);
  assert.deepEqual(second.outgoing.map(({ target, page }) => [target, page]), [[screenOne, first.page], [outside, null]]);
  assert.equal(logoRequests, 1);
  assert.equal((await readdir(join(output.directory, 'assets'))).length, 3);
  assert.match(await readFile(join(output.directory, 'assets', 'colors.css'), 'utf8'), /Fixture ink/);
  const index = await readFile(output.html, 'utf8');
  assert.ok(index.indexOf(second.page) < index.indexOf(first.page));
  assert.match(index, /100 × 100/);
  const page = await readFile(join(output.directory, second.page), 'utf8');
  assert.match(page, /href="assets\/colors\.css"/);
  assert.doesNotMatch(page, /\.\.\/(?:assets|index|screen)/);
  assert.match(page, /<a class="breadcrumb" href="index\.html"/);
  const switcher = page.match(/<footer class="screen-switch">[^]*?<\/footer>/)?.[0] ?? '';
  assert.match(switcher, /<summary>1 of 2<\/summary>/);
  assert.match(switcher, new RegExp(`<a href="screen-${screenOne}\\.html" rel="next" aria-label="Next screen`));
  assert.match(switcher, new RegExp(`<a href="screen-${screenTwo}\\.html" aria-current="page">`));
  assert.doesNotMatch(switcher, /Previous screen/);
  assert.match(page, /"assets\/[a-f0-9]{64}\.png"/);
  assert.doesNotMatch(page, /data:image\/png;base64,|Fixture ink|never-export-token/);
  assert.doesNotMatch(await readFile(output.report, 'utf8'), /never-export-token/);
  assert.ok(output.warnings.some(warning => warning.resource.includes(outside)));
  if (process.env.XD_MCP_BROWSER_TEST) {
    const verification = await xdTools.verify_xd.call(home, { directory: output.directory });
    assert.ok('index' in verification);
    assert.equal(verification.index.pass, true);
    assert.equal(verification.index.links, 2);
    assert.deepEqual(verification.screens.map(screen => [screen.id, screen.pass]), [[screenTwo, true], [screenOne, true]], JSON.stringify(verification.screens));
    assert.equal(verification.complete, false);
  }
  const logo = [...page.matchAll(/"(assets\/[a-f0-9]{64}\.png)"/g)].map(match => match[1]).find(path => path !== second.thumbnail);
  assert.ok(logo);
  const cannotFetch = t.mock.method(globalThis, 'fetch', async () => { throw Error('Adobe is offline'); });
  const input = /<script>window\.xdInput=([^]*?);<\/script>/.exec(page)?.[1];
  assert.ok(input);
  const { images, ...beforeImages } = JSON.parse(input);
  const screenPath = join(output.directory, second.page);
  await writeFile(screenPath, page.replace(input, () => JSON.stringify({ ...beforeImages, images })));
  assert.equal((await xdTools.export_xd.call(home, { source: shareUrl + '/grid' })).directory, output.directory);
  assert.equal(cannotFetch.mock.callCount(), 0);
  await writeFile(output.html, index.slice(0, 32));
  await assert.rejects(xdTools.export_xd.call(home, { source: shareUrl }), /Adobe request failed or timed out/);
  await writeFile(output.html, index);
  const colors = join(output.directory, 'assets', 'colors.css');
  const savedColors = await readFile(colors);
  await rm(colors);
  await assert.rejects(xdTools.export_xd.call(home, { source: shareUrl }), /Adobe request failed or timed out/);
  await writeFile(colors, savedColors);
  await rm(join(output.directory, logo));
  await assert.rejects(xdTools.export_xd.call(home, { source: shareUrl }), /Adobe request failed or timed out/);
  assert.equal(cannotFetch.mock.callCount(), 3);
});

test('XD layouts report group children in screen coordinates', async t => {
  const { home, source, agc, nodes } = await fixture(t);
  nodes.push({ id: 'group', type: 'group', name: 'Group', transform: { tx: -500, ty: 10 }, children: [
    { id: 'rect', type: 'shape', name: 'Rect', shape: { type: 'rect', width: 10, height: 10 }, transform: { tx: 520, ty: 5 } },
  ] });
  await writeFile(join(source, 'artboard.json'), JSON.stringify(agc));
  const { layout } = await xdTools.get_layout.call(home, { source });
  const group = layout.find(layer => layer.id === 'group');
  assert.deepEqual(group?.bounds, { x: 20, y: 15, width: 10, height: 10 });
  assert.deepEqual(group?.children?.[0].bounds, group?.bounds);
});

test('XD auto-animate turns a layer around its center instead of its top-left corner', () => {
  // Chevron that points up by default (rotated 180°) and down on hover, as in the share's collapse buttons.
  const [from, to] = centeredRotation([-1, 0, 0, -1, 22.5, 22.5], [1, 0, 0, 1, 7.5, 7.5], [7.5, 7.5]);
  assert.equal(from, 'translate(15px, 15px) rotate(180deg) scale(1, 1) translate(-7.5px, -7.5px)');
  assert.equal(to, 'translate(15px, 15px) rotate(0deg) scale(1, 1) translate(-7.5px, -7.5px)');
});

test('XD dashed strokes keep their dash style in layer specs', async t => {
  const { home, source, agc, nodes } = await fixture(t);
  nodes.push({ id: 'dashed', type: 'shape', name: 'Dashed', shape: { type: 'rect', width: 90, height: 90 },
    style: { stroke: { type: 'solid', color: { value: { r: 112, g: 112, b: 112 } }, width: 1, align: 'inside', dash: [2, 3] } } });
  await writeFile(join(source, 'artboard.json'), JSON.stringify(agc));
  const spec = await xdTools.get_specs.call(home, { source, node: 'dashed' });
  assert.ok('css' in spec);
  assert.match(spec.css ?? '', /border: 1px dashed #707070;/);
});

// ---- Padded component previews: state frames, inspect, view URL and auto-animate ----

const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAALSURBVBhXY2AAAgAABQABqtXIUQAAAABJRU5ErkJggg==', 'base64');
const browserTest = { skip: !process.env.XD_MCP_BROWSER_TEST };

/**
 * A button instance drawn at (210, 3) whose frame is padded by (-210, -3) at 112×30. Its hover state has no padding and is
 * 532×35, with children measured from that state's own origin. The default state shows a gradient layer that turns solid.
 */
async function paddedFixture(t: TestContext, { duration = 1 } = {}) {
  const { home, source, agc, nodes, prototype } = await fixture(t);
  const gray = (value: number) => ({ value: { r: value, g: value, b: value } });
  const box = (id: string, name: string, width: number, height: number, tx: number, ty: number, fill: NonNullable<NonNullable<XDNode['style']>['fill']>): XDNode => ({
    id, name, type: 'shape', transform: { tx, ty }, shape: { type: 'rect', width, height }, style: { fill },
  });
  const solid = (value: number) => ({ type: 'solid', color: gray(value) });
  const gradient = { type: 'gradient', gradient: { x1: 0, y1: 0, x2: 1, y2: 0, meta: { ux: { gradientResources: { type: 'linear',
    stops: [{ offset: 0, color: gray(0) }, { offset: 1, color: gray(255) }] } } } } };
  // A stateful component that exists only inside the hover state, to pin one state inside another.
  const innerOn: XDNode = { id: 'inner-on-node', type: 'group', meta: { ux: { stateId: 'inner-on' } },
    group: { children: [box('inner-on-rect', 'Inner on rect', 10, 10, 0, 0, solid(250))] } };
  const inner: XDNode = { id: 'inner', name: 'Inner', type: 'group', transform: { tx: 400, ty: 10 },
    group: { children: [box('inner-rect', 'Inner rect', 10, 10, 0, 0, solid(30))] },
    meta: { ux: { symbolId: 'inner', stateId: 'inner', width: 10, height: 10, states: [innerOn] } } };
  const hover: XDNode = { id: 'pad-hover-node', type: 'group', meta: { ux: { stateId: 'pad-hover', width: 532, height: 35 } }, group: { children: [
    box('hover-bg', 'Hover bg', 532, 35, 0, 0, solid(40)), box('hover-rect', 'Hover rect', 20, 10, 245, 7, solid(200)),
    box('paint', 'Paint', 20, 10, 300, 7, solid(120)), inner,
  ] } };
  const instance: XDNode = { id: 'pad-instance', name: 'Pad button', type: 'group', transform: { tx: 210, ty: 3 }, group: { children: [
    box('base', 'Base', 112, 30, 0, 0, solid(100)), box('gone', 'Gone', 20, 10, 0, 0, solid(180)), box('paint', 'Paint', 20, 10, 10, 4, gradient),
  ] }, meta: { ux: { symbolId: 'pad', stateId: 'pad', width: 112, height: 30, symbolPaddingLeft: -210, symbolPaddingTop: -3, states: [hover],
    interactions: [{ enabled: true, data: { interaction: { triggerEvent: 'hover', action: 'state-transition',
      properties: { destination: 'pad-hover', transition: 'auto-animate', duration, easing: 'ease-out' } } } }] } } };
  const plain: XDNode = { id: 'plain-badge', name: 'Plain badge', type: 'group', transform: { tx: 20, ty: 50 },
    group: { children: [box('plain-rect', 'Plain rect', 40, 20, 0, 0, solid(150))] }, meta: { ux: { symbolId: 'plain', width: 40, height: 20 } } };
  const photo = box('photo', 'Photo', 60, 40, 400, 50, { type: 'pattern', pattern: { meta: { ux: { uid: 'img' } } } });
  photo.shape = { type: 'rect', width: 60, height: 40, r: [10, 0, 0, 10] };
  const pill = box('pill', 'Pill', 36, 15, 560, 10, solid(60));
  pill.shape = { type: 'rect', width: 36, height: 15, r: [13, 13, 13, 13] };
  const round = box('round', 'Round', 36, 30, 620, 10, solid(60));
  round.shape = { type: 'rect', width: 36, height: 30, r: [5, 5, 5, 5] };
  nodes.splice(0, nodes.length, instance, plain, box('outside', 'Outside', 40, 30, 600, 60, solid(90)), photo, pill, round);
  agc.artboards.board.width = 700;
  const usage = { usedIn: ['board'] };
  const symbol = (id: string, alternate: string, name: string) => ({ ...usage, states: [
    { stateId: id, stateName: 'Default State', default: true }, { stateId: alternate, stateName: name }] });
  const [board] = prototype.manifest.artboards;
  await Promise.all([
    writeFile(join(source, 'artboard.json'), JSON.stringify(agc)),
    writeFile(join(source, 'prototype.json'), JSON.stringify({ ...prototype,
      manifest: { ...prototype.manifest, artboards: [{ ...board, resources: ['img'] }] } })),
    writeFile(join(source, 'globalResources.json'), JSON.stringify({ symbols: {
      pad: symbol('pad', 'pad-hover', 'Hover State'), plain: symbol('plain', 'plain-alt', 'Alternate State'),
      inner: symbol('inner', 'inner-on', 'On State') } })),
    writeFile(join(source, 'img.png'), pixel),
    writeFile(join(source, 'reference.png'), pixel),
  ]);
  return { home, source };
}

// A minimal Chrome DevTools Protocol client; verify.ts keeps its own copy private.
const cdpMessage = z.object({ id: z.number().optional(), method: z.string().optional(),
  result: z.record(z.string(), z.unknown()).optional(), error: z.object({ message: z.string() }).optional() });
const evaluation = z.object({ result: z.object({ value: z.unknown() }).optional(),
  exceptionDetails: z.object({ text: z.string().optional(), exception: z.object({ description: z.string().optional() }).optional() }).optional() });
const pointSchema = z.object({ x: z.number(), y: z.number() });
const boxSchema = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
type Point = z.infer<typeof pointSchema>;
type PreviewPage = {
  evaluate<T>(expression: string, schema: z.ZodType<T>): Promise<T>;
  /** Waits until the expression is truthy. A page that is still navigating counts as not yet. */
  until(expression: string): Promise<void>;
  center(selector: string): Promise<Point>;
  move(point: Point): Promise<void>;
  click(selector: string): Promise<void>;
};

async function browserPath(): Promise<string> {
  const programs = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']].filter((path): path is string => Boolean(path));
  const candidates = process.env.XD_CHROME_PATH ? [process.env.XD_CHROME_PATH] : process.platform === 'win32'
    ? programs.flatMap(path => [join(path, 'Google/Chrome/Application/chrome.exe'), join(path, 'Microsoft/Edge/Application/msedge.exe')])
    : ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      ...(process.env.PATH ?? '').split(delimiter).flatMap(path => ['google-chrome', 'chromium', 'chromium-browser'].map(name => join(path, name)))];
  for (const candidate of candidates) { try { await access(candidate); return candidate; } catch { /* try the next one */ } }
  throw Error('Chrome or Edge was not found. Set XD_CHROME_PATH to its executable.');
}

async function withPreview<T>(file: string, options: { hash?: string; reduceMotion?: boolean },
  run: (page: PreviewPage) => Promise<T>): Promise<T> {
  const profile = await mkdtemp(join(tmpdir(), 'orca-adobe-xd-test-chrome-'));
  const chrome = spawn(await browserPath(), ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  const exited = new Promise<void>(resolve => { chrome.once('exit', () => resolve()); chrome.once('error', () => resolve()); });
  let socket: WebSocket | undefined;
  let deadline: NodeJS.Timeout | undefined;
  async function session(): Promise<T> {
    const endpoint = await new Promise<string>((resolve, reject) => {
      let stderr = '';
      chrome.once('error', reject);
      chrome.once('exit', () => reject(Error('Browser exited before startup.')));
      chrome.stderr.on('data', chunk => {
        stderr += String(chunk);
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
        if (match) resolve(match[1]);
      });
    });
    const ws = new WebSocket(endpoint);
    socket = ws;
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(Error('Browser connection failed.')), { once: true });
    });
    const pending = new Map<number, { resolve(value: Record<string, unknown>): void; reject(error: Error): void }>();
    let loaded: (() => void) | undefined;
    ws.addEventListener('message', event => {
      const message = cdpMessage.parse(JSON.parse(String(event.data)));
      if (message.method === 'Page.loadEventFired') loaded?.();
      if (message.id === undefined) return;
      const callback = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) callback?.reject(Error(message.error.message));
      else callback?.resolve(message.result ?? {});
    });
    let sequence = 0;
    const send = (method: string, params: object = {}, sessionId?: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = ++sequence;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
    const { targetId } = z.object({ targetId: z.string() }).parse(await send('Target.createTarget', { url: 'about:blank' }));
    const { sessionId } = z.object({ sessionId: z.string() }).parse(await send('Target.attachToTarget', { targetId, flatten: true }));
    const call = (method: string, params?: object) => send(method, params, sessionId);
    await call('Page.enable');
    await call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 700, deviceScaleFactor: 1, mobile: false });
    await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: options.reduceMotion ? 'reduce' : 'no-preference' }] });
    const load = new Promise<void>(resolve => { loaded = resolve; });
    await call('Page.navigate', { url: pathToFileURL(file).href + (options.hash ?? '') });
    await load;
    async function script(expression: string): Promise<unknown> {
      const reply = evaluation.parse(await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }));
      if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text ?? 'Page script failed.');
      return reply.result?.value;
    }
    await script('window.xdRendererReady.then(() => document.fonts.ready).then(() => null)');
    const center = async (selector: string) => pointSchema.parse(await script(`(()=>{const b=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2}})()`));
    const move = async (point: Point) => { await call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point }); };
    return run({
      evaluate: async (expression, schema) => schema.parse(await script(expression)),
      center, move,
      async until(expression) {
        for (let attempt = 0; attempt < 200; attempt++) {
          try { if (await script(`Boolean(${expression})`) === true) return; } catch { /* the page is navigating */ }
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        throw Error('Timed out waiting for ' + expression);
      },
      async click(selector) {
        const point = await center(selector);
        await move(point);
        for (const type of ['mousePressed', 'mouseReleased']) await call('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
      },
    });
  }
  try {
    return await Promise.race([session(), new Promise<never>((_, reject) => {
      deadline = setTimeout(() => reject(Error('Browser test timed out after 60 seconds.')), 60000);
    })]);
  } finally {
    clearTimeout(deadline);
    socket?.close();
    if (chrome.exitCode === null) chrome.kill();
    await exited;
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
  }
}

/** Position and size of an element in design pixels, relative to the artboard. */
test('XD Fit keeps the outer canvas still while a long artboard can scroll in Inspect', {
  skip: !process.env.XD_MCP_BROWSER_TEST,
}, async t => {
  const { home, source, agc } = await fixture(t);
  Object.assign(agc.artboards.board, { width: 1920, height: 2235, viewportHeight: 1080 });
  await writeFile(join(source, 'artboard.json'), JSON.stringify(agc));
  const output = await xdTools.export_xd.call(home, { source });
  await withPreview(output.html, {}, async page => {
    await page.click('#specs-toggle');
    const geometry = await page.evaluate(`(async () => {
      const stage = document.querySelector('#stage');
      const viewport = document.querySelector('.board-viewport');
      const canvas = document.querySelector('#canvas');
      const frames = [];
      for (let i = 0; i < 12; i++) {
        await new Promise(requestAnimationFrame);
        frames.push([stage.clientWidth, stage.clientHeight, canvas.style.getPropertyValue('--xd-zoom')].join(':'));
      }
      const bounds = canvas.getBoundingClientRect();
      const area = stage.getBoundingClientRect();
      viewport.scrollTop = 50;
      return { frames, fits: bounds.right <= area.left + stage.clientWidth + 0.5 &&
        bounds.bottom <= area.top + stage.clientHeight + 0.5, scrolls: viewport.scrollTop > 0 };
    })()`, z.object({ frames: z.array(z.string()), fits: z.boolean(), scrolls: z.boolean() }));
    assert.equal(new Set(geometry.frames).size, 1, geometry.frames.join(', '));
    assert.equal(geometry.fits, true);
    assert.equal(geometry.scrolls, true);
    await page.click('#zoom-in');
    const manual = await page.evaluate(`getComputedStyle(document.querySelector('#stage')).overflow`, z.string());
    assert.equal(manual, 'auto');
  });
});

const designBox = (selector: string) => `(()=>{const e=document.querySelector(${JSON.stringify(selector)}),a=document.querySelector('#artboard'),z=a.currentCSSZoom||1,b=e.getBoundingClientRect(),o=a.getBoundingClientRect();return {x:(b.left-o.left)/z,y:(b.top-o.top)/z,width:b.width/z,height:b.height/z}})()`;
const instanceSelector = '[data-xd-id="pad-instance"]';
const instanceState = `document.querySelector('${instanceSelector}').dataset.xdState`;
const instanceOffset = `(()=>{const s=document.querySelector('${instanceSelector}').style;return [s.left,s.top]})()`;
const pair = z.tuple([z.string(), z.string()]);
function assertBox(actual: z.infer<typeof boxSchema>, expected: Partial<z.infer<typeof boxSchema>>) {
  for (const [key, value] of Object.entries(expected)) assert.ok(Math.abs(actual[key as keyof typeof actual] - value) < 0.01, `${key}: ${JSON.stringify(actual)} vs ${JSON.stringify(expected)}`);
}

test('XD layer specs place a state drawn from a different frame origin on the instance frame', async t => {
  const { home, source } = await paddedFixture(t);
  const spec = await xdTools.get_specs.call(home, { source, node: 'hover-rect' });
  assert.ok('layer' in spec);
  // Instance at x=210 padded by -210; the hover state has no padding: 210 - 210 + 245, not 210 + 245.
  assert.deepEqual(spec.layer?.geometry, { x: 245, y: 7, width: 20, height: 10, rotation: 0 });
  assert.match(spec.css ?? '', /left: 245px;\ntop: 7px;/);
  const background = await xdTools.get_specs.call(home, { source, node: 'hover-bg' });
  assert.ok('layer' in background);
  assert.deepEqual(background.layer?.geometry, { x: 0, y: 0, width: 532, height: 35, rotation: 0 });
  // The default state keeps the instance's own frame.
  const base = await xdTools.get_specs.call(home, { source, node: 'base' });
  assert.ok('layer' in base);
  assert.deepEqual(base.layer?.geometry, { x: 210, y: 3, width: 112, height: 30, rotation: 0 });
});

test('XD preview draws a padded state from the instance frame and restores it on leave', browserTest, async t => {
  const { home, source } = await paddedFixture(t);
  const spec = await xdTools.get_specs.call(home, { source, node: 'hover-rect' });
  assert.ok('layer' in spec && spec.layer?.geometry);
  const { x, y, width, height } = spec.layer.geometry;
  const exported = await xdTools.export_xd.call(home, { source });
  await withPreview(exported.html, { reduceMotion: true }, async page => {
    assert.deepEqual(await page.evaluate(instanceOffset, pair), ['0px', '0px']);
    assertBox(await page.evaluate(designBox('[data-xd-id="base"] rect'), boxSchema), { x: 210, y: 3 });
    await page.move(await page.center(instanceSelector));
    await page.until(`${instanceState} === 'pad-hover'`);
    // Shift = linear matrix × (instance padding - state padding).
    assert.deepEqual(await page.evaluate(instanceOffset, pair), ['-210px', '-3px']);
    assertBox(await page.evaluate(designBox('[data-xd-id="hover-bg"] rect'), boxSchema), { x: 0, y: 0, width: 532, height: 35 });
    assertBox(await page.evaluate(designBox('[data-xd-id="hover-rect"] rect'), boxSchema), { x, y, width, height });
    assert.equal(await page.evaluate('document.getAnimations().length', z.number()), 0, 'reduced motion draws the state at once');
    await page.move({ x: 1, y: 1 });
    await page.until(`${instanceState} === 'pad'`);
    assert.deepEqual(await page.evaluate(instanceOffset, pair), ['0px', '0px']);
  });
});

test('XD preview rounds each corner of an image fill', browserTest, async t => {
  const { home, source } = await paddedFixture(t);
  const exported = await xdTools.export_xd.call(home, { source });
  await withPreview(exported.html, { reduceMotion: true }, async page => {
    const radius = z.tuple([z.string(), z.string()]);
    assert.deepEqual(await page.evaluate(`(()=>{const image=document.querySelector('[data-xd-id="photo"] img');return [image.style.borderRadius,getComputedStyle(image).borderRadius]})()`, radius),
      ['10px 0px 0px 10px', '10px 0px 0px 10px']);
  });
});

test('XD preview caps a rect corner radius at half the shorter side and keeps the corners round', browserTest, async t => {
  const { home, source } = await paddedFixture(t);
  const exported = await xdTools.export_xd.call(home, { source });
  await withPreview(exported.html, { reduceMotion: true }, async page => {
    const corners = z.tuple([z.string().nullable(), z.string().nullable()]);
    const read = (id: string) => `(()=>{const r=document.querySelector('[data-xd-id="${id}"] rect');return [r.getAttribute('rx'),r.getAttribute('ry')]})()`;
    assert.deepEqual(await page.evaluate(read('pill'), corners), ['7.5', '7.5']);
    assert.deepEqual(await page.evaluate(read('round'), corners), ['5', '5']);
  });
});

test('XD inspect switches a component to a listed state until the selection leaves it', browserTest, async t => {
  const { home, source } = await paddedFixture(t);
  const exported = await xdTools.export_xd.call(home, { source });
  const states = `[...document.querySelectorAll('#specs-states li')].map(li=>[li.textContent,li.querySelector('button')!==null,li.getAttribute('aria-current')])`;
  const listing = z.array(z.tuple([z.string(), z.boolean(), z.string().nullable()]));
  await withPreview(exported.html, {}, async page => {
    const pin = async () => {
      await page.click('[data-xd-id="base"] rect');
      await page.click('#specs-states li:nth-child(2) button');
      await page.until(`${instanceState} === 'pad-hover'`);
    };
    await page.click('#specs-toggle');
    await page.click('[data-xd-id="base"] rect');
    assert.deepEqual(await page.evaluate(states, listing), [['Default State', true, 'true'], ['Hover State', true, null]]);
    await pin();
    assert.equal(await page.evaluate('document.getAnimations().length', z.number()), 0, 'a chosen state is not animated');
    assert.deepEqual(await page.evaluate(states, listing), [['Default State', true, null], ['Hover State', true, 'true']]);
    // Inspect pins the state: the pointer passing over the component and leaving must not undo it.
    await page.move(await page.center('[data-xd-id="hover-bg"] rect'));
    await page.move({ x: 1, y: 1 });
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(await page.evaluate(instanceState, z.string()), 'pad-hover');
    await page.click('[data-xd-id="outside"] rect');
    await page.until(`${instanceState} === 'pad'`);
    // Closing Inspect restores it too.
    await pin();
    await page.click('#specs-close');
    await page.until(`${instanceState} === 'pad'`);
    assert.equal(await page.evaluate(`document.documentElement.hasAttribute('data-xd-inspect')`, z.boolean()), false);
    // A symbol whose instance has no states to switch to lists them as text.
    await page.click('#specs-toggle');
    await page.click('[data-xd-id="plain-rect"] rect');
    assert.deepEqual(await page.evaluate(states, listing), [['Default State', false, null], ['Alternate State', false, null]]);
    // A component inside a pinned state can be pinned too, and the outer one keeps its state.
    await pin();
    const innerState = `document.querySelector('[data-xd-id="inner"]').dataset.xdState`;
    await page.click('[data-xd-id="inner-rect"] rect');
    assert.deepEqual(await page.evaluate(states, listing), [['Default State', true, 'true'], ['On State', true, null]]);
    await page.click('#specs-states li:nth-child(2) button');
    await page.until(`${innerState} === 'inner-on'`);
    assert.equal(await page.evaluate(instanceState, z.string()), 'pad-hover');
    await page.click('[data-xd-id="outside"] rect');
    await page.until(`${instanceState} === 'pad'`);
  });
});

test('XD overlay is a checkbox on the preview that the other views switch off', browserTest, async t => {
  const { home, source } = await paddedFixture(t);
  const exported = await xdTools.export_xd.call(home, { source });
  const overlay = z.object({ checked: z.boolean(), disabled: z.boolean(), view: z.string() });
  const read = `(()=>{const o=document.querySelector('#overlay-toggle');return {checked:o.checked,disabled:o.disabled,view:document.querySelector('#canvas').dataset.view}})()`;
  await withPreview(exported.html, {}, async page => {
    assert.deepEqual(await page.evaluate(`({type:document.querySelector('#overlay-toggle').type,mode:document.querySelector('[data-mode=overlay]'),size:document.querySelector('.toolbar-size')})`,
      z.object({ type: z.string(), mode: z.null(), size: z.null() })), { type: 'checkbox', mode: null, size: null });
    assert.deepEqual(await page.evaluate(read, overlay), { checked: false, disabled: false, view: 'preview' });
    for (const [mode, view] of [['reference', 'reference'], ['split', 'split']]) {
      await page.click('#overlay-toggle');
      assert.deepEqual(await page.evaluate(read, overlay), { checked: true, disabled: false, view: 'overlay' });
      await page.click(`[data-mode=${mode}]`);
      assert.deepEqual(await page.evaluate(read, overlay), { checked: false, disabled: true, view });
      await page.click('[data-mode=preview]');
      assert.deepEqual(await page.evaluate(read, overlay), { checked: false, disabled: false, view: 'preview' });
    }
  });
});

test('XD preview keeps its tool and view in the URL hash and carries them to the next screen', browserTest, async t => {
  const { home, source, agc, prototype } = await fixture(t);
  const second = { ...prototype.manifest.artboards[0], id: 'second', name: 'Second' };
  prototype.manifest.artboards.push(second);
  agc.children.push({ id: second.id, type: 'artboard', artboard: { children: [] } });
  await Promise.all([
    writeFile(join(source, 'artboard.json'), JSON.stringify({ ...agc, artboards: { ...agc.artboards, second: second.bounds } })),
    writeFile(join(source, 'prototype.json'), JSON.stringify(prototype)),
    writeFile(join(source, 'reference.png'), pixel),
  ]);
  const output = await exportShare(home, await loadDesign(source), { fontAvailability: createFontAvailability({
    local: async () => new Set(), fetcher: async () => new Response(null, { status: 400 }) }) });
  const [first, next] = output.screens.map(screen => screen.html);
  const hash = z.string();
  await withPreview(first, { hash: '#tool=inspect&view=split' }, async page => {
    assert.equal(await page.evaluate(`document.documentElement.hasAttribute('data-xd-inspect') && document.querySelector('#canvas').dataset.view`, z.string()), 'split');
    assert.equal(await page.evaluate('location.hash', hash), '#tool=inspect&view=split');
    const entries = await page.evaluate('history.length', z.number());
    await page.click('#palette-toggle');
    await page.until(`location.hash === '#tool=colors&view=split'`);
    await page.click('#preview-tool');
    await page.until(`location.hash === '#view=split'`);
    await page.click('[data-mode=preview]');
    await page.until(`location.hash === '' && !location.href.includes('#')`);
    assert.equal(await page.evaluate('history.length', z.number()), entries, 'the hash is replaced, not pushed');
    const hrefs = z.array(z.string());
    assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.screen-switch a')].map(a=>a.getAttribute('href')).filter(href=>href.includes('#'))`, hrefs), []);
    await page.click('#specs-toggle');
    await page.until(`location.hash === '#tool=inspect'`);
    // Look at the link as the click starts navigating, then let the next click really navigate.
    await page.evaluate(`(()=>{window.followed=[];window.hold=e=>{window.followed.push(e.target.closest('a').getAttribute('href'));e.preventDefault()};document.addEventListener('click',window.hold);return null})()`, z.null());
    await page.click('.screen-switch a[rel=next]');
    assert.deepEqual(await page.evaluate('window.followed', hrefs), [`screen-second.html#tool=inspect`]);
    await page.until(`document.querySelector('.screen-switch a[rel=next]').getAttribute('href') === 'screen-second.html'`);
    await page.evaluate(`(()=>{document.removeEventListener('click',window.hold);return null})()`, z.null());
    await page.click('.screen-switch a[rel=next]');
    await page.until(`location.pathname.endsWith('screen-second.html') && document.documentElement.hasAttribute('data-xd-inspect')`);
    assert.equal(await page.evaluate('location.hash', hash), '#tool=inspect');
  });
  assert.match(next, /screen-second\.html$/);
  await withPreview(first, { hash: '#view=overlay' }, async page => {
    assert.deepEqual(await page.evaluate(`({checked:document.querySelector('#overlay-toggle').checked,view:document.querySelector('#canvas').dataset.view})`,
      z.object({ checked: z.boolean(), view: z.string() })), { checked: true, view: 'overlay' });
  });
});

test('XD auto-animate dissolves layers that leave or change paint and keeps the instance frame still', browserTest, async t => {
  const { home, source } = await paddedFixture(t);
  const exported = await xdTools.export_xd.call(home, { source });
  const inert = z.object({ name: z.string(), ariaHidden: z.string().nullable(), id: z.string().optional(), pointerEvents: z.string(),
    transform: z.string(), opacity: z.array(z.string().optional()) });
  const snapshot = z.object({ state: z.string(), inert: z.array(inert), instanceProperties: z.array(z.string()), paint: z.array(z.string().optional()) });
  await withPreview(exported.html, {}, async page => {
    await page.move(await page.center(instanceSelector));
    // The animations run for a second; freeze them at once so the checks do not race the clock.
    const hovered = await page.evaluate(`(()=>{
      document.getAnimations().forEach(a=>a.pause());
      const instance=document.querySelector('${instanceSelector}'), keys=a=>a.effect.getKeyframes();
      return {
        state:instance.dataset.xdState,
        inert:[...document.querySelectorAll('#artboard [inert]')].map(e=>({name:e.dataset.xdName,ariaHidden:e.getAttribute('aria-hidden'),id:e.dataset.xdId,
          pointerEvents:e.style.pointerEvents,transform:e.style.transform,opacity:e.getAnimations().flatMap(a=>keys(a).map(k=>k.opacity))})),
        instanceProperties:instance.getAnimations().flatMap(a=>keys(a).flatMap(k=>Object.keys(k))).filter(k=>!['offset','easing','composite','computedOffset'].includes(k)),
        paint:document.querySelector('[data-xd-id="paint"]').getAnimations().flatMap(a=>keys(a).map(k=>k.transform))
      }})()`, snapshot);
    assert.equal(hovered.state, 'pad-hover');
    // Base and Gone leave the state; Paint changes from a gradient to a solid fill, which cannot interpolate.
    assert.deepEqual(hovered.inert.map(layer => layer.name).sort(), ['Base', 'Gone', 'Paint']);
    for (const layer of hovered.inert) {
      assert.equal(layer.ariaHidden, 'true');
      assert.equal(layer.id, undefined, 'the copy no longer answers to the layer ID');
      assert.equal(layer.pointerEvents, 'none');
      assert.deepEqual(layer.opacity, ['1', '0']);
    }
    // The previous state was drawn from the instance origin; the new frame moved by (-210, -3), so the copy moves back.
    assert.match(hovered.inert.find(layer => layer.name === 'Paint')?.transform ?? '', /^translate\(210px, 3px\) /);
    assert.deepEqual(hovered.instanceProperties, [], 'the instance frame jumps instead of animating left, top, width or height');
    // A layer that stays keeps its place on screen: it starts where it was and ends where the new state puts it.
    assert.deepEqual(hovered.paint, ['matrix(1, 0, 0, 1, 220, 7)', 'matrix(1, 0, 0, 1, 300, 7)']);
    const finished = await page.evaluate(`(async()=>{const all=document.getAnimations();all.forEach(a=>a.finish());await Promise.all(all.map(a=>a.finished));
      await new Promise(resolve=>setTimeout(resolve,50));return {inert:document.querySelectorAll('#artboard [inert]').length,state:${instanceState}}})()`,
    z.object({ inert: z.number(), state: z.string() }));
    assert.deepEqual(finished, { inert: 0, state: 'pad-hover' });
  });
});
