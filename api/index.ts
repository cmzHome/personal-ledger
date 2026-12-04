import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleNodeRequest } from '../server/node.js';

export default async function handler(request: IncomingMessage & { body?: unknown }, response: ServerResponse): Promise<void> {
  await handleNodeRequest(request, response);
}
