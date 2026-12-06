import { cssString, faceKey, localFamily } from './font-model.ts';
import type { FontFace, FontUsage } from './font-model.ts';

type FontSource = 'local' | 'google';
type FontWarning = { resource: string; error: string };

export function localFontCss(fonts: FontUsage[]): string {
  return fonts.map(font => {
    const sources = font.localNames.map(name => 'local(' + cssString(name) + ')').join(',');
    return '@font-face{font-family:' + cssString(localFamily(font)) + ';font-weight:' + font.weight
      + ';font-style:' + (font.italic ? 'italic' : 'normal') + ';src:' + sources + ';font-display:block}';
  }).join('\n');
}

export function googleFontUrl(font: FontFace): string | undefined {
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .-]*$/u.test(font.family)) return;
  const axis = font.italic ? ':ital,wght@1,' : ':wght@';
  const url = new URL('https://fonts.googleapis.com/css2');
  url.searchParams.set('family', font.family + axis + font.weight);
  url.searchParams.set('display', 'block');
  return url.href;
}

const Fallback = 'Arial,sans-serif';
export function previewFontFamily(font: FontFace, sources: ReadonlyMap<string, FontSource>): string {
  const source = sources.get(faceKey(font));
  if (!source) return Fallback;
  return cssString(source === 'local' ? localFamily(font) : font.family) + ',' + Fallback;
}

function loadStylesheet(url: string): Promise<HTMLLinkElement | undefined> {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = url;
  link.referrerPolicy = 'no-referrer';
  return new Promise(resolve => {
    const finish = (success: boolean) => {
      clearTimeout(timer);
      link.onload = link.onerror = null;
      if (!success) link.remove();
      resolve(success ? link : undefined);
    };
    const timer = window.setTimeout(() => finish(false), 6000);
    link.onload = () => finish(true);
    link.onerror = () => finish(false);
    document.head.append(link);
  });
}

async function loadFace(font: FontUsage, family: string): Promise<boolean> {
  const style = font.italic ? 'italic' : 'normal';
  const spec = style + ' ' + font.weight + ' 12px ' + cssString(family);
  let timer: number | undefined;
  try {
    const faces = await Promise.race([
      document.fonts.load(spec, font.sample.trim() || 'A'),
      new Promise<globalThis.FontFace[]>(resolve => {
        timer = window.setTimeout(() => resolve([]), 6000);
      }),
    ]);
    // FontFaceSet.check() can be true for an unregistered font using fallback.
    return faces.some(face => {
      const actualFamily = face.family.replace(/^['"]|['"]$/g, '');
      const [minimum, maximum = minimum] = face.weight.replace(/^normal$/, '400').replace(/^bold$/, '700').split(' ').map(Number);
      return face.status === 'loaded' && actualFamily.toLowerCase() === family.toLowerCase()
        && face.style === style && minimum <= font.weight && maximum >= font.weight;
    });
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadPreviewFonts(fonts: FontUsage[]): Promise<{ sources: Map<string, FontSource>; warnings: FontWarning[] }> {
  const results = await Promise.all(fonts.map(async (font): Promise<FontSource | undefined> => {
    if (await loadFace(font, localFamily(font))) return 'local';
    const url = googleFontUrl(font);
    const styles = url && await loadStylesheet(url);
    if (styles) {
      if (await loadFace(font, font.family)) return 'google';
      styles.remove();
    }
  }));
  const sources = new Map<string, FontSource>();
  const warnings: FontWarning[] = [];
  fonts.forEach((font, index) => {
    const source = results[index];
    if (source) sources.set(faceKey(font), source);
    else warnings.push({
      resource: 'font: ' + font.family + ' (' + font.weight + (font.italic ? ' italic' : '') + ')',
      error: 'Unavailable locally or from Google Fonts. Used Arial/sans-serif.',
    });
  });
  await document.fonts.ready;
  return { sources, warnings };
}

