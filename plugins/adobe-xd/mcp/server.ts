import type { Readable, Writable } from 'node:stream';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import { xdTools } from './api.ts';
import { requireAbsoluteHome } from './export.ts';
import { defaultExportHome } from './export-home.ts';

const registrations = Object.values(xdTools);
export const tools = registrations.map(tool => tool.definition);
type ToolName = keyof typeof xdTools;

export function start(input: Readable = process.stdin, output: Writable = process.stdout) {
  return serveMcp(process.argv[2] ?? defaultExportHome(), input, output);
}

export async function serveMcp(exportHome: string, input: Readable, output: Writable) {
  const home = requireAbsoluteHome(exportHome);
  const server = new Server({ name: 'orca-adobe-xd', version: '0.1.0' }, { capabilities: { tools: {} } });
  let pending: Promise<unknown> = Promise.resolve();
  function requireInitialize(): void {
    if (!server.getClientVersion()) throw new McpError(-32000, 'Initialize first');
  }
  server.setRequestHandler(ListToolsRequestSchema, () => {
    requireInitialize();
    return { tools };
  });
  server.setRequestHandler(CallToolRequestSchema, request => {
    requireInitialize();
    const { name, arguments: args = {} } = request.params;
    if (!isToolName(name)) throw new McpError(ErrorCode.InvalidParams, 'Unknown tool');
    // Keep tool calls ordered, including repeated verification writes to the same export.
    const result = pending.then(async () => {
      try {
        const value = await xdTools[name].call(home, args);
        return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
      } catch (error) {
        const message = (error instanceof Error ? error.message : 'XD MCP request failed.').replace(/https?:\/\/\S+/g, '[Adobe URL]');
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
    });
    pending = result.catch(() => {});
    return result;
  });
  // Protocol parser errors can contain request data. Keep raw messages out of stderr.
  server.onerror = () => process.stderr.write('XD MCP protocol error.\n');
  const transport = new StdioServerTransport(input, output, { maxBufferSize: 100_000 });
  await server.connect(transport);
  return server;
}

function isToolName(name: string): name is ToolName {
  return Object.hasOwn(xdTools, name);
}
