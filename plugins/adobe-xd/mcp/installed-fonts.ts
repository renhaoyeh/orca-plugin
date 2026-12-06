import { open, readdir, type FileHandle } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

function fontDirectories() {
  const home = homedir();
  if (process.platform === 'win32') return [
    join(process.env.WINDIR || 'C:\\Windows', 'Fonts'),
    join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Microsoft', 'Windows', 'Fonts'),
  ];
  if (process.platform === 'darwin') return [
    '/System/Library/Fonts', '/Library/Fonts', '/Network/Library/Fonts', join(home, 'Library', 'Fonts'),
  ];
  const dataHome = process.env.XDG_DATA_HOME;
  const dataDirs = (process.env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(delimiter);
  return [join(home, '.fonts'), ...[dataHome && isAbsolute(dataHome) ? dataHome : join(home, '.local', 'share'),
    ...dataDirs.filter(isAbsolute)].map(directory => join(directory, 'fonts'))];
}

async function readAt(file: FileHandle, offset: number, size: number) {
  const buffer = Buffer.alloc(size);
  const { bytesRead } = await file.read(buffer, 0, size, offset);
  return bytesRead === size ? buffer : undefined;
}

const unicode = new TextDecoder('utf-16be');
const macRoman = new TextDecoder('macintosh');
function readNames(table: Buffer): string[] {
  if (table.length < 6) return [];
  const count = table.readUInt16BE(2), strings = table.readUInt16BE(4);
  if (6 + count * 12 > strings || strings > table.length) return [];
  const family: string[] = [], face: string[] = [];
  let regular = false;
  for (let i = 6; i < 6 + count * 12; i += 12) {
    const platform = table.readUInt16BE(i), encoding = table.readUInt16BE(i + 2), id = table.readUInt16BE(i + 6);
    if (id !== 1 && id !== 2 && id !== 4 && id !== 6 && id !== 16 && id !== 17) continue;
    const decoder = platform === 0 || platform === 3 ? unicode : platform === 1 && encoding === 0 ? macRoman : undefined;
    const start = strings + table.readUInt16BE(i + 10), end = start + table.readUInt16BE(i + 8);
    if (!decoder || end > table.length) continue;
    const name = decoder.decode(table.subarray(start, end)).trim();
    if (!name) continue;
    if (id === 1 || id === 16) family.push(name);
    else if (id === 4 || id === 6) face.push(name);
    else if (/^(regular|normal|roman|book)$/i.test(name)) regular = true;
  }
  return regular ? [...face, ...family] : face;
}

async function readFace(file: FileHandle, offset: number) {
  const header = await readAt(file, offset, 12);
  if (!header) return [];
  const directory = await readAt(file, offset + 12, 16 * header.readUInt16BE(4));
  if (!directory) return [];
  for (let i = 0; i < directory.length; i += 16) {
    if (directory.toString('ascii', i, i + 4) !== 'name') continue;
    const size = directory.readUInt32BE(i + 12);
    if (size > 2 * 1024 * 1024) return [];
    const names = await readAt(file, directory.readUInt32BE(i + 8), size);
    return names ? readNames(names) : [];
  }
  return [];
}

async function readFont(path: string) {
  const file = await open(path, 'r');
  try {
    const header = await readAt(file, 0, 12);
    if (!header) return [];
    if (header.toString('ascii', 0, 4) !== 'ttcf') return await readFace(file, 0);
    const count = header.readUInt32BE(8);
    if (count > 256) return [];
    const offsets = await readAt(file, 12, count * 4);
    if (!offsets) return [];
    const names: string[] = [];
    for (let i = 0; i < offsets.length; i += 4) names.push(...await readFace(file, offsets.readUInt32BE(i)));
    return names;
  } finally {
    await file.close();
  }
}

export async function scanInstalledFonts(directories: string[] = fontDirectories()) {
  const names = new Set<string>();
  async function scan(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await scan(path);
      else if ((entry.isFile() || entry.isSymbolicLink()) && /\.(ttf|otf|ttc|otc)$/i.test(entry.name)) {
        for (const name of await readFont(path).catch(() => [])) names.add(name.toLowerCase());
      }
    }
  }
  for (const directory of new Set(directories.filter(isAbsolute))) await scan(directory);
  return names;
}
