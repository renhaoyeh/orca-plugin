import { z } from 'zod';
import { colorSchema, colorValue, type designVariables } from './design-variables.ts';
import type { XDNode } from './model.ts';
import { children, ux } from './source.ts';

const gradient = z.object({ gradient: z.object({ meta: z.object({ ux: z.object({
  gradientResources: z.object({ stops: z.array(z.object({ color: z.unknown() })) }),
}) }) }) });
const solidStroke = z.object({ type: z.literal('solid'), color: z.unknown() });
const shadows = z.array(z.object({ params: z.object({
  dropShadows: z.array(z.object({ color: z.unknown() })).optional(),
  innerShadows: z.array(z.object({ color: z.unknown() })).optional(),
}).optional() }));

export function screenPalette(root: XDNode, published: ReturnType<typeof designVariables>['colors']) {
  const names = new Map(published.filter(color => color.name).map(color => [color.value, color.name]));
  const palette = new Map<string, { value: string; hex: string; name?: string }>();
  function add(value: unknown) {
    if (!value) return;
    const parsed = colorSchema.safeParse(value);
    if (!parsed.success) return;
    const { r, g, b } = parsed.data.value;
    const opacity = Number(parsed.data.alpha ?? 1);
    if (opacity <= 0) return;
    const channels = opacity === 1 ? [r, g, b] : [r, g, b, opacity * 255];
    const hex = '#' + channels.map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('').toUpperCase();
    if (palette.has(hex)) return;
    const css = colorValue(parsed.data);
    palette.set(hex, { value: css, hex, name: names.get(css) });
  }
  function visit(node: XDNode) {
    if (node.visible === false || node.style?.opacity === 0) return;
    add(node.style?.fill?.color);
    const stroke = solidStroke.safeParse(node.style?.stroke);
    if (stroke.success) add(stroke.data.color);
    const fill = gradient.safeParse(node.style?.fill);
    if (fill.success) for (const stop of fill.data.gradient.meta.ux.gradientResources.stops) add(stop.color);
    const filters = shadows.safeParse(node.style?.filters);
    if (filters.success) for (const filter of filters.data) {
      for (const shadow of [...filter.params?.dropShadows ?? [], ...filter.params?.innerShadows ?? []]) add(shadow.color);
    }
    for (const range of ux(node).rangedStyles ?? []) {
      const packed = range.fill?.value;
      if (packed !== undefined) add({
        value: { r: packed >>> 16 & 255, g: packed >>> 8 & 255, b: packed & 255 }, alpha: (packed >>> 24) / 255,
      });
    }
    children(node).forEach(visit);
  }
  visit(root);
  return [...palette.values()];
}
