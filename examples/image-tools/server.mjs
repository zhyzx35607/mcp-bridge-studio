import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const directory = path.dirname(fileURLToPath(import.meta.url));
const artwork = await Promise.all([
  ['copper-dawn.png', 'Copper dawn'],
  ['mint-orbit.png', 'Mint orbit'],
].map(async ([file, title]) => ({
  file,
  title,
  data: (await readFile(path.join(directory, 'assets', file))).toString('base64'),
})));

const server = new Server({ name: 'relay-image-examples', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: 'create_image_pair',
    description: 'Return two original, locally authored landscape images for preview and comparison.',
    inputSchema: {
      type: 'object',
      properties: { note: { type: 'string', description: 'A short note to include with the returned images.' } },
    },
  }],
}));
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name !== 'create_image_pair') {
    return { content: [{ type: 'text', text: `Unknown tool: ${request.params.name}` }], isError: true };
  }
  const note = typeof request.params.arguments?.note === 'string' ? request.params.arguments.note : '';
  return {
    content: [
      { type: 'text', text: note ? `Two original images${note ? ` · ${note}` : ''}` : 'Two original images are ready to preview.' },
      ...artwork.map((image) => ({ type: 'image', mimeType: 'image/png', data: image.data, _meta: { filename: image.file } })),
    ],
  };
});

await server.connect(new StdioServerTransport());
