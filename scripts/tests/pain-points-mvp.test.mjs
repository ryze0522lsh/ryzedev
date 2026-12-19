import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  IS_WIN,
  KIT_SOURCE_ROOT,
  closeServers,
  createGitRepoAsync,
  parseJsonStrict,
  runNodeAsync,
  sha256File,
  tryOccupyPort,
  withTempDir,
  writeTextFile,
  writeTreeFiles,
} from './helpers/e2e-helpers.mjs';

function toolScript(relFromRoot) {
  return path.join(KIT_SOURCE_ROOT, ...relFromRoot.split('/'));
}

function fixtureImport(bindings, pkgName) {
  return `${'imp' + 'ort'} ${bindings} from "${pkgName}";`;
}

describe('MVP Pain-Point Guards (PP-01, PP-02, PP-03, PP-05, PP-06, PP-08, PP-09)', { concurrency: 3 }, () => {
  it('PP-01 (deploy-gate.mjs): blocks vercel.json+SQLite & CORS wildcard+credentials, passes valid PostgreSQL/volume config', async () => {
    await withTempDir('dck-pp01-', async (tmp) => {
      const deployGate = toolScript('kit/tools/deploy-gate.mjs');

      // 1. vercel.json + SQLite -> ephemeral-sqlite P0 trap, exit 1
      const ephemeralProj = path.join(tmp, 'vercel-sqlite');
      writeTreeFiles(ephemeralProj, {
        'package.json': JSON.stringify({
          name: 'ephemeral-app',
          dependencies: { 'better-sqlite3': '^11.0.0' },
        }),
        'vercel.json': JSON.stringify({ version: 2 }),
        'src/db.js': `${fixtureImport('Database', 'better-sqlite3')}\nexport const db = new Database("./dev.db");\n`,
      });
      const trapRes = await runNodeAsync(deployGate, ['--target', ephemeralProj, '--json'], {
        cwd: KIT_SOURCE_ROOT,
        expectFailure: true,
      });
      assert.equal(trapRes.status, 1);
      const trapJson = parseJsonStrict(trapRes.stdout, 'deploy-gate ephemeral-sqlite');
      assert.equal(trapJson.ok, false);
      assert.equal(trapJson.storageTrap, 'ephemeral-sqlite');
      assert.ok(trapJson.p0Count >= 1);
      assert.ok(trapJson.findings.some((f) => f.severity === 'P0' && f.storageTrap === 'ephemeral-sqlite'));

      // 2. CORS * + credentials: true -> DEPLOY-CORS-001 P0, exit 1
      const corsProj = path.join(tmp, 'cors-conflict');
      writeTreeFiles(corsProj, {
        'package.json': JSON.stringify({ name: 'cors-app', dependencies: { express: '^4.19.0', cors: '^2.8.5' } }),
        'src/server.js': [
          fixtureImport('express', 'express'),
          fixtureImport('cors', 'cors'),
          'const app = express();',
          'app.use(cors({ origin: "*", credentials: true }));',
        ].join('\n'),
      });
      const corsRes = await runNodeAsync(deployGate, ['--check-cors-tls', '--target', corsProj, '--json'], {
        cwd: KIT_SOURCE_ROOT,
        expectFailure: true,
      });
      assert.equal(corsRes.status, 1);
      const corsJson = parseJsonStrict(corsRes.stdout, 'deploy-gate cors conflict');
      assert.equal(corsJson.ok, false);
      assert.ok(corsJson.p0Count >= 1);
      assert.ok(corsJson.findings.some((f) => f.id === 'DEPLOY-CORS-001' && f.severity === 'P0'));

      // 3. Valid PostgreSQL / Docker with persistent VOLUME + explicit origin CORS -> exit 0
      const validProj = path.join(tmp, 'valid-pg-docker');
      writeTreeFiles(validProj, {
        'package.json': JSON.stringify({ name: 'valid-app', dependencies: { pg: '^8.12.0', express: '^4.19.0' } }),
        'Dockerfile': 'FROM node:20-alpine\nVOLUME /app/data\nCMD ["node", "src/server.js"]\n',
        '.gitignore': '.env\nnode_modules/\n',
        '.env.example': 'DATABASE_URL=postgres://user:pass@db:5432/app\nALLOWED_ORIGIN=https://app.example.com\n',
        '.env': 'DATABASE_URL=postgres://user:RealPass99!@db.internal:5432/app\nALLOWED_ORIGIN=https://app.example.com\n',
        'src/server.js': [
          fixtureImport('express', 'express'),
          'const app = express();',
          'app.set("trust proxy", 1);',
          'app.use((req, res, next) => {',
          '  res.setHeader("Access-Control-Allow-Origin", process.env.ALLOWED_ORIGIN);',
          '  res.setHeader("Access-Control-Allow-Credentials", "true");',
          '  next();',
          '});',
        ].join('\n'),
      });
      const passRes = await runNodeAsync(deployGate, ['--target', validProj, '--json'], {
        cwd: KIT_SOURCE_ROOT,
      });
      assert.equal(passRes.status, 0);
      const passJson = parseJsonStrict(passRes.stdout, 'deploy-gate valid pg');
      assert.equal(passJson.ok, true);
      assert.equal(passJson.storageTrap, null);
      assert.equal(passJson.p0Count, 0);
    });
  });

  it('PP-02 (db-guard.mjs): blocks destructive DDL/reset, creates SHA-256 SQLite snapshots, verifies migration reversibility', async () => {
    await withTempDir('dck-pp02-', async (tmp) => {
      const dbGuard = toolScript('kit/tools/db-guard.mjs');
      const proj = path.join(tmp, 'db-proj');
      fs.mkdirSync(proj, { recursive: true });

      // 1. Destructive commands blocked with exit 1
      for (const cmd of [
        'DROP TABLE users;',
        'DROP /* sneaky */ TABLE users;',
        'TRUNCATE TABLE orders;',
        'DELETE FROM sessions;',
        'npx prisma migrate reset --force',
      ]) {
        const res = await runNodeAsync(dbGuard, ['inspect-command', cmd, '--target', proj, '--json'], {
          cwd: KIT_SOURCE_ROOT,
          expectFailure: true,
        });
        assert.equal(res.status, 1);
        const json = parseJsonStrict(res.stdout, `db-guard inspect-command ${cmd}`);
        assert.equal(json.ok, false);
        assert.equal(json.blocked, true);
        assert.equal(json.severity, 'critical');
      }

      // Safe DELETE with WHERE passes
      const safeRes = await runNodeAsync(
        dbGuard,
        ['inspect-command', 'DELETE FROM sessions WHERE expired_at < 1000;', '--target', proj, '--json'],
        { cwd: KIT_SOURCE_ROOT }
      );
      const safeJson = parseJsonStrict(safeRes.stdout, 'db-guard safe DELETE WHERE');
      assert.equal(safeJson.ok, true);
      assert.equal(safeJson.blocked, false);

      // 2. snapshot copies SQLite into .dev-coach/db-snapshots/ + SHA256SUMS
      const dbPath = path.join(proj, 'data', 'app.db');
      writeTextFile(dbPath, 'SQLite format 3\0mock-sqlite-payload-v1');
      const expectedHash = sha256File(dbPath);

      const snapRes = await runNodeAsync(
        dbGuard,
        ['snapshot', '--db', 'data/app.db', '--target', proj, '--json'],
        { cwd: KIT_SOURCE_ROOT }
      );
      const snapJson = parseJsonStrict(snapRes.stdout, 'db-guard snapshot');
      assert.equal(snapJson.ok, true);
      assert.equal(snapJson.sha256, expectedHash);
      assert.ok(snapJson.snapshotRelPath.startsWith('.dev-coach/db-snapshots/'));
      assert.ok(fs.existsSync(path.join(proj, snapJson.snapshotRelPath)));
      const sumsPath = path.join(proj, '.dev-coach', 'db-snapshots', 'SHA256SUMS');
      assert.ok(fs.existsSync(sumsPath));
      const sumsTxt = fs.readFileSync(sumsPath, 'utf8');
      assert.ok(sumsTxt.includes(expectedHash) && sumsTxt.includes(path.basename(snapJson.snapshotRelPath)));

      // 3. verify-migration: standard reversible (WITHOUT safe-migration marker) vs irreversible
      const revDir = path.join(proj, 'migrations-reversible');
      writeTreeFiles(revDir, {
        '001_create_items/up.sql': 'CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);\n',
        '001_create_items/down.sql': 'DROP TABLE items;\n',
      });
      const revRes = await runNodeAsync(
        dbGuard,
        ['verify-migration', '--dir', 'migrations-reversible', '--target', proj, '--json'],
        { cwd: KIT_SOURCE_ROOT }
      );
      const revJson = parseJsonStrict(revRes.stdout, 'db-guard verify-migration reversible');
      assert.equal(revJson.ok, true);
      assert.equal(revJson.reversible, true);
      assert.equal(revJson.violations.length, 0);

      const irrevDir = path.join(proj, 'migrations-irreversible');
      writeTreeFiles(irrevDir, {
        '002_drop_legacy/migration.sql': 'ALTER TABLE items ADD COLUMN extra TEXT;\n',
      });
      const irrevRes = await runNodeAsync(
        dbGuard,
        ['verify-migration', '--dir', 'migrations-irreversible', '--target', proj, '--json'],
        { cwd: KIT_SOURCE_ROOT, expectFailure: true }
      );
      assert.equal(irrevRes.status, 1);
      const irrevJson = parseJsonStrict(irrevRes.stdout, 'db-guard verify-migration irreversible');
      assert.equal(irrevJson.ok, false);
      assert.equal(irrevJson.reversible, false);
      assert.ok(irrevJson.violations.length >= 1);
    });
  });

  it('PP-03 (security-gate.mjs & qa-check.mjs): flags unauth/SQLi/IDOR/upload P0s, honors @public-route, fails qa-check --security/--deploy-audit', async () => {
    await withTempDir('dck-pp03-', async (tmp) => {
      const secGate = toolScript('qa-kit/tools/security-gate.mjs');
      const qaCheck = toolScript('qa-kit/tools/qa-check.mjs');

      // 1. Vulnerable app triggers SEC-AUTH, SEC-IDOR, SEC-INJECTION, SEC-UPLOAD as P0
      const vulnProj = path.join(tmp, 'vuln-app');
      writeTreeFiles(vulnProj, {
        'package.json': JSON.stringify({ name: 'vuln-app', dependencies: { express: '^4.19.0', multer: '^1.4.5' } }),
        'src/unauth-orders.js': [
          fixtureImport('express', 'express'),
          'const router = express.Router();',
          'router.post("/api/orders", async (req, res) => {',
          '  const q = `SELECT * FROM orders WHERE note = ${req.body.note}`;',
          '  res.json({ q });',
          '});',
          'export default router;',
        ].join('\n'),
        'src/idor-upload.js': [
          fixtureImport('express', 'express'),
          fixtureImport('path', 'node:path'),
          'const router = express.Router();',
          'router.get("/api/orders/:id", requireAuth, async (req, res) => {',
          '  const row = await Order.findById(req.params.id);',
          '  res.json(row);',
          '});',
          'router.post("/api/upload", requireAuth, upload.single("file"), (req, res) => {',
          '  const dest = path.join("/tmp/uploads", req.file.originalname);',
          '  res.json({ dest });',
          '});',
          'export default router;',
        ].join('\n'),
        'qa/reports/2026-12-18-release-test.md': [
          '# 交付整体测试报告（vuln-app）',
          '- 结论: 建议交付',
          '## 测试基准与范围',
          '- 核心接口',
          '## 自动验证证据',
          '- 单元测试通过',
          '## 缺陷清单（缺陷单）',
          '无',
          '## 人工终检清单',
          '1. 检查首页',
        ].join('\n'),
      });

      const secRes = await runNodeAsync(secGate, ['--target', vulnProj, '--json'], {
        cwd: KIT_SOURCE_ROOT,
        expectFailure: true,
      });
      assert.equal(secRes.status, 1);
      const secJson = parseJsonStrict(secRes.stdout, 'security-gate vuln');
      assert.equal(secJson.ok, false);
      assert.ok(secJson.p0Count >= 4);
      const rules = new Set(secJson.findings.map((f) => f.rule));
      for (const expectedRule of ['SEC-AUTH', 'SEC-IDOR', 'SEC-INJECTION', 'SEC-UPLOAD']) {
        assert.ok(rules.has(expectedRule), `Expected finding rule ${expectedRule}, got ${[...rules].join(',')}`);
      }
      assert.ok(
        secJson.defectLines.some((line) => /^- \[ \] \[P0\] SEC-\d+/.test(line)),
        'defectLines must format P0 items as - [ ] [P0] SEC-...'
      );

      // qa-check --security --require-pass fails when security P0 exists
      const qaSecRes = await runNodeAsync(
        qaCheck,
        ['--target', vulnProj, '--security', '--require-pass', '--json'],
        { cwd: KIT_SOURCE_ROOT, expectFailure: true }
      );
      assert.equal(qaSecRes.status, 1);
      const qaSecJson = parseJsonStrict(qaSecRes.stdout, 'qa-check --security');
      assert.equal(qaSecJson.ok, false);
      assert.ok(qaSecJson.security.p0Count >= 4);

      // 2. @public-route honored & safe routes pass security-gate
      const safeProj = path.join(tmp, 'safe-app');
      writeTreeFiles(safeProj, {
        'package.json': JSON.stringify({
          name: 'safe-app',
          dependencies: { express: '^4.19.0', 'express-rate-limit': '^7.0.0' },
        }),
        'src/routes.js': [
          fixtureImport('express', 'express'),
          'const router = express.Router();',
          '// @public-route 公开表单提交',
          'router.post("/api/public-feedback", (req, res) => {',
          '  res.json({ ok: true });',
          '});',
          'router.get("/api/users/:id", requireAuth, async (req, res) => {',
          '  const row = await User.findFirst({ where: { id: req.params.id, userId: req.user.id } });',
          '  res.json(row);',
          '});',
          'export default router;',
        ].join('\n'),
      });
      const safeSecRes = await runNodeAsync(secGate, ['--target', safeProj, '--json'], {
        cwd: KIT_SOURCE_ROOT,
      });
      assert.equal(safeSecRes.status, 0);
      const safeSecJson = parseJsonStrict(safeSecRes.stdout, 'security-gate @public-route');
      assert.equal(safeSecJson.ok, true);
      assert.equal(safeSecJson.p0Count, 0);

      // 2b. Regression: @public-route placed above route B must NOT exempt unprotected route A above it
      const leakPublicProj = path.join(tmp, 'leak-public-app');
      writeTreeFiles(leakPublicProj, {
        'package.json': JSON.stringify({
          name: 'leak-public-app',
          dependencies: { express: '^4.19.0', 'express-rate-limit': '^7.0.0' },
        }),
        'src/routes.js': [
          fixtureImport('express', 'express'),
          'const router = express.Router();',
          'router.post("/api/admin/users", (req, res) => {',
          '  res.json({ created: true });',
          '});',
          '// @public-route 仅豁免下方 ping 路由',
          'router.get("/api/public-ping", (req, res) => {',
          '  res.json({ pong: true });',
          '});',
          'export default router;',
        ].join('\n'),
      });
      const leakRes = await runNodeAsync(secGate, ['--target', leakPublicProj, '--json'], {
        cwd: KIT_SOURCE_ROOT,
        expectFailure: true,
      });
      assert.equal(leakRes.status, 1);
      const leakJson = parseJsonStrict(leakRes.stdout, 'security-gate @public-route non-bleed');
      assert.equal(leakJson.ok, false);
      assert.ok(
        leakJson.findings.some((f) => f.rule === 'SEC-AUTH' && f.severity === 'P0'),
        'Unprotected route A above @public-route on route B must trigger SEC-AUTH P0'
      );

      // 3. qa-check --deploy-audit --require-pass fails when ephemeral-sqlite P0 trap exists
      const deployTrapProj = path.join(tmp, 'deploy-trap-qa');
      writeTreeFiles(deployTrapProj, {
        'package.json': JSON.stringify({ name: 'trap-qa', dependencies: { sqlite3: '^5.1.0' } }),
        'vercel.json': '{"version":2}\n',
        'qa/reports/2026-12-18-release-test.md': [
          '# 交付整体测试报告（trap-qa）',
          '- 结论: 建议交付',
          '## 测试基准与范围',
          '- 核心接口',
          '## 自动验证证据',
          '- 测试通过',
          '## 缺陷清单（缺陷单）',
          '无',
          '## 人工终检清单',
          '1. 检查首页',
        ].join('\n'),
      });
      const qaDepRes = await runNodeAsync(
        qaCheck,
        ['--target', deployTrapProj, '--deploy-audit', '--require-pass', '--json'],
        { cwd: KIT_SOURCE_ROOT, expectFailure: true }
      );
      assert.equal(qaDepRes.status, 1);
      const qaDepJson = parseJsonStrict(qaDepRes.stdout, 'qa-check --deploy-audit');
      assert.equal(qaDepJson.ok, false);
      assert.equal(qaDepJson.deployAudit.storageTrap, 'ephemeral-sqlite');
    });
  });

  it('PP-05 (ui-lint.mjs): blocks external CDN, missing :root tokens & AI-slop, passes valid tokenized prototype', async () => {
    await withTempDir('dck-pp05-', async (tmp) => {
      const uiLint = toolScript('kit/tools/ui-lint.mjs');

      // 1. Bad prototype with CDN + missing :root + Lorem ipsum
      const badHtml = path.join(tmp, 'bad-prototype.html');
      writeTextFile(
        badHtml,
        [
          '<!doctype html>',
          '<html><head>',
          '<script src="https://cdn.tailwindcss.com"></script>',
          '<style>body { font-family: sans-serif; }</style>',
          '</head><body>',
          '<h1>Dashboard</h1>',
          '<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit.</p>',
          '</body></html>',
        ].join('\n')
      );
      const badRes = await runNodeAsync(uiLint, ['--file', badHtml, '--target', tmp, '--json'], {
        cwd: KIT_SOURCE_ROOT,
        expectFailure: true,
      });
      assert.equal(badRes.status, 1);
      const badJson = parseJsonStrict(badRes.stdout, 'ui-lint bad');
      assert.equal(badJson.ok, false);
      const rules = new Set(badJson.violations.map((v) => v.rule));
      assert.ok(rules.has('UI-NO-CDN'));
      assert.ok(rules.has('UI-DESIGN-TOKENS'));
      assert.ok(rules.has('UI-ANTI-SLOP-LOREM'));

      // 2. Valid self-contained tokenized prototype
      const goodHtml = path.join(tmp, 'good-prototype.html');
      writeTextFile(
        goodHtml,
        [
          '<!doctype html>',
          '<html lang="zh-CN"><head><meta charset="utf-8">',
          '<style>',
          ':root {',
          '  --color-bg: #f8fafc;',
          '  --color-text: #0f172a;',
          '  --font-sans: system-ui, sans-serif;',
          '  --space-md: 16px;',
          '  --radius-md: 8px;',
          '}',
          'body { background: var(--color-bg); color: var(--color-text); font-family: var(--font-sans); padding: var(--space-md); }',
          'button { border-radius: var(--radius-md); padding: 8px 14px; }',
          '</style></head><body>',
          '<h1>个人账本工作台</h1>',
          '<button id="add-btn" type="button">新增一笔记录</button>',
          '<script>document.getElementById("add-btn").addEventListener("click", () => {});</script>',
          '</body></html>',
        ].join('\n')
      );
      const goodRes = await runNodeAsync(uiLint, ['--file', goodHtml, '--target', tmp, '--json'], {
        cwd: KIT_SOURCE_ROOT,
      });
      assert.equal(goodRes.status, 0);
      const goodJson = parseJsonStrict(goodRes.stdout, 'ui-lint good');
      assert.equal(goodJson.ok, true);
      assert.deepEqual(goodJson.violations, []);
    });
  });

  it('PP-06 (version-guard.mjs): snapshot + check-imports catches missing pkg, invalid subpath & React19/Tailwind4 anti-patterns', async () => {
    await withTempDir('dck-pp06-', async (tmp) => {
      const versionGuard = toolScript('kit/tools/version-guard.mjs');
      const proj = path.join(tmp, 'vg-proj');
      writeTreeFiles(proj, {
        'package.json': JSON.stringify({
          name: 'vg-demo',
          dependencies: {
            react: '^19.0.0',
            tailwindcss: '^4.0.0',
            'acme-ui': '1.2.3',
          },
        }),
        'package-lock.json': JSON.stringify({
          name: 'vg-demo',
          lockfileVersion: 3,
          packages: {
            'node_modules/react': { version: '19.0.0' },
            'node_modules/tailwindcss': { version: '4.0.0' },
            'node_modules/acme-ui': { version: '1.2.3' },
          },
        }),
        'node_modules/acme-ui/package.json': JSON.stringify({
          name: 'acme-ui',
          version: '1.2.3',
          exports: {
            '.': './index.js',
            './button': './button.js',
          },
        }),
        'node_modules/acme-ui/index.js': 'export const Card = () => null;\n',
        'node_modules/acme-ui/button.js': 'export const Button = () => null;\n',
        'src/bad.jsx': [
          fixtureImport('ReactDOM', 'react-dom'),
          fixtureImport('{ ghost }', 'phantom-uninstalled-pkg'),
          fixtureImport('{ Modal }', 'acme-ui/nonexistent-subpath'),
          'ReactDOM.render(null, document.getElementById("root"));',
        ].join('\n'),
        'src/styles.css': '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n',
        'src/good.js': `${fixtureImport('{ Button }', 'acme-ui/button')}\nexport default Button;\n`,
      });

      // 1. snapshot writes .dev-coach/version-lock-summary.json
      const snapRes = await runNodeAsync(versionGuard, ['snapshot', '--target', proj, '--json'], {
        cwd: KIT_SOURCE_ROOT,
      });
      const snapJson = parseJsonStrict(snapRes.stdout, 'version-guard snapshot');
      assert.equal(snapJson.ok, true);
      assert.ok(fs.existsSync(path.join(proj, '.dev-coach/version-lock-summary.json')));
      assert.equal(snapJson.keyStacks.react.major, 19);
      assert.equal(snapJson.keyStacks.tailwindcss.major, 4);

      // 2. check-imports catches missing pkg, invalid subpath, React 19 & Tailwind v4 anti-patterns
      const badRes = await runNodeAsync(
        versionGuard,
        ['check-imports', '--files', 'src/bad.jsx,src/styles.css', '--target', proj, '--json'],
        { cwd: KIT_SOURCE_ROOT, expectFailure: true }
      );
      assert.equal(badRes.status, 1);
      const badJson = parseJsonStrict(badRes.stdout, 'version-guard check-imports bad');
      assert.equal(badJson.ok, false);
      assert.ok(badJson.missingPackages.some((m) => m.package === 'phantom-uninstalled-pkg'));
      assert.ok(badJson.invalidSubpaths.some((s) => s.specifier === 'acme-ui/nonexistent-subpath'));
      assert.ok(badJson.antiPatterns.some((a) => a.stack === 'react@19'));
      assert.ok(badJson.antiPatterns.some((a) => a.stack === 'tailwindcss@4'));

      // 3. check-imports passes on valid file
      const goodRes = await runNodeAsync(
        versionGuard,
        ['check-imports', '--files', 'src/good.js', '--target', proj, '--json'],
        { cwd: KIT_SOURCE_ROOT }
      );
      assert.equal(goodRes.status, 0);
      const goodJson = parseJsonStrict(goodRes.stdout, 'version-guard check-imports good');
      assert.equal(goodJson.ok, true);
      assert.deepEqual(goodJson.missingPackages, []);
      assert.deepEqual(goodJson.invalidSubpaths, []);
      assert.deepEqual(goodJson.antiPatterns, []);
    });
  });

  it('PP-08 (doctor.mjs --day0 --skip-net --json): returns all Day-0 diagnostics including encoding & port probe', async () => {
    await withTempDir('dck-pp08-', async (tmp) => {
      const doctor = toolScript('kit/tools/doctor.mjs');
      const proj = await createGitRepoAsync(path.join(tmp, 'day0-proj'), {
        '.gitattributes': '* text=auto eol=lf\n',
        'package.json': JSON.stringify({ name: 'day0-proj', private: true }),
      });

      const occupied = await tryOccupyPort(5173);
      try {
        const res = await runNodeAsync(
          doctor,
          ['--day0', '--skip-net', '--no-hub', '--target', proj, '--json'],
          { cwd: KIT_SOURCE_ROOT }
        );
        const json = parseJsonStrict(res.stdout, 'doctor --day0');
        assert.ok(json.day0 && Array.isArray(json.day0.day0Diagnostics), 'Expected day0.day0Diagnostics array');
        const byId = new Map(json.day0.day0Diagnostics.map((d) => [d.id, d]));

        for (const id of [
          'node',
          'git',
          'python',
          'networkMirror',
          'windowsExecutionPolicy',
          'encodingAndLineEndings',
          'portConflicts',
        ]) {
          assert.ok(byId.has(id), `Missing Day-0 diagnostic id: ${id}`);
        }

        assert.equal(byId.get('node').status, 'pass');
        assert.equal(byId.get('networkMirror').skipped, true);
        if (IS_WIN) {
          assert.ok(typeof byId.get('windowsExecutionPolicy').policy === 'string');
        } else {
          assert.equal(byId.get('windowsExecutionPolicy').policy, 'N/A');
        }
        assert.equal(byId.get('encodingAndLineEndings').status, 'pass');
        assert.equal(byId.get('encodingAndLineEndings').hasGitattributes, true);
        assert.equal(byId.get('portConflicts').status, 'warn');
        assert.ok(byId.get('portConflicts').conflicts.some((c) => c.port === 5173));
      } finally {
        await closeServers([occupied.server]);
      }
    });
  });

  it('PP-09 (doc-sync.mjs hotspots --json): returns hotspot summary cleanly', async () => {
    await withTempDir('dck-pp09-', async (tmp) => {
      const docSync = toolScript('kit/tools/doc-sync.mjs');
      const longLines = [];
      for (let i = 0; i < 460; i += 1) {
        longLines.push(i % 10 === 0 ? `if (x === ${i}) { y += 1; }` : `const v${i} = ${i};`);
      }
      const proj = await createGitRepoAsync(path.join(tmp, 'hotspot-proj'), {
        'src/small.js': 'export const ok = true;\n',
        'src/monolith.js': longLines.join('\n') + '\n',
      });

      const res = await runNodeAsync(docSync, ['hotspots', '--target', proj, '--json'], {
        cwd: KIT_SOURCE_ROOT,
      });
      assert.equal(res.status, 0);
      const json = parseJsonStrict(res.stdout, 'doc-sync hotspots');
      assert.equal(json.ok, true);
      assert.equal(json.totalSourceFilesScanned, 2);
      assert.ok(Array.isArray(json.hotspots) && json.hotspots.length >= 1);
      assert.equal(json.hotspots[0].path, 'src/monolith.js');
      assert.ok(json.hotspots[0].lines >= 450);
    });
  });
});
