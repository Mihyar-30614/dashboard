const path = require('node:path');
const { promisify } = require('node:util');
const run = promisify(require('node:child_process').execFile);
const root = path.resolve(__dirname, '..');
require(require.resolve('dotenv', { paths: [path.join(root, 'server')] })).config({ path: path.join(root, '.env'), quiet: true });
const { backupDatabase } = require('./backup.cjs');
async function verify(file) {
  try {
    await run('bash', [path.join(__dirname, 'verify-backup.sh'), file]);
  } catch {
    console.error('Restore verification failed. Previous backups retained.');
    throw new Error('Verification failed');
  }
}
backupDatabase({ verify, directory: process.argv[2] || path.join(root, 'backups/database'), prefix: 'dashboard', env: { DB_USER: 'dashboard', ...process.env } })
  .then(file => console.log(`Backup restored, verified and published: ${file}`))
  .catch(() => { console.error('Database backup or retention failed; check PostgreSQL access, client version and directory permissions.'); process.exitCode = 1; });
