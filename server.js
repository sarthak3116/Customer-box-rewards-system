const fs = require('node:fs');
const path = require('node:path');
const { loadConfig } = require('./src/config');
const { openDb } = require('./src/db');
const { createApp } = require('./src/app');

const config = loadConfig();
fs.mkdirSync(config.dataDir, { recursive: true });
const db = openDb(path.join(config.dataDir, 'loyalty.db'));
const app = createApp({ config, db });

const server = app.listen(config.port, () => {
  console.log(`Customer page: http://localhost:${config.port}/`);
  console.log(`Admin page:    http://localhost:${config.port}/admin`);
  if (config.adminPasswordGenerated) {
    console.log(`ADMIN_PASSWORD is not set. Temporary admin password for this run: ${config.adminPassword}`);
  }
});

function shutdown() {
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
