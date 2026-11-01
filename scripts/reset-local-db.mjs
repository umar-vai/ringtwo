// Wipes the local D1 database, re-applies migrations and loads sample data.
import { execSync } from 'node:child_process';
import { rmSync } from 'node:fs';

rmSync('.wrangler/state/v3/d1', { recursive: true, force: true });
const run = (cmd) => execSync(cmd, { stdio: 'inherit' });
run('npx wrangler d1 migrations apply DB --local');
run('npx wrangler d1 execute DB --local --file=db/seed/sample.sql');
