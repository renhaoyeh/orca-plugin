import { execFile } from 'node:child_process'
import { realpath, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { promisify } from 'node:util'
import { record } from './json.ts'

const run = promisify(execFile)
const control = /[\u0000-\u001f\u007f-\u009f]/
const drive = /^[A-Za-z]:[\\/]/
const network = /^[\\/]{2}/
const dotRelative = /^\.{1,2}([\\/]|$)/
const executable = /\.(?:ade|adp|alias|app|application|appref-ms|aps|bas|bat|bin|bundle|chm|cmd|com|command|cpl|desktop|diagcab|dll|dmg|exe|fxp|gadget|hta|inetloc|inf|ins|isp|jar|js|jse|ksh|library-ms|lnk|msc|msh[12]?(?:xml)?|msi|msix(?:bundle)?|msp|mst|ocx|osx|pif|pkg|pl|ps1|ps[12]xml|psc[12]|py[wz]?|rb|reg|scf|scr|sct|search-ms|searchconnector-ms|service|settingcontent-ms|sh|shb|shs|sys|terminal|url|vb[es]?|vxd|website|webloc|workflow|ws[cfh]?|xll|zsh)$/i
const windowsReserved = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i

type OpenTarget = { kind: 'path'; path: string } | { kind: 'smb'; url: string }
type DesktopPlatform = 'win32' | 'darwin'

function invalidPath(): never {
  throw Error('Enter a supported absolute path or a dot-relative workspace path.')
}

function rejectLaunchTarget(): never {
  throw Error('Executable files, shortcuts and apps cannot be opened from an issue.')
}

function checkParts(parts: string[], windows: boolean) {
  for (const part of parts) {
    if (control.test(part)) invalidPath()
    if (windows && part !== '.' && part !== '..' &&
      (/[<>:"|?*]/.test(part) || /[ .]$/.test(part) || windowsReserved.test(part))) invalidPath()
    if (executable.test(part)) rejectLaunchTarget()
  }
}

function networkTarget(path: string, platform: DesktopPlatform): OpenTarget {
  const [host, share, ...parts] = path.slice(2).replace(/\\/g, '/').split('/')
  if (!host || !/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.?$/.test(host) ||
    !share || share === '.' || share === '..' || /^(?:pipe|mailslot|ipc\$)$/i.test(share)) invalidPath()
  checkParts([share, ...parts], true)
  const unc = win32.normalize(['', '', host, share, ...parts].join('\\'))
  if (platform === 'win32') return { kind: 'path', path: unc }
  const segments = unc.slice(2).split('\\').slice(1)
  return { kind: 'smb', url: 'smb://' + host + '/' + segments.map(encodeURIComponent).join('/') }
}

function decodeUriPath(value: string): string {
  const match = /^(file|smb):\/\/([^/]*)(\/[^?#]*)$/i.exec(value)
  if (!match || /[\\?#]/.test(match[2]) || match[3].includes('\\')) invalidPath()
  const [, scheme, host, pathname] = match
  const decoded = pathname.split('/').map(part => {
    let segment: string
    try {
      segment = decodeURIComponent(part)
    } catch {
      invalidPath()
    }
    if (/[\\/]/.test(segment) || control.test(segment)) invalidPath()
    return segment
  }).join('/')
  if (scheme.toLowerCase() === 'smb') {
    if (!host) invalidPath()
    return '//' + host + decoded
  }
  if (decoded.startsWith('//')) invalidPath()
  if (host && host.toLowerCase() !== 'localhost') return '//' + host + decoded
  return drive.test(decoded.slice(1)) ? decoded.slice(1) : decoded
}

export async function resolveOpenTarget(
  { value, platform, workspacePath }: {
    value: string
    platform: DesktopPlatform
    workspacePath: () => Promise<string | undefined>
  },
): Promise<OpenTarget> {
  if (!value || control.test(value)) invalidPath()
  const path = !drive.test(value) && /^[a-z][a-z\d+.-]*:/i.test(value) ? decodeUriPath(value) : value
  if (network.test(path)) return networkTarget(path, platform)
  const windows = platform === 'win32'
  const paths = windows ? win32 : posix
  if (dotRelative.test(path)) {
    const relative = windows || /^\.{1,2}\\/.test(path) ? path.replace(/\\/g, '/') : path
    checkParts(relative.split('/'), windows)
    const workspace = await workspacePath()
    if (!workspace || (windows ? !drive.test(workspace) && !network.test(workspace) : !posix.isAbsolute(workspace))) {
      throw Error('Focus a local workspace before opening a relative path.')
    }
    return resolveOpenTarget({ value: paths.resolve(workspace, relative), platform, workspacePath })
  }
  if (windows ? !drive.test(path) : !posix.isAbsolute(path)) invalidPath()
  checkParts(windows ? path.slice(2).split(/[\\/]/) : path.split('/'), windows)
  return { kind: 'path', path: paths.normalize(path) }
}

export async function openLocalPath(
  { input, workspacePath, signal }: {
    input: unknown
    workspacePath: () => Promise<string | undefined>
    signal: AbortSignal
  },
): Promise<{ opened: true }> {
  const { path } = record(input)
  if (typeof path !== 'string') invalidPath()
  const platform = process.platform
  if (platform !== 'win32' && platform !== 'darwin') throw Error('Opening local paths is supported on Windows and macOS.')
  signal.throwIfAborted()
  const target = await resolveOpenTarget({ value: path, platform, workspacePath })
  if (target.kind === 'smb') {
    await run('/usr/bin/open', [target.url], { signal })
    return { opened: true }
  }

  const physicalPath = await realpath(target.path)
  const physical = await resolveOpenTarget({ value: physicalPath, platform, workspacePath })
  if (physical.kind !== 'path') invalidPath()
  const info = await stat(physical.path)
  if (!info.isDirectory() && (!info.isFile() || (platform === 'darwin' && (info.mode & 0o111)))) {
    throw Error('Only directories and non-executable files can be opened from an issue.')
  }

  if (platform === 'win32') {
    const powershell = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    await run(powershell, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
      '$ErrorActionPreference = "Stop"; Invoke-Item -LiteralPath $env:ORCA_ISSUE_LOCAL_PATH',
    ], { env: { ...process.env, ORCA_ISSUE_LOCAL_PATH: physical.path }, signal, windowsHide: true })
  } else {
    if (info.isFile()) {
      const { stdout: attributes } = await run('/usr/bin/xattr', [physical.path], { signal })
      if (attributes.split('\n').includes('com.apple.FinderInfo')) {
        const { stdout: hex } = await run('/usr/bin/xattr', ['-px', 'com.apple.FinderInfo', physical.path], { signal })
        const finderInfo = Buffer.from(hex.replace(/\s/g, ''), 'hex')
        // Finder stores the file type at byte 0 and kIsAlias in the flags at byte 8.
        if (finderInfo.length !== 32 || finderInfo.toString('ascii', 0, 4) === 'APPL' ||
          finderInfo.readUInt16BE(8) & 0x8000) rejectLaunchTarget()
      }
    }
    await run('/usr/bin/open', [physical.path], { signal })
  }
  return { opened: true }
}
