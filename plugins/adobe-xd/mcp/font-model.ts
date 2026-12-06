import type { fontSchema, XDRangeStyle, XDTextRun } from './model.ts';
import type { z } from 'zod';

export type FontInput = z.infer<typeof fontSchema>;
export type FontFace = { family: string; weight: number; italic: boolean };
export type EffectiveFont = FontFace & {
  size: number; localNames: string[]; charSpacing?: number; textTransform?: string;
};
export type FontUsage = FontFace & { localNames: string[]; sample: string };

const namedWeights = [
  ['thin', 100], ['extralight', 200], ['ultralight', 200], ['light', 300],
  ['regular', 400], ['normal', 400], ['roman', 400], ['book', 400], ['medium', 500],
  ['semibold', 600], ['demibold', 600], ['bold', 700], ['extrabold', 800], ['ultrabold', 800],
  ['black', 900], ['heavy', 900], ['blk', 900], ['bd', 700], ['semibd', 600], ['demi', 600], ['md', 500], ['reg', 400], ['lt', 300],
] satisfies [string, number][];
const weights = new Map(namedWeights);

function weightFrom(style: string): number | undefined {
  const name = style.toLowerCase().replace(/^\d{2}\s+/, '').replace(/[\s_-]+|italic|oblique/g, '').replace(/(?:obl|it)$/, '');
  const weight = Number(name);
  return /^\d{1,4}$/.test(name) && weight >= 1 && weight <= 1000 ? weight : weights.get(name);
}
const isItalic = (style: string): boolean => /italic|oblique|(?:obl|it)$/i.test(style.trim());
function familyDetails(name: string): { family: string; style: string } {
  for (const match of name.matchAll(/[-_\s]+/g)) {
    const tail = name.slice(match.index + match[0].length);
    if (/^\d+$/.test(tail) && !/[-_]/.test(match[0])) continue;
    if (weightFrom(tail) !== undefined || /^(italic|oblique|obl|it)$/i.test(tail)) {
      return { family: name.slice(0, match.index), style: tail };
    }
  }
  return { family: name, style: '' };
}

export function cssString(value: string): string {
  return '"' + value.replace(/["\\<\u0000-\u001f\u007f]/g, char => '\\' + char.charCodeAt(0).toString(16) + ' ') + '"';
}
export function faceKey({ family, weight, italic }: FontFace): string {
  return JSON.stringify([family.toLowerCase(), weight, italic]);
}
export function localFamily({ family, weight, italic }: FontFace): string {
  return 'XD local ' + family.toLowerCase() + ' ' + weight + (italic ? ' italic' : '');
}

export function resolveFont(input: FontInput = {}, inherited: FontInput = {}): EffectiveFont {
  const ownName = input.fontFamily || input.family;
  const inheritedName = inherited.fontFamily || inherited.family;
  const ownPostscript = familyDetails(input.postscriptName || '');
  const compactName = (name: string) => name.toLowerCase().replace(/[\s_-]/g, '');
  const useInheritedName = !ownPostscript.family || (inheritedName
    && compactName(ownPostscript.family) === compactName(familyDetails(inheritedName).family));
  const sourceName = ownName || (useInheritedName ? inheritedName : undefined);
  const postscript = input.postscriptName || inherited.postscriptName || '';
  const named = familyDetails(sourceName || postscript || '');
  const postscriptStyle = ownPostscript.style;
  const inheritedStyle = inherited.fontStyle || inherited.style || familyDetails(inherited.postscriptName || '').style;
  const explicitStyle = input.fontStyle || input.style;
  const ownStyle = explicitStyle || postscriptStyle || (ownName ? named.style : '');
  const style = ownStyle || inheritedStyle || named.style;
  const family = (sourceName ? named.family : named.family.replace(/([a-z])([A-Z])/g, '$1 $2')).trim() || 'Arial';
  const weight = weightFrom(ownStyle) ?? weightFrom(postscriptStyle) ?? weightFrom(named.style) ?? weightFrom(inheritedStyle) ?? 400;
  const italic = isItalic(style);
  const fullStyle = style.replace(/[-_]/g, ' ').trim();
  const conventionalStyle = ({
    100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium',
    600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black',
  } satisfies Record<number, string>)[weight];
  const variant = (weight === 400 && italic ? '' : conventionalStyle ?? String(weight)) + (italic ? ' Italic' : '');
  const localPostscript = familyDetails(postscript);
  const postscriptMatches = postscript && (weightFrom(localPostscript.style) ?? 400) === weight
    && isItalic(localPostscript.style) === italic
    && (input.postscriptName || compactName(localPostscript.family) === compactName(family));
  const fullName = family + ' ' + (fullStyle || variant).trim();
  const generatedPostscript = family.replace(/\s/g, '') + '-' + variant.replace(/\s/g, '');
  const standard = weight === 400 && !italic;
  const localNames = [...new Set([
    ...(postscriptMatches ? [postscript] : []),
    fullName, family + ' ' + (fullStyle || variant).trim().replace(/([a-z])([A-Z])/g, '$1 $2'),
    generatedPostscript, ...(standard ? [family] : []),
  ])];
  return {
    family, weight, italic, localNames,
    size: input.fontSize ?? input.size ?? inherited.fontSize ?? inherited.size ?? 12,
    charSpacing: input.charSpacing ?? inherited.charSpacing,
    textTransform: input.textTransform ?? inherited.textTransform,
  };
}

// Only the font-related fields are needed in both the parsed AGC and the browser renderer.
type FontNode = {
  type: string; text?: { rawText: string }; style?: { font?: FontInput };
  children?: FontNode[]; group?: { children?: FontNode[] }; artboard?: { children?: FontNode[] };
  meta?: { ux?: { rangedStyles?: XDRangeStyle[]; states?: FontNode[];
    outlinesLayout?: { static?: { paragraphs?: { lines?: { runs?: XDTextRun[] }[] }[] } } } };
};

function rangeFonts(ranges: XDRangeStyle[], rawLength: number): { start: number; end: number; style: FontInput }[] {
  let cursor = 0;
  return ranges.map((range, index) => {
    const start = cursor;
    const end = index === ranges.length - 1 ? rawLength : range.length ? cursor + range.length : rawLength;
    cursor = end;
    return { start, end, style: range };
  });
}

export function collectFontUsages(nodes: FontNode[]): FontUsage[] {
  const used = new Map<string, FontUsage>();
  function add(style: FontInput, inherited: FontInput, text: string): void {
    if (!(style.fontFamily || style.family || style.postscriptName || inherited.fontFamily || inherited.family || inherited.postscriptName)) return;
    const font = resolveFont(style, inherited);
    const key = faceKey(font);
    const previous = used.get(key);
    const localNames = [...new Set([...(previous?.localNames ?? []), ...font.localNames])];
    const sample = [...new Set((previous?.sample ?? '') + text)].slice(0, 256).join('');
    used.set(key, { family: font.family, weight: font.weight, italic: font.italic, localNames, sample });
  }
  function visit(node: FontNode): void {
    const base = node.style?.font ?? {};
    const raw = node.text?.rawText ?? '';
    const ranged = rangeFonts(node.meta?.ux?.rangedStyles ?? [], raw.length);
    if (node.type === 'text') add(base, {}, raw);
    for (const range of ranged) add(range.style, base, raw.slice(range.start, range.end));
    const lines = node.meta?.ux?.outlinesLayout?.static?.paragraphs?.flatMap(paragraph => paragraph.lines ?? []) ?? [];
    for (const run of lines.flatMap(line => line.runs ?? [])) {
      const start = run.stringRange.startIndex;
      const end = start + run.stringRange.length;
      const overlaps = ranged.filter(range => start < range.end && end > range.start);
      if (!overlaps.length) add(run.style ?? {}, base, raw.slice(start, end));
      else for (const range of overlaps) {
        add(run.style ?? {}, { ...base, ...range.style }, raw.slice(Math.max(start, range.start), Math.min(end, range.end)));
      }
    }
    const children = node.children || node.group?.children || node.artboard?.children || [];
    children.forEach(visit);
    node.meta?.ux?.states?.forEach(visit);
  }
  nodes.forEach(visit);
  return [...used.values()];
}

