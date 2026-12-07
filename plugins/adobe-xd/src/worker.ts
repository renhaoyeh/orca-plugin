import { execFile } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { OrcaWorkerApi } from 'orca/worker';
import { exportFromSource } from '../mcp/export.ts';
import { defaultExportHome } from '../mcp/export-home.ts';
import { startMcpBridge } from '../mcp/bridge.ts';
import { parseShareUrl } from '../mcp/source.ts';
import { listSavedPreviews, openPreviewInput, removePreviewsInput, removeSavedPreview, savedPreview, savedPreviewInput, savedThumbnail } from '../mcp/saved-previews.ts';
import type { PreviewStatus } from './protocol.ts';

const execute = promisify(execFile);
const invalidUrl = 'Paste a public https://xd.adobe.com/view/ link.';

// Resolve the HTTPS handler, since the local HTML file association may be an editor.
async function openSystemBrowser(url: string, options: { signal: AbortSignal; timeout: number; windowsHide: boolean }) {
  if (process.platform === 'win32') {
    const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const query = [
      '$ErrorActionPreference = "Stop"',
      '$key = "HKCU:\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice"',
      '$id = Get-ItemPropertyValue -LiteralPath $key -Name ProgId',
      '$command = (Get-Item -LiteralPath ("Registry::HKEY_CLASSES_ROOT\\" + $id + "\\shell\\open\\command")).GetValue("")',
      '$command',
    ].join('; ');
    const { stdout } = await execute(powershell, ['-NoProfile', '-NonInteractive', '-Command', query], options);
    const executable = /^(?:"([^"\r\n]+\.exe)"|([^"\r\n]+?\.exe)(?=\s|$))/i.exec(stdout.trim());
    const path = executable?.[1] || executable?.[2];
    if (!path || !isAbsolute(path)) throw Error('No system browser executable found.');
    await execute(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      'Start-Process -FilePath $env:ORCA_XD_BROWSER -ArgumentList $env:ORCA_XD_URL -ErrorAction Stop'],
    { ...options, env: { ...process.env, ORCA_XD_BROWSER: path, ORCA_XD_URL: url } });
  } else if (process.platform === 'darwin') {
    const { stdout } = await execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e',
      'ObjC.import("AppKit"); ObjC.unwrap($.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("https://example.com")).path)'], options);
    const path = stdout.trim();
    if (!isAbsolute(path)) throw Error('No system browser application found.');
    await execute('/usr/bin/open', ['-a', path, url], options);
  } else {
    const { stdout } = await execute('xdg-settings', ['get', 'default-web-browser'], options);
    const desktop = stdout.trim();
    if (!/^[\w.-]+\.desktop$/.test(desktop) || desktop.startsWith('-')) throw Error('No system browser application found.');
    try {
      await execute('gtk-launch', [desktop, url], options);
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
      const dataHome = process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
      const dataDirs = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':');
      const launcher = [dataHome, ...dataDirs].filter(dir => isAbsolute(dir))
        .map(dir => join(dir, 'applications', desktop)).find(file => existsSync(file));
      if (!launcher) throw Error('The system browser desktop entry is missing.');
      await execute('gio', ['launch', launcher, url], options);
    }
  }
}

function shareSource(input: unknown): string {
  if (!input || typeof input !== 'object' || !('url' in input) || typeof input.url !== 'string' || input.url.length > 2000) {
    throw Error(invalidUrl);
  }
  const url = URL.parse(input.url.trim());
  if (url?.origin !== 'https://xd.adobe.com' || url.username || url.password) throw Error(invalidUrl);
  url.search = '';
  url.hash = '';
  url.pathname = url.pathname.replace(/\/(?:specs|variables)\/?$/i, '/');
  if (!parseShareUrl(url.href)) throw Error(invalidUrl);
  return url.href;
}

function localCli(): string {
  if (process.env.ORCA_CLI_COMMAND) return process.env.ORCA_CLI_COMMAND;
  if (process.platform === 'darwin') {
    // GUI workers can have no Orca on PATH. Prefer their own app bundle when recognizable.
    const contents = /^(.*\.app\/Contents)\/(?:MacOS\/Orca|Helpers\/Orca Agents\.app\/Contents\/MacOS\/Orca Agents)$/.exec(process.execPath)?.[1]
    for (const base of [contents, '/Applications/Orca.app/Contents', join(homedir(), 'Applications', 'Orca.app', 'Contents')]) {
      if (!base) continue
      const cli = join(base, 'Resources', 'bin', 'orca')
      try { accessSync(cli, constants.X_OK); return cli } catch {}
    }
  }
  if (process.platform !== 'win32') return process.platform === 'linux' ? 'orca-ide' : 'orca';
  const installed = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'),
    'Programs', 'orca', 'resources', 'bin', 'orca.exe');
  return existsSync(installed) ? installed : 'orca.exe';
}

let closeBridge: (() => Promise<void>) | undefined;

export default async function activate(orca: OrcaWorkerApi) {
  const home = defaultExportHome();
  // Starting an agent starts the worker even when the sidebar has not been opened.
  orca.hooks.on('agent.launch.before', (event, next) => next(event));
  let state: PreviewStatus = { phase: 'idle' };

  async function exportPreview(source: string) {
    try {
      const result = await exportFromSource(home, { source });
      state = {
        phase: 'ready', id: basename(result.directory), screenCount: result.screens.length,
        warningCount: result.warnings.length, reused: result.reused,
      };
      orca.panels.post('xd.historyChanged', null);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Adobe XD export failed.';
      state = { phase: 'failed', message: message.replace(/https?:\/\/\S+/g, '[Adobe URL]') };
    }
  }

  orca.panels.handle('xd.status', () => state);
  async function openEditor(workspaceId?: string, signal?: AbortSignal) {
    const targetId = workspaceId ?? (await orca.host.call('workspace.readContext', {}))?.workspaceId;
    if (!targetId) throw Error('Open a local workspace before opening this in the editor.');
    const { workspaces } = await orca.host.call('workspace.list', {});
    const workspace = workspaces.find(row => row.id === targetId);
    if (!workspace || (workspace.hostId && workspace.hostId !== 'local')
      || !isAbsolute(workspace.path) || /^[\\/]{2}wsl(?:\.localhost|\$)[\\/]/i.test(workspace.path)) {
      throw Error('Open a local workspace before opening this in the editor.');
    }
    const directory = join(workspace.path, '.orca');
    await mkdir(directory).catch(error => {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
    });
    if (!(await lstat(directory)).isDirectory()) throw Error('The workspace .orca path must be a directory.');
    const homeFile = '.orca/Adobe XD';
    const legacyFile = '.orca/Adobe XD.adobe-xd-view';
    const content = '{}\n';
    let file = homeFile;
    for (;;) {
      const launcher = join(workspace.path, file);
      try {
        await writeFile(launcher, content, { flag: 'wx' });
        break;
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
        const entry = await lstat(launcher);
        if (entry.isFile()) {
          if (file === legacyFile || entry.size === 0) break;
          if (entry.size === Buffer.byteLength(content) && await readFile(launcher, 'utf8') === content) break;
        }
        if (file === legacyFile) throw Error('The editor launcher must be a regular file.');
        file = legacyFile;
      }
    }
    signal?.throwIfAborted();
    return orca.host.call('editor.open', { workspaceId: workspace.id, path: file });
  }
  orca.panels.handle('view.openEditor', (_input, { signal }) => openEditor(undefined, signal));
  orca.commands.register('preview.open-in-editor', async input => {
    if (input == null) {
      await openEditor();
      return;
    }
    if (typeof input !== 'object' || !('workspaceId' in input) || typeof input.workspaceId !== 'string') {
      throw Error('No workspace was selected for opening the editor.');
    }
    await openEditor(input.workspaceId);
  });
  orca.panels.handle('xd.history', () => listSavedPreviews(home));
  orca.panels.handle('xd.thumbnail', input => savedThumbnail(home, savedPreviewInput.parse(input).id));
  orca.panels.handle('xd.remove', async (input, { signal }) => {
    const { ids } = removePreviewsInput.parse(input);
    const failedIds: string[] = [];
    let filesRemainingCount = 0;
    let changed = false;
    try {
      for (const id of new Set(ids)) {
        signal.throwIfAborted();
        try {
          const { filesRemaining } = await removeSavedPreview(home, id);
          changed = true;
          if (filesRemaining) filesRemainingCount++;
          if (state.phase === 'ready' && state.id === id) state = { phase: 'idle' };
        } catch {
          failedIds.push(id);
        }
      }
    } finally {
      if (changed) orca.panels.post('xd.historyChanged', null);
    }
    return { entries: await listSavedPreviews(home), failedIds, filesRemainingCount };
  });
  orca.panels.handle('xd.start', (input) => {
    if (state.phase === 'running') return state;
    const source = shareSource(input);
    state = { phase: 'running' };
    void exportPreview(source);
    return state;
  });
  orca.panels.handle('xd.open', async (input, { signal }) => {
    const { id, target } = openPreviewInput.parse(input);
    const { html } = await savedPreview(home, id);
    const options = { signal, timeout: 15_000, windowsHide: true };
    if (target === 'system') {
      try {
        await openSystemBrowser(pathToFileURL(html).href, options);
      } catch {
        throw Error('Could not open the preview in the system browser.');
      }
      return { opened: true } as const;
    }
    const env = { ...process.env };
    if (process.platform === 'win32' && !env.ORCA_USER_DATA_PATH) {
      env.ORCA_USER_DATA_PATH = join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'orca');
    }
    try {
      // Without a worktree selector Orca routes the tab to the focused local workspace.
      await execute(localCli(), ['tab', 'create', '--environment', 'local',
        '--url', pathToFileURL(html).href, '--focus', '--json'],
        { ...options, env });
    } catch {
      throw Error('Could not open the preview in Orca.');
    }
    return { opened: true } as const;
  });
  try {
    closeBridge = await startMcpBridge(home);
  } catch {
    orca.log('Adobe XD MCP bridge could not start. Reload the plugin to try again.');
  }
}

export async function deactivate() { await closeBridge?.(); }
