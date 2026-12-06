import { z } from 'zod';
import { ToolSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { loadDesign } from './source.ts';
import { inspectBoard, getLayout, getNode } from './scene.ts';
import { exportDesign, exportShare, requireAbsoluteHome } from './export.ts';
import { verifyExport } from './verify.ts';
import { getComponent, listComponents } from './design-components.ts';
import { screenSpecs } from './design-specs.ts';
import { designVariables } from './design-variables.ts';
import { exportComponentStates } from './component-previews.ts';

const nonempty = (field: string) => z.string({
  error: issue => issue.input === undefined ? `${field} is required.` : `${field} must be a nonempty string.`,
}).max(20000, `${field} must be at most 20,000 characters.`).refine(value => Boolean(value.trim()), `${field} must be a nonempty string.`);
const source = nonempty('source').describe('Public Adobe XD share URL (/view/<share>, /grid or /screen/<screenId>), prototype JSON URL, or absolute snapshot directory.');
const artboard = nonempty('artboard').optional().describe('Artboard ID or exact name. A /screen/ URL selects its artboard automatically.');
const boardInput = z.strictObject({ source, artboard });
const sourceInput = z.strictObject({ source });
const componentInput = sourceInput.extend({ component: nonempty('component').describe('Symbol ID or exact component name from list_components.') });

function defineTool<Input extends z.ZodObject, Output extends Record<string, unknown>>(
  name: string, description: string, input: Input, readOnly: boolean,
  run: (home: string, input: z.output<Input>) => Promise<Output>,
) {
  const { properties, required, additionalProperties } = z.toJSONSchema(input, { io: 'input' });
  const definition: Tool = {
    name, description,
    inputSchema: ToolSchema.shape.inputSchema.parse({ type: 'object', properties, required, additionalProperties }),
    annotations: { readOnlyHint: readOnly, destructiveHint: false, idempotentHint: readOnly },
  };
  return { definition, async call(home: string, args: unknown): Promise<Output> {
    requireAbsoluteHome(home);
    const parsed = input.safeParse(args);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw Error(issue && issue.path.length ? issue.message : 'Invalid XD tool arguments.');
    }
    return run(home, parsed.data);
  } };
}

export const xdTools = {
  inspect_xd: defineTool('inspect_xd',
    'List screens from an Adobe XD share root or grid URL. A screen URL or artboard argument returns layers, text, components and limitations for one screen.',
    boardInput, true, async (_home, args) => {
      const design = await loadDesign(args.source);
      if (!args.artboard && !design.share?.screenId) return {
        name: design.prototype.manifest.name,
        artboards: design.prototype.manifest.artboards.map(board => ({
          id: board.id, name: board.name, bounds: board.bounds, resources: board.resources?.length ?? 0,
        })),
      };
      const data = await design.artboard(args.artboard);
      return { artboard: { id: data.board.id, name: data.board.name, bounds: data.bounds }, ...inspectBoard(data) };
    }),
  get_node: defineTool('get_node',
    'Read the geometry, styles, text, states and children of an XD node. Use inspect_xd to find IDs. Coordinates are local to the parent.',
    boardInput.extend({
      node: nonempty('node'),
      depth: z.number({ error: 'depth must be an integer from 0 to 5.' })
        .int('depth must be an integer from 0 to 5.').min(0, 'depth must be an integer from 0 to 5.')
        .max(5, 'depth must be an integer from 0 to 5.').default(1),
    }), true, async (_home, args) => {
      const design = await loadDesign(args.source);
      return getNode(await design.artboard(args.artboard), args.node, args.depth);
    }),
  get_layout: defineTool('get_layout',
    'Read a whole screen as a layer tree with screen-coordinate bounds and layout pins. Component instances are collapsed to their symbol ID, state and the text, image and visibility values of their layers; use list_components and get_component for the component itself.',
    sourceInput.extend({ screen: nonempty('screen').optional().describe('Screen ID or exact name. Optional for screen URLs.') }),
    true, async (_home, args) => getLayout(await (await loadDesign(args.source)).artboard(args.screen))),
  export_xd: defineTool('export_xd',
    'Export an Adobe XD share root or grid URL as an index, screen pages and shared assets, or a screen URL or artboard argument as a single HTML preview. Returns absolute export and manifest paths, screen IDs and HTML paths, and resource warnings.',
    boardInput, false, async (home, args) => {
      const design = await loadDesign(args.source);
      if (design.share && !design.share.screenId && !args.artboard) return exportShare(home, design);
      return exportDesign(home, design, await design.artboard(args.artboard));
    }),
  verify_xd: defineTool('verify_xd',
    'Verify a single preview, or the index and every screen of a share export, in headless Chrome/Edge. Returns interaction checks, previews and resource warnings. Successful checks do not guarantee pixel fidelity.',
    z.strictObject({ directory: nonempty('directory').describe('Exact directory returned by export_xd.') }),
    false, (home, args) => verifyExport(home, args.directory)),
  list_components: defineTool('list_components',
    'List component symbols in the entire XD share with names, states, screens and observed instance counts.',
    sourceInput, true, async (_home, args) => listComponents(await loadDesign(args.source))),
  get_component: defineTool('get_component',
    'Read one XD component’s structure, state differences, observed instance overrides and example layer IDs.',
    componentInput, true, async (_home, args) => getComponent(await loadDesign(args.source), args.component)),
  get_variables: defineTool('get_variables',
    'Read XD design variables and character-style CSS alongside structured colors, gradients, styles and font usage.',
    sourceInput, true, async (_home, args) => designVariables(await (await loadDesign(args.source)).globalResources())),
  get_specs: defineTool('get_specs',
    'Read screen specs or a layer’s bounds, appearance, CSS, variables, component states and prototype interactions.',
    sourceInput.extend({ screen: nonempty('screen').optional().describe('Screen ID or exact name. Optional for screen URLs.'),
      node: nonempty('node').optional().describe('Exact node ID, name or text. Use IDs if the name is ambiguous.'),
    }), true, async (_home, args) => {
      const design = await loadDesign(args.source);
      return screenSpecs(await design.artboard(args.screen), args.node,
        new Map(design.prototype.manifest.artboards.map(screen => [screen.id, screen.name])));
    }),
  export_component_states: defineTool('export_component_states',
    'Render each observable XD component state as a standalone HTML preview and PNG in one export directory.',
    componentInput, false, async (home, args) => exportComponentStates(home, await loadDesign(args.source), args.component)),
};
