import { lstat, mkdtemp, open, readdir, rename, rm, rmdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { checkedExport, checkedExportFile, checkedExportRoot, lastReuseMarker } from './export.ts';

const savedId = z.string().regex(/^xd-[a-zA-Z0-9]{6}$/);
export const savedPreviewInput = z.object({ id: savedId });
export const openPreviewInput = savedPreviewInput.extend({ target: z.enum(['orca', 'system']) }).strict();
export type OpenPreviewInput = z.input<typeof openPreviewInput>;
export const removePreviewsInput = z.strictObject({ ids: z.array(savedId).min(1), confirmed: z.literal(true) });
export type RemovePreviewsInput = z.input<typeof removePreviewsInput>;

async function checkedPreviewPage(directory: string, page: string): Promise<string> {
  const expected = join(directory, page);
  if (!(await lstat(expected)).isFile()) throw Error('The saved preview page is invalid.');
  const html = await checkedExportFile(directory, page);
  if (html !== expected) throw Error('The saved preview page is invalid.');
  return html;
}

async function legacyGalleryName(html: string): Promise<string | undefined> {
  // Older gallery manifests did not store the name, but their HTML title did.
  const file = await open(html, 'r');
  try {
    const header = Buffer.alloc(4096);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    const title = /<title>([^<]+) · XD Preview<\/title>/.exec(header.toString('utf8', 0, bytesRead))?.[1];
    return title?.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  } finally {
    await file.close();
  }
}

export async function savedPreview(home: string, id: string) {
  const nameOnDisk = savedId.parse(id);
  const candidate = join(await checkedExportRoot(home), nameOnDisk);
  const info = await lstat(candidate);
  if (!info.isDirectory()) throw Error('The saved preview folder is invalid.');
  const { directory, manifest } = await checkedExport(home, candidate);
  if (directory !== candidate) throw Error('The saved preview folder is invalid.');
  const html = await checkedPreviewPage(directory, 'index.html');
  if (manifest.version === 2) {
    for (const { page } of manifest.screens) await checkedPreviewPage(directory, page);
  }
  const boundsName = manifest.version === 1 ? manifest.artboard.bounds.name : undefined;
  const name = manifest.version === 1
    ? manifest.artboard.name || (typeof boundsName === 'string' && boundsName) || 'Untitled screen'
    : manifest.name || await legacyGalleryName(html) || manifest.screens[0].name || 'Untitled share';
  const screenCount = manifest.version === 1 ? 1 : manifest.screens.length;
  const marker = await lstat(join(directory, lastReuseMarker)).catch(() => undefined);
  return { directory, html, manifest, entry: { id, name, screenCount, savedAt: info.birthtimeMs },
    lastReusedAt: marker?.isFile() ? marker.mtimeMs : undefined };
}

export type SavedPreview = Awaited<ReturnType<typeof savedPreview>>['entry'];

export async function listSavedPreviews(home: string): Promise<SavedPreview[]> {
  const root = await checkedExportRoot(home).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  });
  if (!root) return [];
  const folders = await readdir(root, { withFileTypes: true });
  const previews: Pick<Awaited<ReturnType<typeof savedPreview>>, 'entry' | 'lastReusedAt'>[] = [];
  for (const folder of folders) {
    if (!folder.isDirectory() || !savedId.safeParse(folder.name).success) continue;
    try {
      const { entry, lastReusedAt } = await savedPreview(home, folder.name);
      previews.push({ entry, lastReusedAt });
    } catch {
      // An export that has not finished writing its index and manifest is not ready.
    }
  }
  return previews.sort((a, b) => (b.lastReusedAt ?? b.entry.savedAt) - (a.lastReusedAt ?? a.entry.savedAt)
    || Number(b.lastReusedAt !== undefined) - Number(a.lastReusedAt !== undefined) || b.entry.savedAt - a.entry.savedAt
    || a.entry.id.localeCompare(b.entry.id)).map(preview => preview.entry);
}

const maxThumbnailBytes = 2 * 1024 * 1024;
const maxThumbnailChars = Math.ceil(maxThumbnailBytes / 3) * 4;
const maxPreviewScan = 32 * 1024 * 1024;

export async function savedThumbnail(home: string, id: string): Promise<string | null> {
  const { directory, html, manifest } = await savedPreview(home, id);
  const relativeThumbnail = manifest.version === 2 && manifest.screens.find(screen => screen.thumbnail)?.thumbnail;
  if (relativeThumbnail) {
    try {
      const path = await checkedExportFile(directory, relativeThumbnail);
      if (!(await lstat(path)).isFile()) return null;
      const file = await open(path, 'r');
      try {
        const image = Buffer.alloc(maxThumbnailBytes + 1);
        const { bytesRead } = await file.read(image, 0, image.length, 0);
        const ext = relativeThumbnail.slice(relativeThumbnail.lastIndexOf('.') + 1);
        return bytesRead > 0 && bytesRead <= maxThumbnailBytes
          ? `data:image/${ext === 'jpg' ? 'jpeg' : ext};base64,${image.toString('base64', 0, bytesRead)}` : null;
      } finally {
        await file.close();
      }
    } catch {
      return null;
    }
  }
  if (manifest.version === 2) return null;

  // Single-screen exports store the Adobe thumbnail inline in the generated preview.
  let tail = '';
  let imageHeader = '';
  let encoded = '';
  for await (const chunk of createReadStream(html, { encoding: 'utf8', end: maxPreviewScan - 1 })) {
    let source = tail + chunk;
    if (!imageHeader) {
      const match = /"reference":"(data:image\/(?:png|jpeg|gif|webp);base64,)/.exec(source);
      if (!match) {
        tail = source.slice(-64);
        continue;
      }
      imageHeader = match[1];
      source = source.slice(match.index + match[0].length);
      tail = '';
    }
    const end = source.indexOf('"');
    encoded += end < 0 ? source : source.slice(0, end);
    if (encoded.length > maxThumbnailChars) return null;
    if (end >= 0) return /^[A-Za-z0-9+/]+={0,2}$/.test(encoded) ? imageHeader + encoded : null;
  }
  return null;
}

export async function removeSavedPreview(home: string, id: string): Promise<{ filesRemaining: boolean }> {
  const { directory } = await savedPreview(home, id);
  const staging = await mkdtemp(join(dirname(directory), '.deleted-'));
  try {
    await rename(directory, join(staging, id));
  } catch (error) {
    await rmdir(staging).catch(() => {});
    throw error;
  }
  try {
    await rm(staging, { recursive: true, maxRetries: 2 });
    return { filesRemaining: false };
  } catch {
    return { filesRemaining: true };
  }
}
