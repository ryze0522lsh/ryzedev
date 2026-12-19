import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  KIT_SOURCE_ROOT,
  baseProcessEnv,
  closeServers,
  createGitRepoAsync,
  httpRequest,
  killProcessTree,
  parseJsonStrict,
  probeFreePort,
  runNodeAsync,
  sha256File,
  withBoardServer,
  withTempDir,
  writeTextFile,
  writeTreeFiles,
} from './helpers/e2e-helpers.mjs';
import { recommendModelTier } from '../../kit/tools/lib/steward-engine.mjs';

function runNodeRawAsync(scriptPath, args = [], opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: opts.cwd || process.cwd(),
      env: baseProcessEnv(opts.env || {}),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ status: typeof code === 'number' ? code : 1, stdout, stderr });
    });
  });
}

function fixtureImport(binding, pkg) {
  return `${'imp' + 'ort'} ${binding} from '${pkg}';`;
}

function fixtureRequire(pkg) {
  return `${'req' + 'uire'}('${pkg}')`;
}

function startTestServer(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve(addr && typeof addr === 'object' ? addr.port : 0);
    });
  });
}

async function withHubServer(repoDir, hubDir, fn) {
  const port = await probeFreePort();
  const hubScript = path.join(repoDir, '.dev-coach', 'scripts', 'hub.mjs');
  const child = spawn(process.execPath, [hubScript, '--port', String(port)], {
    cwd: repoDir,
    env: baseProcessEnv({ DEV_COACH_HUB_DIR: hubDir }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  try {
    const deadline = Date.now() + 15000;
    let ready = false;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`Hub exited early (${child.exitCode}): ${stderr || stdout}`);
      }
      try {
        const res = await httpRequest(`http://127.0.0.1:${port}/api/hub/summary`);
        if (res.status === 200) {
          ready = true;
          break;
        }
      } catch {
        // retry
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    assert.equal(ready, true, `Hub failed to start on port ${port}: ${stderr || stdout}`);
    return await fn({ port, baseUrl: `http://127.0.0.1:${port}` });
  } finally {
    await killProcessTree(child);
  }
}

test('P1 (PP-01): deploy-gate --probe-url catches CORS/header traps and --logs-file --logs-scrub redacts secrets', async () => {
  await withTempDir(async (tmpDir) => {
    const badServer = http.createServer((req, res) => {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Credentials': 'true',
      });
      res.end(JSON.stringify({ ok: true }));
    });
    const goodServer = http.createServer((req, res) => {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': 'https://app.example.com',
        'Access-Control-Allow-Credentials': 'true',
        Vary: 'Origin',
        'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
      });
      res.end(JSON.stringify({ ok: true }));
    });

    try {
      const badPort = await startTestServer(badServer);
      const goodPort = await startTestServer(goodServer);

      const probeTool = path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'deploy-gate.mjs');
      const badRes = await runNodeRawAsync(
        probeTool,
        ['--probe-url', `http://127.0.0.1:${badPort}/api/health`, '--target', tmpDir, '--json'],
        { cwd: tmpDir }
      );
      assert.equal(badRes.status, 1, `bad probe should fail P0: ${badRes.stdout}\n${badRes.stderr}`);
      const badJson = parseJsonStrict(badRes.stdout);
      assert.equal(badJson.ok, false);
      assert.ok(badJson.p0Count >= 1);
      assert.ok(
        badJson.findings.some((f) => f.id === 'DEPLOY-PROBE-CORS-WILDCARD-CREDS'),
        `expected DEPLOY-PROBE-CORS-WILDCARD-CREDS, got: ${JSON.stringify(badJson.findings)}`
      );
      assert.ok(
        badJson.findings.some((f) => f.id === 'DEPLOY-PROBE-CORS-VARY' || f.id === 'DEPLOY-PROBE-HTTP-REDIRECT')
      );

      const goodDir = path.join(tmpDir, 'good-app');
      fs.mkdirSync(goodDir, { recursive: true });
      writeTextFile(path.join(goodDir, 'package.json'), JSON.stringify({ name: 'good-app', version: '1.0.0' }));
      const goodRes = await runNodeAsync(
        probeTool,
        ['--probe-url', `http://127.0.0.1:${goodPort}/api/health`, '--target', goodDir, '--json'],
        { cwd: goodDir }
      );
      assert.equal(goodRes.status, 0, `good probe should pass P0s: ${goodRes.stdout}\n${goodRes.stderr}`);
      const goodJson = parseJsonStrict(goodRes.stdout);
      assert.equal(goodJson.ok, true);
      assert.equal(goodJson.p0Count, 0);

      // Logs scrubbing
      const logPath = path.join(tmpDir, 'deploy.log');
      const fakeOpenAiKey = `sk-test-${'A'.repeat(24)}`;
      const fakeGhpToken = `ghp_${'B'.repeat(36)}`;
      fs.writeFileSync(
        logPath,
        [
          '2026-12-18 INFO Booting server',
          `2026-12-18 ERROR Upstream failed key=${fakeOpenAiKey} token=${fakeGhpToken}`,
          '2026-12-18 WARN Header Authorization: Bearer super-secret-jwt-value-12345',
        ].join('\n'),
        'utf8'
      );

      const logRes = await runNodeAsync(
        probeTool,
        ['--logs-file', logPath, '--logs-scrub', '--target', goodDir, '--json'],
        { cwd: goodDir }
      );
      assert.equal(logRes.status, 0, `logs-scrub should exit 0: ${logRes.stdout}\n${logRes.stderr}`);
      const logJson = parseJsonStrict(logRes.stdout);
      assert.equal(logJson.ok, true);
      assert.ok(logJson.logs && Array.isArray(logJson.logs.scrubbedSummary));
      const scrubbedPreview = logJson.logs.scrubbedSummary.join('\n');
      assert.equal(scrubbedPreview.includes(fakeOpenAiKey), false);
      assert.equal(scrubbedPreview.includes(fakeGhpToken), false);
      assert.equal(scrubbedPreview.includes('super-secret-jwt-value-12345'), false);
      assert.ok(scrubbedPreview.includes('<REDACTED>'));
      assert.ok(logJson.logs.redactionCount >= 2);
    } finally {
      await closeServers([badServer, goodServer]);
    }
  });
});

test('P1 (PP-02): db-guard staging-dry-run verifies SQLite up->down->up + checksum restore and blocks irreversible migrations', async () => {
  await withTempDir(async (tmpDir) => {
    const dbGuardTool = path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'db-guard.mjs');

    const okApp = path.join(tmpDir, 'ok-db-app');
    fs.mkdirSync(path.join(okApp, 'prisma', 'migrations', '001_init'), { recursive: true });
    fs.mkdirSync(path.join(okApp, 'data'), { recursive: true });
    const sqliteFile = path.join(okApp, 'data', 'staging.db');
    fs.writeFileSync(sqliteFile, Buffer.alloc(0));

    writeTextFile(
      path.join(okApp, 'prisma/migrations/001_init/up.sql'),
      'CREATE TABLE items (id INTEGER PRIMARY KEY, title TEXT NOT NULL);\nCREATE INDEX idx_items_title ON items(title);\n'
    );
    writeTextFile(
      path.join(okApp, 'prisma/migrations/001_init/down.sql'),
      'DROP INDEX IF EXISTS idx_items_title;\nDROP TABLE IF EXISTS items;\n'
    );

    const beforeSha = sha256File(sqliteFile);
    const okRes = await runNodeAsync(
      dbGuardTool,
      [
        'staging-dry-run',
        '--db',
        sqliteFile,
        '--dir',
        path.join(okApp, 'prisma', 'migrations'),
        '--target',
        okApp,
        '--json',
      ],
      { cwd: okApp }
    );
    assert.equal(okRes.status, 0, `staging-dry-run should pass: ${okRes.stdout}\n${okRes.stderr}`);
    const okJson = parseJsonStrict(okRes.stdout);
    assert.equal(okJson.ok, true);
    assert.equal(okJson.subcommand, 'staging-dry-run');
    assert.equal(okJson.snapshotRestoreVerified, true);
    assert.equal(okJson.tempStagingCleaned, true);
    assert.equal(okJson.migrationsTested, 1);
    assert.equal(sha256File(sqliteFile), beforeSha, 'original SQLite file must stay untouched');
    if (okJson.backend === 'node:sqlite') {
      assert.ok(okJson.chainTrace.some((t) => t.step === 'up-1'));
      assert.ok(okJson.chainTrace.some((t) => t.step === 'down'));
      assert.ok(okJson.chainTrace.some((t) => t.step === 'up-2'));
    }

    const badApp = path.join(tmpDir, 'bad-db-app');
    fs.mkdirSync(path.join(badApp, 'prisma', 'migrations', '002_irrev'), { recursive: true });
    fs.mkdirSync(path.join(badApp, 'data'), { recursive: true });
    const badDb = path.join(badApp, 'data', 'staging.db');
    fs.writeFileSync(badDb, Buffer.alloc(0));
    writeTextFile(path.join(badApp, 'prisma/migrations/002_irrev/up.sql'), 'DROP TABLE legacy_users;\n');

    const badRes = await runNodeRawAsync(
      dbGuardTool,
      [
        'staging-dry-run',
        '--db',
        badDb,
        '--dir',
        path.join(badApp, 'prisma', 'migrations'),
        '--target',
        badApp,
        '--json',
      ],
      { cwd: badApp }
    );
    assert.equal(badRes.status, 1, `irreversible staging-dry-run must fail: ${badRes.stdout}`);
    const badJson = parseJsonStrict(badRes.stdout);
    assert.equal(badJson.ok, false);
  });
});

test('P1 (PP-03): security-gate --probe-url catches unauth SEC-AUTH and cross-user SEC-IDOR, passes authenticated isolated routes', async () => {
  await withTempDir(async (tmpDir) => {
    const tokenA = 'Bearer token-user-a';
    const tokenB = 'Bearer token-user-b';

    const vulnServer = http.createServer((req, res) => {
      const urlPath = (req.url || '').split('?')[0];
      if (urlPath === '/api/admin/secrets') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ leaked: true }));
        return;
      }
      if (urlPath === '/api/orders/userB-1' || urlPath === '/api/orders/userA-1') {
        const auth = req.headers.authorization || '';
        if (!auth) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ orderId: urlPath.split('/').pop(), owner: 'userB' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const secureServer = http.createServer((req, res) => {
      const urlPath = (req.url || '').split('?')[0];
      const auth = req.headers.authorization || '';
      const baseHeaders = {
        'Content-Type': 'application/json',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'self'",
      };
      if (!auth) {
        res.writeHead(401, baseHeaders);
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      if (urlPath === '/api/orders/userB-1' && auth === tokenA) {
        res.writeHead(403, baseHeaders);
        res.end(JSON.stringify({ error: 'forbidden' }));
        return;
      }
      if (urlPath === '/api/admin/secrets' || urlPath === '/api/orders/userA-1' || urlPath === '/api/orders/userB-1') {
        res.writeHead(200, baseHeaders);
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404, baseHeaders);
      res.end();
    });

    try {
      const vulnPort = await startTestServer(vulnServer);
      const securePort = await startTestServer(secureServer);

      const routesManifest = path.join(tmpDir, 'routes.json');
      fs.writeFileSync(
        routesManifest,
        JSON.stringify([
          { method: 'GET', path: '/api/admin/secrets', authRequired: true },
          {
            method: 'GET',
            path: '/api/orders/userA-1',
            userBPath: '/api/orders/userB-1',
            authRequired: true,
          },
        ]),
        'utf8'
      );

      const secTool = path.join(KIT_SOURCE_ROOT, 'qa-kit', 'tools', 'security-gate.mjs');
      const vulnRes = await runNodeRawAsync(
        secTool,
        [
          '--probe-url',
          `http://127.0.0.1:${vulnPort}`,
          '--routes',
          routesManifest,
          '--auth-a',
          tokenA,
          '--auth-b',
          tokenB,
          '--dynamic-only',
          '--target',
          tmpDir,
          '--json',
        ],
        { cwd: tmpDir }
      );
      assert.equal(vulnRes.status, 1, `vulnerable routes must fail: ${vulnRes.stdout}`);
      const vulnJson = parseJsonStrict(vulnRes.stdout);
      assert.equal(vulnJson.ok, false);
      assert.ok(vulnJson.findings.some((f) => (f.rule || f.id) === 'SEC-AUTH'), 'expected SEC-AUTH finding');
      assert.ok(vulnJson.findings.some((f) => (f.rule || f.id) === 'SEC-IDOR'), 'expected SEC-IDOR finding');

      const secRes = await runNodeAsync(
        secTool,
        [
          '--probe-url',
          `http://127.0.0.1:${securePort}`,
          '--routes',
          routesManifest,
          '--auth-a',
          tokenA,
          '--auth-b',
          tokenB,
          '--dynamic-only',
          '--target',
          tmpDir,
          '--json',
        ],
        { cwd: tmpDir }
      );
      assert.equal(secRes.status, 0, `secure routes should pass: ${secRes.stdout}\n${secRes.stderr}`);
      const secJson = parseJsonStrict(secRes.stdout);
      assert.equal(secJson.ok, true);
      assert.equal(secJson.p0Count, 0);
    } finally {
      await closeServers([vulnServer, secureServer]);
    }
  });
});

test('P1 (PP-04): doctor --check-3p flags insecure webhook and frontend AK/SK leak with <REDACTED>', async () => {
  await withTempDir(async (tmpDir) => {
    const appDir = path.join(tmpDir, '3p-app');
    const akVal = `LTAI5t${'X'.repeat(16)}`;
    writeTreeFiles(appDir, {
      'package.json': JSON.stringify({ name: '3p-app', version: '1.0.0', dependencies: { stripe: '^14.0.0' } }),
      '.env': `NEXT_PUBLIC_OSS_ACCESS_KEY_SECRET=${akVal}\nSTRIPE_SECRET_KEY=sk_test_${'Z'.repeat(24)}\n`,
      'src/api/webhooks/stripe.js': [
        'export async function handleWebhook(req, res) {',
        '  // missing signature check',
        '  const payload = JSON.parse(req.body);',
        '  return res.json({ received: payload.type });',
        '}',
      ].join('\n'),
    });

    const doctorTool = path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'doctor.mjs');
    const res = await runNodeRawAsync(
      doctorTool,
      ['--check-3p', '--skip-net', '--no-hub', '--target', appDir, '--json'],
      { cwd: appDir }
    );
    assert.equal(res.status, 1, `doctor --check-3p should fail on P0 leaks: ${res.stdout}`);
    assert.equal(res.stdout.includes(akVal), false, 'raw AK must be redacted in doctor output');
    const json = parseJsonStrict(res.stdout);
    assert.equal(json.ok, false);
    assert.equal(json.thirdParty.hasThirdPartyIntegrations, true);
    const ids = json.thirdParty.findings.map((f) => f.id);
    assert.ok(ids.includes('3P-STORAGE-FRONTEND-AKSK'), `expected 3P-STORAGE-FRONTEND-AKSK, got ${ids}`);
    assert.ok(ids.includes('3P-WEBHOOK-SIG'), `expected 3P-WEBHOOK-SIG, got ${ids}`);
    assert.ok(ids.includes('3P-WEBHOOK-IDEMPOTENCY'), `expected 3P-WEBHOOK-IDEMPOTENCY, got ${ids}`);
    assert.ok(JSON.stringify(json).includes('<REDACTED>'));
  });
});

test('P1 (PP-05): visual-audit catches 3-viewport overflow/contrast/hit-target and board + hub persist preview annotations', async () => {
  await withTempDir(async (tmpDir) => {
    const repoDir = path.join(tmpDir, 'visual-repo');
    const hubDir = path.join(tmpDir, 'hub-home');
    await createGitRepoAsync(repoDir, { 'src/app.js': 'export const app = 1;\n' });
    await runNodeAsync(
      path.join(KIT_SOURCE_ROOT, 'scripts', 'bootstrap.mjs'),
      ['--target', repoDir, '--agents', 'cursor,codex'],
      { cwd: KIT_SOURCE_ROOT, env: { DEV_COACH_HUB_DIR: hubDir } }
    );

    const badHtml = path.join(repoDir, 'bad-prototype.html');
    fs.writeFileSync(
      badHtml,
      `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<style>
  body { background-color: #ffffff; color: #111111; font-size: 16px; }
  .hero-wide { width: 900px; background-color: #ffffff; }
  .faint-note { color: #dddddd; background-color: #ffffff; }
  .tiny-btn { width: 18px; height: 18px; font-size: 10px; }
</style>
</head>
<body>
  <div class="hero-wide">Wide box overflowing mobile viewport</div>
  <p class="faint-note">Very low contrast unreadable note</p>
  <button class="tiny-btn">x</button>
</body>
</html>`,
      'utf8'
    );

    const visualAuditTool = path.join(KIT_SOURCE_ROOT, 'qa-kit', 'tools', 'visual-audit.mjs');
    const vaRes = await runNodeRawAsync(
      visualAuditTool,
      ['--html', badHtml, '--viewports', '375,768,1440', '--no-playwright', '--target', repoDir, '--json'],
      { cwd: repoDir }
    );
    assert.equal(vaRes.status, 1, `bad visual audit should exit 1: ${vaRes.stdout}`);
    const vaJson = parseJsonStrict(vaRes.stdout);
    assert.equal(vaJson.ok, false);
    assert.equal(vaJson.viewports.length, 3);
    const vaIds = vaJson.findings.map((f) => f.rule || f.id);
    assert.ok(vaIds.includes('VIS-OVERFLOW'), `expected VIS-OVERFLOW, got ${vaIds}`);
    assert.ok(vaIds.includes('VIS-CONTRAST'), `expected VIS-CONTRAST, got ${vaIds}`);
    assert.ok(vaIds.includes('VIS-HIT-TARGET'), `expected VIS-HIT-TARGET, got ${vaIds}`);
    assert.ok(fs.existsSync(path.join(repoDir, 'qa', 'reports', 'artifacts', 'visual-audit-latest.json')));

    writeTextFile(
      path.join(repoDir, 'specs/features/demo-ui/prototype.html'),
      '<!DOCTYPE html><html><head><title>Demo</title></head><body><main><h1>Demo UI</h1></main></body></html>'
    );

    const leakedSecret = `sk-board-${'S'.repeat(24)}`;
    // 1. Standalone board.mjs /api/preview/:slug/annotations
    await withBoardServer(repoDir, async ({ url }) => {
      const postRes = await httpRequest(`${url}/api/preview/demo-ui/annotations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          selector: '#submit-btn',
          comment: `Adjust padding and hide ${leakedSecret}`,
          viewport: '375x812',
          severity: 'P1',
        }),
      });
      assert.equal(postRes.status, 200);
      const postJson = parseJsonStrict(postRes.body);
      assert.equal(postJson.ok, true);
      assert.equal(postJson.annotations.length, 1);

      const getRes = await httpRequest(`${url}/api/preview/demo-ui/annotations`);
      assert.equal(getRes.status, 200);
      const getJson = parseJsonStrict(getRes.body);
      assert.equal(getJson.annotations.length, 1);
      assert.equal(getRes.body.includes(leakedSecret), false);
    });

    const inboxPath = path.join(repoDir, '.dev-coach', 'steward-inbox.json');
    assert.ok(fs.existsSync(inboxPath));
    const inboxRaw = fs.readFileSync(inboxPath, 'utf8');
    assert.equal(inboxRaw.includes(leakedSecret), false, 'steward-inbox.json must scrub secrets');
    assert.ok(inboxRaw.includes('<REDACTED>'));

    // 2. Shared hub.mjs /api/preview/:slug/annotations
    await withHubServer(repoDir, hubDir, async ({ baseUrl }) => {
      const postHub = await httpRequest(`${baseUrl}/api/preview/demo-ui/annotations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          selector: '.header-nav',
          comment: 'Hub annotation persisted cleanly',
          viewport: '1440x900',
        }),
      });
      assert.equal(postHub.status, 200);
      const hubJson = parseJsonStrict(postHub.body);
      assert.equal(hubJson.ok, true);
      assert.ok(hubJson.annotations.length >= 2);
    });
  });
});

test('P1 (PP-06): version-guard live-docs caches scrubbed specs/current/api-docs-*.md from local mock registry', async () => {
  await withTempDir(async (tmpDir) => {
    const fakeToken = `ghp_${'M'.repeat(36)}`;
    const mockRegistry = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          name: 'mock-sdk',
          'dist-tags': { latest: '4.2.0' },
          versions: {
            '4.2.0': {
              version: '4.2.0',
              description: `SDK docs with secret token=${fakeToken} and https://user:pass@private.internal/repo`,
              exports: { '.': './dist/index.mjs', './client': './dist/client.mjs' },
              engines: { node: '>=18' },
              repository: { url: 'https://github.com/example/mock-sdk.git' },
            },
          },
          readme: `# mock-sdk\n\nAuth sample: Authorization: Bearer ${fakeToken}\n`,
        })
      );
    });

    try {
      const regPort = await startTestServer(mockRegistry);
      const appDir = path.join(tmpDir, 'live-docs-app');
      fs.mkdirSync(appDir, { recursive: true });
      writeTextFile(
        path.join(appDir, 'package.json'),
        JSON.stringify({ name: 'live-docs-app', dependencies: { 'mock-sdk': '^4.2.0' } })
      );

      const vgTool = path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'version-guard.mjs');
      const res = await runNodeAsync(
        vgTool,
        [
          'live-docs',
          '--pkg',
          'mock-sdk',
          '--version',
          '4.2.0',
          '--registry-url',
          `http://127.0.0.1:${regPort}`,
          '--target',
          appDir,
          '--json',
        ],
        { cwd: appDir }
      );
      assert.equal(res.status, 0, `live-docs should exit 0: ${res.stdout}\n${res.stderr}`);
      const json = parseJsonStrict(res.stdout);
      assert.equal(json.ok, true);
      const cachedDocPath = path.join(appDir, 'specs', 'current', 'api-docs-mock-sdk.md');
      assert.ok(fs.existsSync(cachedDocPath), 'expected cached specs/current/api-docs-mock-sdk.md');
      const docContent = fs.readFileSync(cachedDocPath, 'utf8');
      assert.equal(docContent.includes(fakeToken), false, 'raw token must be scrubbed in cached doc');
      assert.equal(docContent.includes('user:pass@private.internal'), false, 'URI creds must be scrubbed');
      assert.ok(docContent.includes('<REDACTED>'));
    } finally {
      await closeServers([mockRegistry]);
    }
  });
});

test('P2 (PP-04): packaging-gate validates desktop and extension-mv3 platforms (blocking violations and passing compliant fixtures)', async () => {
  await withTempDir(async (tmpDir) => {
    const pkgGateTool = path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'packaging-gate.mjs');

    const badMulti = path.join(tmpDir, 'bad-multi');
    writeTreeFiles(badMulti, {
      'package.json': JSON.stringify({
        name: 'bad-multi',
        version: '1.0.0',
        dependencies: { electron: '^30.0.0', 'electron-updater': '^6.0.0' },
        build: { appId: 'com.example.bad', publish: [{ provider: 'github' }] },
      }),
      'electron/main.js': [
        `const { BrowserWindow } = ${fixtureRequire('electron')};`,
        `new BrowserWindow({ webPreferences: { nodeIntegration: true, contextIsolation: false } });`,
      ].join('\n'),
      'manifest.json': JSON.stringify({
        manifest_version: 3,
        name: 'Bad Ext',
        version: '1.0.0',
        browser_action: { default_popup: 'popup.html' },
        content_security_policy: "script-src 'self' 'unsafe-eval'; object-src 'self'",
      }),
      'popup.html': '<!DOCTYPE html><html><body><div>popup</div></body></html>',
    });

    const badRes = await runNodeRawAsync(
      pkgGateTool,
      ['--platform', 'desktop,extension-mv3', '--target', badMulti, '--json'],
      { cwd: badMulti }
    );
    assert.equal(badRes.status, 1, `bad packaging fixture should fail: ${badRes.stdout}`);
    const badJson = parseJsonStrict(badRes.stdout);
    assert.equal(badJson.ok, false);
    assert.deepEqual(badJson.platforms, ['desktop', 'extension-mv3']);
    const badIds = badJson.findings.map((f) => f.id);
    assert.ok(badIds.includes('PKG-DESKTOP-NODE-INTEGRATION'));
    assert.ok(badIds.includes('PKG-DESKTOP-CONTEXT-ISOLATION'));
    assert.ok(badIds.includes('PKG-MV3-LEGACY-KEYS'));
    assert.ok(badIds.includes('PKG-MV3-CSP-FORMAT'));

    const goodMulti = path.join(tmpDir, 'good-multi');
    writeTreeFiles(goodMulti, {
      'package.json': JSON.stringify({
        name: 'good-multi',
        version: '1.0.0',
        dependencies: { electron: '^30.0.0' },
        build: {
          appId: 'com.example.good',
          win: { certificateFile: 'certs/win-release.pfx', publisherName: 'Example Corp' },
          mac: { identity: 'Developer ID Application: Example Corp (ABCDE12345)' },
        },
      }),
      'electron/main.js': [
        `const { app, BrowserWindow } = ${fixtureRequire('electron')};`,
        `const path = require('node:path');`,
        `const dbPath = path.join(app.getPath('userData'), 'app.db');`,
        `new BrowserWindow({ webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true, allowRunningInsecureContent: false } });`,
      ].join('\n'),
      'index.html': `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; object-src 'none'"></head><body>desktop</body></html>`,
      'extension/manifest.json': JSON.stringify({
        manifest_version: 3,
        name: 'Good Ext',
        version: '1.0.0',
        action: { default_popup: 'popup.html' },
        background: { service_worker: 'sw.js' },
        permissions: ['storage'],
        content_security_policy: {
          extension_pages: "script-src 'self'; object-src 'self'",
        },
      }),
      'extension/sw.js': 'chrome.runtime.onInstalled.addListener(() => {});\n',
      'extension/popup.html': '<!DOCTYPE html><html><body>ok</body></html>',
    });

    const goodRes = await runNodeAsync(
      pkgGateTool,
      ['--platform', 'desktop,extension-mv3', '--target', goodMulti, '--json'],
      { cwd: goodMulti }
    );
    assert.equal(goodRes.status, 0, `good packaging fixture should pass: ${goodRes.stdout}\n${goodRes.stderr}`);
    const goodJson = parseJsonStrict(goodRes.stdout);
    assert.equal(goodJson.ok, true);
    assert.equal(goodJson.summary.p0Count, 0);
  });
});

test('P2 (PP-09): perf-and-arch-check blocks circular deps, complexity, bundle regression, N+1 loops, and memory leaks while passing clean code', async () => {
  await withTempDir(async (tmpDir) => {
    const perfTool = path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'perf-and-arch-check.mjs');

    const badPerfDir = path.join(tmpDir, 'bad-perf');
    const manyBranches = Array.from({ length: 18 }, (_, i) => `if (x === ${i}) sum += ${i};`).join('\n  ');
    const bundleText = 'x'.repeat(25 * 1024);
    writeTreeFiles(badPerfDir, {
      'package.json': JSON.stringify({ name: 'bad-perf', type: 'module' }),
      'src/a.mjs': `${fixtureImport('{ b }', './b.mjs')}\nexport const a = () => b();\n`,
      'src/b.mjs': `${fixtureImport('{ a }', './a.mjs')}\nexport const b = () => 1;\n`,
      'src/complex.mjs': `export function overloaded(x) {\n  let sum = 0;\n  ${manyBranches}\n  return sum;\n}\n`,
      'src/nplus1.mjs': [
        'export async function loadUsers(ids, db) {',
        '  const out = [];',
        '  for (const id of ids) {',
        '    out.push(await db.user.findUnique({ where: { id } }));',
        '  }',
        '  return out;',
        '}',
      ].join('\n'),
      'src/leak.mjs': [
        'export function startPoller(fn) {',
        '  return setInterval(() => fn(), 1000);',
        '}',
      ].join('\n'),
      'dist/app.js': bundleText,
    });

    const baselinePath = path.join(tmpDir, 'bundle-baseline.json');
    fs.writeFileSync(baselinePath, JSON.stringify({ totalKb: 5, files: { 'dist/app.js': 5 } }), 'utf8');

    const badRes = await runNodeRawAsync(
      perfTool,
      [
        '--check-budgets',
        '--check-bundle',
        '--probe-n-plus-one',
        '--probe-memory',
        '--baseline',
        baselinePath,
        '--max-bundle-kb',
        '10',
        '--target',
        badPerfDir,
        '--json',
      ],
      { cwd: badPerfDir }
    );
    assert.equal(badRes.status, 1, `bad perf project should fail: ${badRes.stdout}`);
    const badJson = parseJsonStrict(badRes.stdout);
    assert.equal(badJson.ok, false);
    const badIds = badJson.findings.map((f) => f.id);
    assert.ok(badIds.includes('ARCH-CIRCULAR-DEPENDENCY'), `expected ARCH-CIRCULAR-DEPENDENCY, got ${badIds}`);
    assert.ok(badIds.includes('ARCH-COMPLEXITY-BUDGET'), `expected ARCH-COMPLEXITY-BUDGET, got ${badIds}`);
    assert.ok(badIds.includes('PERF-N-PLUS-ONE'), `expected PERF-N-PLUS-ONE, got ${badIds}`);
    assert.ok(badIds.includes('MEM-TIMER-LEAK'), `expected MEM-TIMER-LEAK, got ${badIds}`);
    assert.ok(
      badIds.some((id) => id.startsWith('BUNDLE-')),
      `expected bundle breach finding, got ${badIds}`
    );

    const runtimeProbe = path.join(badPerfDir, 'runtime-probe.mjs');
    fs.writeFileSync(
      runtimeProbe,
      [
        'const leaked = [];',
        'export function run() {',
        '  const t = setInterval(() => {}, 60000);',
        '  leaked.push(t);',
        '}',
      ].join('\n'),
      'utf8'
    );
    const probeRes = await runNodeRawAsync(
      perfTool,
      ['--probe-memory', '--probe-script', runtimeProbe, '--target', badPerfDir, '--json'],
      { cwd: badPerfDir }
    );
    assert.equal(probeRes.status, 1, `runtime probe should flag activeResourceDelta: ${probeRes.stdout}`);
    const probeJson = parseJsonStrict(probeRes.stdout);
    assert.ok(probeJson.memory.runtimeProbe.findings.some((f) => f.id === 'MEM-RUNTIME-HANDLE-LEAK'));

    const cleanPerfDir = path.join(tmpDir, 'clean-perf');
    writeTreeFiles(cleanPerfDir, {
      'package.json': JSON.stringify({ name: 'clean-perf', type: 'module' }),
      'src/math.mjs': 'export function add(a, b) { return a + b; }\n',
      'src/batch.mjs': [
        'export async function loadUsers(ids, db) {',
        '  return Promise.all(ids.map((id) => db.user.findUnique({ where: { id } })));',
        '}',
      ].join('\n'),
      'dist/app.js': 'console.log("ok");\n',
    });

    const cleanRes = await runNodeAsync(
      perfTool,
      ['--check-budgets', '--check-bundle', '--probe-n-plus-one', '--probe-memory', '--target', cleanPerfDir, '--json'],
      { cwd: cleanPerfDir }
    );
    assert.equal(cleanRes.status, 0, `clean perf project should pass: ${cleanRes.stdout}\n${cleanRes.stderr}`);
    const cleanJson = parseJsonStrict(cleanRes.stdout);
    assert.equal(cleanJson.ok, true);
    assert.equal(cleanJson.findings.length, 0);
  });
});

test('P2 (PP-07): steward-engine recommendModelTier enforces S/M/L routing consistency and rework anti-downgrade escalation', () => {
  const sRoute = recommendModelTier({
    filesCount: 1,
    churnLines: 18,
    reworkCount: 0,
    lane: 'fast',
    summary: 'Update button copy',
  });
  assert.equal(sRoute.complexity, 'S');
  assert.equal(sRoute.recommendedModelTier, 'light');
  assert.equal(sRoute.downgradedBlocked, false);

  const mRoute = recommendModelTier({
    filesCount: 4,
    churnLines: 140,
    reworkCount: 0,
    lane: 'standard',
    summary: 'Add order filter API',
  });
  assert.equal(mRoute.complexity, 'M');
  assert.equal(mRoute.recommendedModelTier, 'standard');

  const lRoute = recommendModelTier({
    filesCount: 2,
    churnLines: 60,
    reworkCount: 0,
    hasSecurityChange: true,
    hasDbMigration: true,
    summary: 'Auth migration',
  });
  assert.equal(lRoute.complexity, 'L');
  assert.equal(lRoute.recommendedModelTier, 'reasoning');

  const rework1 = recommendModelTier({
    filesCount: 1,
    churnLines: 10,
    reworkCount: 1,
    summary: 'Retry fix',
  });
  assert.equal(rework1.complexity, 'M');
  assert.equal(rework1.recommendedModelTier, 'standard');
  assert.equal(rework1.downgradedBlocked, true);

  const rework2 = recommendModelTier({
    filesCount: 1,
    churnLines: 10,
    reworkCount: 2,
    summary: 'Second retry',
  });
  assert.equal(rework2.complexity, 'L');
  assert.equal(rework2.recommendedModelTier, 'reasoning');
  assert.equal(rework2.escalatedFrom, 'S');
});
