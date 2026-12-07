import { existsSync, readdirSync, statSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { readEnvSources } from '../../utils/ado/testManagementConfig';
import { createApp } from './app';
import { createSecrets } from './security';

/**
 * Starts the SM1 QA Workspace: one local Express process that serves the API and the built React UI.
 *   npm run sm1:ui       production build (rebuilt only when ui/ sources changed), strict CSP
 *   npm run sm1:ui:dev   Vite middleware with hot reload (development only)
 * Binds to 127.0.0.1 only. Stop with Ctrl+C.
 */

const HOST = '127.0.0.1';
const repoRoot = path.resolve(__dirname, '..', '..', '..');
const uiRoot = path.join(repoRoot, 'ui');
const distDir = path.join(uiRoot, 'dist');

function newestMtime(dir: string): number {
  let newest = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'e2e') continue;
    const p = path.join(dir, entry.name);
    newest = Math.max(newest, entry.isDirectory() ? newestMtime(p) : statSync(p).mtimeMs);
  }
  return newest;
}

async function buildUiIfStale(): Promise<void> {
  const index = path.join(distDir, 'index.html');
  if (existsSync(index) && statSync(index).mtimeMs >= newestMtime(uiRoot)) return;
  console.log('Building the UI (ui/ changed since the last build)...');
  const vite = await import('vite');
  await vite.build({ configFile: path.join(uiRoot, 'vite.config.mts'), root: uiRoot, logLevel: 'warn' });
}

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 5174;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1024 || n > 65535) throw new Error(`SM1_UI_PORT must be an integer between 1024 and 65535 (got "${raw}").`);
  return n;
}

function listen(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => { server.off('listening', onListening); reject(error); };
    const onListening = () => { server.off('error', onError); resolve((server.address() as AddressInfo).port); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });
}

async function main(): Promise<void> {
  const dev = process.argv.includes('--dev');
  // Environment first, then .env (only this key is used here).
  const firstPort = parsePort(readEnvSources(repoRoot).SM1_UI_PORT);
  const secrets = createSecrets();
  let port = firstPort;
  const allowedHosts = () => [`${HOST}:${port}`, `localhost:${port}`];

  if (!dev) await buildUiIfStale();
  const { app, jobs } = createApp({ repoRoot, secrets, allowedHosts, dev, staticDir: dev ? undefined : distDir });
  const server = http.createServer(app);

  if (dev) {
    const vite = await import('vite');
    const devServer = await vite.createServer({
      configFile: path.join(uiRoot, 'vite.config.mts'), root: uiRoot, appType: 'spa',
      server: { middlewareMode: true, hmr: { server } },
    });
    app.use(devServer.middlewares);
    server.on('close', () => { void devServer.close(); });
  }

  for (let attempt = 0; ; attempt += 1) {
    try { port = await listen(server, firstPort + attempt); break; } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EADDRINUSE' && attempt < 10 && firstPort + attempt < 65535) { console.warn(`Port ${firstPort + attempt} is in use; trying ${firstPort + attempt + 1}.`); continue; }
      if (code === 'EADDRINUSE') throw new Error(`Ports ${firstPort}-${firstPort + attempt} are all in use. Set SM1_UI_PORT to a free port.`);
      throw error;
    }
  }

  console.log('');
  console.log(`SM1 QA Workspace${dev ? ' (development mode)' : ''} is running on http://${HOST}:${port}/`);
  console.log('Open this one-time sign-in link in your browser (it sets a local session cookie; do not share it):');
  console.log(`  http://${HOST}:${port}/auth?token=${secrets.token}`);
  console.log('Press Ctrl+C to stop. Running Claude jobs are cancelled; a running publication stops before its next write phase.');

  let stopping = false;
  const shutdown = async () => {
    if (stopping) { console.log('Forced exit.'); process.exit(130); }
    stopping = true;
    console.log('\nStopping (press Ctrl+C again to force)...');
    for (const job of jobs.list()) if (job.state === 'queued' || job.state === 'running') jobs.cancel(job.jobId);
    const idle = await jobs.idle(120_000);
    if (!idle) console.warn('Jobs did not stop within 2 minutes; exiting anyway. Check the publication results and registry before retrying.');
    server.close(() => process.exit(0));
    server.closeAllConnections();
  };
  process.on('SIGINT', () => { void shutdown(); });
  process.on('SIGTERM', () => { void shutdown(); });
}

main().catch((error: unknown) => {
  console.error(`SM1 QA Workspace failed to start: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
