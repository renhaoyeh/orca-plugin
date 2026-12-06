import { z } from 'zod';

const number = z.number();
const string = z.string();
export const boundsSchema = z.looseObject({ x: number, y: number, width: number, height: number });
export const componentSchema = z.looseObject({ id: string, rel: string.optional(), revision: string.optional(), path: string.optional() });
const artboardSchema = z.looseObject({
  id: string, name: string, bounds: boundsSchema,
  resources: z.array(string).optional(), components: z.array(componentSchema).optional(),
});
export const manifestSchema = z.looseObject({
  name: string.default(''), artboards: z.array(artboardSchema),
  resources: z.record(string, componentSchema).optional(),
  interactions: componentSchema.optional(), globalResources: componentSchema.optional(),
});
const linkTemplateSchema = z.looseObject({ href: string, data: z.record(string, z.unknown()).optional() });
export const remotePrototypeSchema = z.looseObject({ manifest: manifestSchema, linkTemplate: linkTemplateSchema });
export const snapshotPrototypeSchema = remotePrototypeSchema.partial({ linkTemplate: true });

export const fontSchema = z.looseObject({
  family: string.optional(), fontFamily: string.optional(), size: number.optional(), fontSize: number.optional(),
  style: string.optional(), fontStyle: string.optional(), postscriptName: string.optional(),
  charSpacing: number.optional(), textTransform: string.optional(),
});
const rangeSchema = fontSchema.extend({
  length: number.optional(), fill: z.looseObject({ value: number.optional() }).optional(),
  underline: z.boolean().optional(), strikethrough: z.boolean().optional(),
});
const runSchema = z.looseObject({
  stringRange: z.looseObject({ startIndex: number, length: number }),
  style: fontSchema.optional(),
});
const layoutSchema = z.looseObject({
  static: z.looseObject({
    paragraphs: z.array(z.looseObject({
      lines: z.array(z.looseObject({ runs: z.array(runSchema).optional(), position: number.optional(),
        layoutBounds: z.looseObject({ left: number.optional(), right: number.optional(), ascent: number.optional(), descent: number.optional() }).optional(),
      })).optional(),
    })).optional(),
  }).optional(),
});
const layoutTypes = { outlinesLayout: layoutSchema.optional(), rangedStyles: z.array(rangeSchema).optional() };
const nodeStyleSchema = z.looseObject({
  fill: z.looseObject({ type: string.optional(), color: z.looseObject({
    value: z.looseObject({ r: number, g: number, b: number }).optional(),
  }).optional() }).optional(),
  stroke: z.record(string, z.unknown()).optional(), font: fontSchema.optional(), opacity: number.optional(),
  textAttributes: z.looseObject({ lineHeight: number.optional(), paragraphAlign: string.optional(), textTransform: string.optional() }).optional(),
});

const nodeSchema = z.looseObject({
  id: string, name: string.optional(), type: string, visible: z.boolean().optional(),
  transform: z.record(string, number).optional(), style: nodeStyleSchema.optional(),
  shape: z.looseObject({ type: string, x: number.optional(), y: number.optional(), width: number.optional(), height: number.optional() }).optional(),
  text: z.looseObject({ rawText: string, frame: z.looseObject({ type: string.optional(), width: number.optional(), height: number.optional() }).optional() }).optional(),
  get children() { return z.array(nodeSchema).optional(); },
  get group() { return childrenSchema.optional(); },
  get artboard() { return childrenSchema.optional(); },
  get meta() { return metadataSchema.optional(); },
});
const childrenSchema = z.looseObject({ get children() { return z.array(nodeSchema).optional(); } });
const metadataSchema = z.looseObject({
  get ux() { return uxSchema.optional(); },
});
const uxSchema = z.looseObject({
  width: number.optional(), height: number.optional(), stateId: string.optional(), symbolId: string.optional(),
  symbolPaddingLeft: number.optional(), symbolPaddingTop: number.optional(),
  stateName: string.optional(), isMaster: z.boolean().optional(), syncMap: z.record(string, string).optional(),
  isMaskGroup: z.boolean().optional(), ...layoutTypes,
  get states() { return z.array(nodeSchema).optional(); },
});

const artboardGeometrySchema = z.object({ href: string.optional() }).catchall(boundsSchema)
  .transform(({ href: _schemaReference, ...artboards }) => artboards);
export const agcSchema = z.looseObject({ children: z.array(nodeSchema), artboards: artboardGeometrySchema });
export const embeddedSymbolsSchema = z.object({
  meta: z.object({ ux: z.object({ symbols: z.array(z.unknown()) }) }),
});
export function readEmbeddedSymbols(resources: unknown): XDNode[] {
  const parsed = embeddedSymbolsSchema.safeParse(resources);
  if (!parsed.success) return [];
  return parsed.data.meta.ux.symbols.flatMap(raw => {
    const node = nodeSchema.safeParse(raw);
    return node.success ? [node.data] : [];
  });
}
export type Bounds = z.infer<typeof boundsSchema>;
export type XDComponent = z.infer<typeof componentSchema>;
export type XDArtboard = z.infer<typeof artboardSchema>;
export type XDPrototype = z.infer<typeof snapshotPrototypeSchema>;
export type XDNode = z.infer<typeof nodeSchema>;
export type XDMetadata = z.infer<typeof uxSchema>;
export type XDRangeStyle = z.infer<typeof rangeSchema>;
export type XDTextRun = z.infer<typeof runSchema>;
