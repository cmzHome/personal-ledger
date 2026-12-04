const { createSmokeServer } = require('./server.cjs');

const server = createSmokeServer();
server.listen(9000, '0.0.0.0', () => console.log('CloudBase smoke test listening on port 9000'));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
