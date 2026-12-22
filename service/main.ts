import { createServer } from 'node:http';
import { createServiceHost } from '@openchamber/sdk';
import { createStatusService } from './app.ts';

const port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
const token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? '';

if (!Number.isInteger(port) || port <= 0 || !token) {
  console.error('OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required');
  process.exit(1);
}

const serviceHost = createServiceHost({ env: process.env });
const service = createStatusService({
  token,
  readSettings: () => serviceHost.readSettings(),
  fetchImpl: fetch,
  env: process.env,
  notify: (input) => serviceHost.notify(input),
  logger: (message) => console.error(message),
});

const server = createServer(service.handle);

server.on('error', (error) => {
  console.error(`gitlab-mr service failed: ${error.message}`);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  console.log(`gitlab-mr service listening on 127.0.0.1:${port}`);
  service.startWatching();
});

function shutdown(): void {
  service.stopWatching();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
