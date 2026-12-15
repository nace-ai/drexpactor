/** The OpenCode plugin: `"plugin": ["@nace-ai/drexpactor"]` in opencode.json. See server.ts. */
import { tool } from '@opencode-ai/plugin';
import { server } from './server.ts';

export default { id: 'drexpactor', server: async (input: unknown) => server(input, tool) };
