import { z } from 'zod';
import { downloadHttps } from './download.ts';
import { faceKey, type FontFace, type FontUsage } from './font-model.ts';
import { googleFontUrl } from './fonts.ts';
import { scanInstalledFonts } from './installed-fonts.ts';

type Screen = { id: string; name: string };
type ScreenFonts = { screen: Screen; fonts: FontUsage[] };
type FontStatus = 'available' | 'font-missing' | 'font-local-only';
export const exportWarningSchema = z.object({
  resource: z.string(), error: z.string(),
  code: z.enum(['font-missing', 'font-local-only']).optional(),
  family: z.string().optional(),
  styles: z.array(z.object({
    weight: z.number(), italic: z.boolean(), screens: z.array(z.object({ id: z.string(), name: z.string() })),
  })).optional(),
});
type ExportWarning = z.output<typeof exportWarningSchema>;

function validateGoogleUrl(value: string) {
  const url = new URL(value);
  if (url.origin !== 'https://fonts.googleapis.com' || url.username || url.password || url.pathname !== '/css2')
    throw Error('Use an HTTPS Google Fonts CSS2 URL.');
  return url;
}

function suppliesFace(css: string, face: FontFace) {
  return [...css.matchAll(/@font-face\s*\{([^{}]*)\}/gi)].some(match => {
    const properties = new Map([...match[1].matchAll(/([a-z-]+)\s*:\s*([^;]+)/gi)]
      .map(([, name, value]) => [name.toLowerCase(), value.trim()]));
    const family = properties.get('font-family')?.replace(/^['"]|['"]$/g, '');
    const style = properties.get('font-style') ?? 'normal';
    const weight = properties.get('font-weight') ?? '400';
    const [min, max = min] = weight.replace(/^normal$/, '400').replace(/^bold$/, '700').split(/\s+/).map(Number);
    const hosted = /url\(\s*['"]?https:\/\/fonts\.gstatic\.com\//i.test(properties.get('src') ?? '');
    return family?.toLowerCase() === face.family.toLowerCase() && style === (face.italic ? 'italic' : 'normal')
      && min <= face.weight && max >= face.weight && hosted;
  });
}

export function createFontAvailability({ local = scanInstalledFonts, fetcher = fetch }: {
  local?: () => Promise<ReadonlySet<string>>;
  fetcher?: typeof fetch;
} = {}) {
  let installed: Promise<ReadonlySet<string>> | undefined;
  const google = new Map<string, Promise<boolean>>();
  function onGoogle(font: FontFace) {
    const url = googleFontUrl(font);
    if (!url) return Promise.resolve(false);
    const cached = google.get(url);
    if (cached) return cached;
    const check = downloadHttps(url, { validate: validateGoogleUrl, service: 'Google Fonts', fetcher })
      .then(css => suppliesFace(css.toString('utf8'), font), () => false);
    google.set(url, check);
    return check;
  }
  return async function (font: FontUsage): Promise<FontStatus> {
    installed ??= local();
    const [names, hosted] = await Promise.all([installed, onGoogle(font)]);
    if (hosted) return 'available';
    return font.localNames.some(name => names.has(name.toLowerCase())) ? 'font-local-only' : 'font-missing';
  };
}

export type FontAvailability = ReturnType<typeof createFontAvailability>;
let defaultAvailability: FontAvailability | undefined;

export async function exportFontWarnings(
  usage: ScreenFonts[], availability: FontAvailability = defaultAvailability ??= createFontAvailability(),
): Promise<ExportWarning[]> {
  const occurrences = usage.flatMap(({ screen, fonts }) => fonts.map(font => ({ screen, font })));
  const families = new Map<string, {
    code: Exclude<FontStatus, 'available'>;
    family: string;
    styles: Map<string, { weight: number; italic: boolean; screens: Screen[] }>;
  }>();
  for (let offset = 0; offset < occurrences.length; offset += 6) {
    const batch = occurrences.slice(offset, offset + 6);
    const statuses = await Promise.all(batch.map(({ font }) => availability(font)));
    batch.forEach(({ screen, font }, index) => {
      const code = statuses[index];
      if (code === 'available') return;
      const key = JSON.stringify([code, font.family.toLowerCase()]);
      const group = families.get(key) ?? { code, family: font.family, styles: new Map() };
      const styleKey = faceKey(font);
      const style = group.styles.get(styleKey) ?? { weight: font.weight, italic: font.italic, screens: [] };
      style.screens.push({ id: screen.id, name: screen.name });
      group.styles.set(styleKey, style);
      families.set(key, group);
    });
  }
  return [...families.values()].map(({ code, family, styles }) => ({
    code, family, resource: 'font: ' + family, styles: [...styles.values()],
    error: code === 'font-local-only'
      ? 'Installed locally. Google Fonts was not confirmed. Install these styles on other machines to render them.'
      : 'No installed face found and Google Fonts was not confirmed. The preview may fall back to Arial/sans-serif.',
  }));
}

export function fontWarningsForScreen(warnings: ExportWarning[], id: string): ExportWarning[] {
  return warnings.flatMap(warning => {
    const styles = warning.styles?.flatMap(style => {
      const screens = style.screens.filter(screen => screen.id === id);
      return screens.length ? [{ ...style, screens }] : [];
    });
    return styles?.length ? [{ ...warning, styles }] : [];
  });
}
