/** The OpenCode plugin, for OpenCode 1 (`server`, see server.ts) and OpenCode 2 (`setup`, see v2.ts) alike: each
 * loads the half it knows. OpenCode 1's `tool` helper is imported only there, so OpenCode 2 does not need it. */
import { server } from './server.ts';
import { setup } from './v2.ts';

export default {
  id: 'drexpactor',
  server: async (input: unknown) => server(input, (await import('@opencode-ai/plugin')).tool),
  setup,
};
