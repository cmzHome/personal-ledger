import { createServer } from 'node:http';
import { handleNodeRequest } from './node.js';

const server = createServer((request, response) => { void handleNodeRequest(request, response); });
server.listen(8787, '127.0.0.1', () => console.log('Supabase API ready on http://127.0.0.1:8787'));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
