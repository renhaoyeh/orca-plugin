import { z } from 'zod';
import { cssString, resolveFont } from './font-model.ts';

export const recordSchema = z.record(z.string(), z.unknown());
export function entries(value: unknown) {
  const parsed = recordSchema.safeParse(value);
  return parsed.success ? Object.entries(parsed.data) : [];
}
const usageSchema = z.object({
  usedIn: z.array(z.string()).default([]), isFromAsset: z.boolean().default(false),
  name: z.string().optional(), assetIndex: z.number().optional(), skip: z.boolean().default(false),
});
export const colorSchema = z.object({
  value: z.object({ r: z.number().min(0).max(255), g: z.number().min(0).max(255), b: z.number().min(0).max(255) }),
  alpha: z.union([z.number(), z.string().regex(/^\d+(?:\.\d+)?$/)]).optional(),
});
type Color = z.infer<typeof colorSchema>;
export function colorValue(color: Color): string {
  const { r, g, b } = color.value;
  const alpha = Number(color.alpha ?? 1);
  return alpha === 1 ? '#' + [r, g, b].map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('').toUpperCase()
    : `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
const colorResource = usageSchema.extend({ color: colorSchema });
const gradientResource = usageSchema.extend({ gradient: z.object({
  type: z.string(), stops: z.array(z.object({ offset: z.number(), color: colorSchema })),
}) });
const slug = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-');
export const variable = (kind: string, value: string | number) => '--unnamed-' + kind + '-' + slug(String(value));
export const colorVariable = (value: string) => variable('color', value.replace(/^#/, '').replace(/[(),\s]+/g, '-').replace(/-$/, ''));

function catalog<T extends z.ZodType>(value: unknown, schema: T): { key: string; value: z.output<T> }[] {
  return entries(value).flatMap(([key, item]) => {
    const parsed = schema.safeParse(item);
    return parsed.success ? [{ key, value: parsed.data }] : [];
  });
}

type Character = {
  family: string; style: string; size: number; color: string; characterSpacing: number; lineSpacing: number;
  textTransform?: string; usedIn: string[]; isFromAsset: boolean; name?: string; assetIndex?: number; skip: boolean;
};

function characterStyles(input: unknown, colorByKey: Map<string, string>): Character[] {
  const styles: Character[] = [];
  function walk(value: unknown, path: string[]) {
    if (path.length >= 6) {
      const leaf = usageSchema.safeParse(value);
      if (leaf.success && (leaf.data.usedIn.length || leaf.data.isFromAsset || leaf.data.skip)) {
        const [family, style, sizeKey, colorKey, spacingKey, lineKey, textTransform] = path;
        const size = Number(sizeKey), characterSpacing = Number(spacingKey), lineSpacing = Number(lineKey);
        const color = colorByKey.get(colorKey);
        if (color && [size, characterSpacing, lineSpacing].every(Number.isFinite))
          styles.push({ family, style: style.split(',').at(-1) || style, size, color, characterSpacing, lineSpacing, textTransform,
            usedIn: leaf.data.usedIn, isFromAsset: leaf.data.isFromAsset, name: leaf.data.name, assetIndex: leaf.data.assetIndex, skip: leaf.data.skip });
      }
    }
    if (path.length < 7) for (const [key, child] of entries(value)) walk(child, [...path, key]);
  }
  walk(input, []);
  return styles;
}

function cssTypography(style: Character, colorName: string): [string, string, string][] {
  const font = resolveFont({ fontFamily: style.family, fontStyle: style.style, fontSize: style.size });
  const fontStyle = font.italic ? 'italic' : 'normal';
  const weight = font.weight === 400 ? 'normal' : font.weight === 700 ? 'bold' : String(font.weight);
  const spacing = Math.round(style.characterSpacing * style.size) / 1000;
  return [
    ['font-family', variable('font-family', style.family), /^[\p{L}\p{N} -]+$/u.test(style.family) ? style.family : cssString(style.family)],
    ['font-style', variable('font-style', fontStyle), fontStyle],
    ['font-weight', variable('font-weight', weight), weight],
    ['font-size', variable('font-size', style.size), style.size + 'px'],
    ['line-height', variable('line-spacing', style.lineSpacing), style.lineSpacing + 'px'],
    ['letter-spacing', variable('character-spacing', spacing), spacing + 'px'],
    ['color', colorName, style.color],
  ];
}

export function designVariables(globals: Record<string, unknown>) {
  const colors = catalog(globals.colors, colorResource).map(({ key, value }) => {
    const css = colorValue(value.color);
    return { key, name: value.name, value: css, variable: value.isFromAsset && value.name ? '--' + slug(value.name) : colorVariable(css),
      usedIn: value.usedIn, isFromAsset: value.isFromAsset, assetIndex: value.assetIndex, skip: value.skip };
  });
  const colorByKey = new Map(colors.map(color => [color.key, color.value]));
  const gradients = catalog(globals.gradients, gradientResource)
    .map(({ key, value }) => ({ key, name: value.name, type: value.gradient.type,
      stops: value.gradient.stops.map(stop => ({ offset: stop.offset, color: colorValue(stop.color) })),
      usedIn: value.usedIn, isFromAsset: value.isFromAsset, skip: value.skip }));
  const characters = characterStyles(globals.characterStyles, colorByKey);
  const fonts = entries(globals.fonts).flatMap(([family, variants]) => entries(variants).flatMap(([descriptor, sizes]) => {
    const [postscriptName, style = 'Regular'] = descriptor.split(',');
    return catalog(sizes, usageSchema).flatMap(({ key, value }) => {
      const size = Number(key);
      return Number.isFinite(size) ? [{ family, postscriptName, style, size, usedIn: value.usedIn, skip: value.skip }] : [];
    });
  }));
  const assetColors = colors.filter(color => color.isFromAsset && !color.skip).sort((a, b) => (a.assetIndex ?? 0) - (b.assetIndex ?? 0));
  const colorNames = new Map(colors.map(color => [color.value, color.variable]));
  for (const color of assetColors) colorNames.set(color.value, color.variable);
  const definitions = new Map(assetColors.map(color => [color.variable, color.value]));
  const textValues = new Map<string, string>();
  const names = new Map<string, number>();
  const classes = characters.filter(style => style.isFromAsset && !style.skip).sort((a, b) => (a.assetIndex ?? 0) - (b.assetIndex ?? 0)).map(style => {
    const defaultName = style.family + ' — ' + style.size + 'pt';
    const base = (style.name || defaultName).toLowerCase().replace(/[^\p{L}\p{N}—_-]+/gu, '-');
    const count = names.get(base) ?? 0;
    names.set(base, count + 1);
    const selector = '.' + (/^[\p{L}_-]/u.test(base) ? '' : 'xd-') + base + (count ? '-' + (count + 1) : '');
    const rules = cssTypography(style, colorNames.get(style.color) ?? colorVariable(style.color));
    for (const [property, name, value] of rules) {
      if (property === 'color') definitions.set(name, value);
      else if (property !== 'line-height') textValues.set(name, value);
    }
    textValues.set(variable('line-spacing', style.lineSpacing), style.lineSpacing + 'px');
    return selector + ' {\n' + rules.map(([property, name]) => property + ': var(' + name + ');').join('\n')
      + (style.textTransform && /^(uppercase|lowercase|capitalize)$/.test(style.textTransform) ? '\ntext-transform: ' + style.textTransform + ';' : '') + '\n}';
  });
  const declarations = (map: Map<string, string>) => [...map].map(([name, value]) => name + ': ' + value + ';').join('\n');
  const css = ':root {\n\n/* Colors: */\n' + declarations(definitions) + '\n\n/* Font/text values */\n'
    + declarations(textValues) + '\n}\n\n/* Character Styles */\n' + classes.join('\n\n');
  return { css, colors, gradients, characterStyles: characters, fonts };
}

