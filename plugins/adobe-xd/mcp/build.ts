import { rm, mkdir, rename, access } from 'node:fs/promises';
import { build } from 'esbuild';
import { join } from 'node:path';
const root = import.meta.dirname;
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
  if (process.argv.includes('--test')) entries.push(join(root, 'xd-mcp.test.ts'));
  await build({ entryPoints: entries, outdir: stage, outExtension: { '.js': '.cjs' }, bundle: true,
    platform: 'node', format: 'cjs', target: 'node22', define: { 'import.meta.dirname': '__dirname' }, legalComments: 'inline' });
  let hadLive = false;
  try { await rename(live, backup); hadLive = true; } catch (error) { if (!isMissing(error)) throw error; }
  try { await rename(stage, live); }
  catch (error) { if (hadLive) await rename(backup, live); throw error; }
  await rm(backup, { recursive: true, force: true });
} catch (error) {
  await rm(stage, { recursive: true, force: true });
  throw error;
}
