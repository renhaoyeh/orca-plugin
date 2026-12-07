import { rm, mkdir, rename, access, copyFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { join } from 'node:path';
const root = import.meta.dirname;
const pluginRoot = join(root, '..');
const stage = join(root, '.dist-stage'), live = join(root, 'dist'), backup = join(root, '.dist-backup');
function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}
try { await access(live); } catch { try { await rename(backup, live); } catch (error) { if (!isMissing(error)) throw error; } }
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
try {
  await build({ entryPoints: [join(root, 'render.ts')], outfile: join(stage, 'render.js'), bundle: true, platform: 'browser', format: 'iife', target: ['chrome100'], legalComments: 'none' });
  const entries = [join(root, 'server.ts')];
  if (process.argv.includes('--test')) entries.push(join(root, 'xd-mcp.fixture.ts'));
  await build({ entryPoints: entries, outdir: stage, outExtension: { '.js': '.cjs' }, bundle: true,
    platform: 'node', format: 'cjs', target: 'node22', define: { 'import.meta.dirname': '__dirname' }, legalComments: 'inline' });
  await build({ entryPoints: [join(pluginRoot, 'src', 'worker.ts')], outfile: join(stage, 'worker.mjs'),
    bundle: true, platform: 'node', format: 'esm', target: 'node22', legalComments: 'inline' });
  const plugin = join(stage, 'orca-plugin');
  await mkdir(join(plugin, 'assets'), { recursive: true });
  await mkdir(join(plugin, 'src'), { recursive: true });
  await mkdir(join(plugin, 'mcp', 'dist'), { recursive: true });
  await Promise.all([
    copyFile(join(pluginRoot, 'orca-plugin.json'), join(plugin, 'orca-plugin.json')),
    copyFile(join(pluginRoot, 'assets', 'adobe-xd.png'), join(plugin, 'assets', 'adobe-xd.png')),
    ...['panel.html', 'editor.html', 'panel.css', 'panel.ts', 'preview-library.ts', 'selection.ts', 'popup-menu.ts'].map(file =>
      copyFile(join(pluginRoot, 'src', file), join(plugin, 'src', file))),
    copyFile(join(stage, 'worker.mjs'), join(plugin, 'mcp', 'dist', 'worker.mjs')),
    copyFile(join(stage, 'render.js'), join(plugin, 'mcp', 'dist', 'render.js')),
  ]);
  let hadLive = false;
  try { await rename(live, backup); hadLive = true; } catch (error) { if (!isMissing(error)) throw error; }
  try { await rename(stage, live); }
  catch (error) { if (hadLive) await rename(backup, live); throw error; }
  await rm(backup, { recursive: true, force: true });
} catch (error) {
  await rm(stage, { recursive: true, force: true });
  throw error;
}
