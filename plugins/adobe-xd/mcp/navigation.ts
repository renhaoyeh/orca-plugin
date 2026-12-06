import { z } from 'zod';
import type { ArtboardPayload } from './source.ts';
import { walk } from './scene.ts';

const safeId = /^[A-Za-z0-9_-]+$/;
const eventIdSchema = z.object({ id: z.string() });
const eventSchema = z.object({
  action: z.string(), triggerEvent: z.string().regex(safeId),
  properties: z.object({ destination: z.string().regex(safeId) }),
});
const referenceSchema = z.object({
  guid: z.string().optional(), enabled: z.boolean().optional(), valid: z.boolean().optional(),
  data: z.object({ interaction: z.unknown() }).optional(),
});
const lists = z.record(z.string(), z.array(z.unknown()));

export const outgoingSchema = z.object({ nodeId: z.string(), target: z.string(), trigger: z.string(), page: z.string().nullable() });
export type Outgoing = z.infer<typeof outgoingSchema>;

export function screenPage(id: string): string {
  if (!safeId.test(id)) throw Error('An XD screen has an invalid ID.');
  return `screen-${id}.html`;
}

export function outgoingLinks(data: ArtboardPayload, pages: ReadonlyMap<string, string>): Outgoing[] {
  const groups = lists.safeParse(data.interactions.interactions);
  const events = new Map<string, unknown>();
  if (groups.success) for (const event of Object.values(groups.data).flat()) {
    const id = eventIdSchema.safeParse(event);
    if (id.success) events.set(id.data.id, event);
  }
  const links = new Map<string, Outgoing>();
  walk(data.node, node => {
    const references = node.meta?.ux?.interactions;
    if (!Array.isArray(references)) return;
    for (const reference of references) {
      const parsed = referenceSchema.safeParse(reference);
      if (!parsed.success || parsed.data.enabled === false || parsed.data.valid === false) continue;
      const event = eventSchema.safeParse(events.get(parsed.data.guid ?? '') ?? parsed.data.data?.interaction ?? reference);
      if (!event.success || event.data.action !== 'artboard-transition') continue;
      const { triggerEvent: trigger, properties: { destination: target } } = event.data;
      const page = ['tap', 'hover'].includes(trigger) ? pages.get(target) ?? null : null;
      links.set(JSON.stringify([node.id, target, trigger]), { nodeId: node.id, target, trigger, page });
    }
  });
  return [...links.values()];
}
