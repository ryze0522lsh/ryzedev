import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  KIT_SOURCE_ROOT,
  TRACKED_KIT_PATHS,
  bootstrapRepoAsync,
  cleanupTrackedCacheKeys,
  createGitRepoAsync,
  normLf,
  parseJsonStrict,
  runGitAsync,
  runNodeAsync,
  runToolAsync,
  trackContinueCacheKey,
  verifyCommonFiles,
  withTempDir,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';

function sha256OfFile(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

describe('Doc-Sync, Legacy Archive & P2 F08/F09/F10', { concurrency: 3 }, () => {
  it('Step 10 (10a-10d): doc-sync scan-legacy, clean baseline, gitDrift, hardDrift, and resync', async () => {
    await withTempDir('dck-docsync-10ad-', async (tmp) => {
      const docSyncProj = path.join(tmp, 'doc-sync-e2e');
      writeTextFile(
        path.join(docSyncProj, 'package.json'),
        JSON.stringify(
          {
            name: 'doc-sync-e2e',
            version: '1.0.0',
            scripts: {
              dev: 'node src/app.js',
              test: 'node --check src/app.js',
            },
          },
          null,
          2
        ) + '\n'
      );
      writeTextFile(path.join(docSyncProj, 'src/app.js'), 'export const appReady = true;\n');
      writeTextFile(
        path.join(docSyncProj, 'README.md'),
        [
          '# Doc Sync Demo',
          '',
          '核心入口位于 `src/app.js`。',
          '旧模块位于 `src/deleted-module.js`（已下线）。',
          '旧构建命令：`npm run legacy-build` 与 `node scripts/missing-tool.mjs`。',
          '',
        ].join('\n')
      );
      writeTextFile(
        path.join(docSyncProj, 'openapi.yaml'),
        'openapi: 3.0.3\ninfo:\n  title: Doc Sync Demo API\n  version: 1.0.0\n'
      );
      writeTextFile(path.join(docSyncProj, 'prisma/schema.prisma'), 'model User {\n  id Int @id\n}\n');
      writeTextFile(path.join(docSyncProj, '.env.example'), 'PORT=3000\nAPI_KEY=demo\n');

      await bootstrapRepoAsync(KIT_SOURCE_ROOT, docSyncProj);
      await runToolAsync(docSyncProj, 'progress.mjs', [
        'init-config',
        '--mode',
        'managed',
        '--category',
        'non-ui',
        '--project-name',
        'DocSyncApp',
        '--project-type',
        'existing',
        '--json',
      ]);

      // 10a. scan-legacy --json
      const scanLegacyRes = parseJsonStrict(
        (await runToolAsync(docSyncProj, 'doc-sync.mjs', ['scan-legacy', '--json'])).stdout,
        'scan-legacy'
      );
      assert.equal(scanLegacyRes.ok, true);
      assert.ok(scanLegacyRes.count >= 1, 'scan-legacy 应至少识别 README.md');
      assert.ok(scanLegacyRes.totalDeadPaths >= 1, 'scan-legacy 应识别死路径');
      assert.ok(scanLegacyRes.totalStaleCommands >= 2, 'scan-legacy 应识别失效 npm 脚本与 node 入口');
      const readmeEntry = scanLegacyRes.docs.find((d) => d.relPath === 'README.md');
      assert.ok(readmeEntry, 'scan-legacy.docs 应包含 README.md');
      assert.ok(readmeEntry.deadPaths.includes('src/deleted-module.js'));
      assert.ok(readmeEntry.staleCommands.some((c) => c.command === 'npm run legacy-build'));
      assert.ok(readmeEntry.staleCommands.some((c) => c.command === 'node scripts/missing-tool.mjs'));
      assert.ok(scanLegacyRes.truthSources.some((t) => t.relPath === 'openapi.yaml' && t.kind === 'api'));
      assert.ok(scanLegacyRes.truthSources.some((t) => t.relPath === 'prisma/schema.prisma' && t.kind === 'schema'));
      assert.ok(scanLegacyRes.truthSources.some((t) => t.relPath === '.env.example' && t.kind === 'env'));
      assert.ok(scanLegacyRes.truthSources.some((t) => t.relPath === 'package.json' && t.kind === 'manifest'));

      // 10b. clean baseline commit -> check --strict & doctor.mjs zero warnings
      writeTextFile(
        path.join(docSyncProj, 'specs/project.md'),
        [
          '# 项目总览（Project Spec）',
          '',
          '- **项目名称**：DocSyncApp',
          '- **项目形态**：非界面类',
          '- **一句话目标**：文档同步与漂移检测演示项目',
          '- **锁定技术栈**：Node.js ESM',
          '- **启动 / 运行命令**：`npm run dev`',
          '- **验证 / 测试命令**：`npm test`',
          '',
          '## 核心源码',
          '- 主模块：`src/app.js`',
          '',
        ].join('\n')
      );
      writeTextFile(path.join(docSyncProj, 'specs/current/app.md'), '# 应用核心模块\n\n- 入口文件：`src/app.js`\n');
      await runGitAsync(docSyncProj, ['init']);
      await runGitAsync(docSyncProj, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
      await runGitAsync(docSyncProj, ['add', '-A']);
      await runGitAsync(docSyncProj, [
        '-c',
        'user.name=E2E',
        '-c',
        'user.email=e2e@local',
        'commit',
        '-m',
        'init clean baseline',
      ]);

      const syncBaselineRes = parseJsonStrict(
        (await runToolAsync(docSyncProj, 'doc-sync.mjs', ['check', '--strict', '--json'])).stdout
      );
      assert.equal(syncBaselineRes.ok, true);
      assert.equal(syncBaselineRes.status, 'synced');
      assert.equal(syncBaselineRes.hasHardDrift, false);
      assert.deepEqual(syncBaselineRes.deadPaths, []);
      assert.deepEqual(syncBaselineRes.commandDrift, []);
      assert.equal(syncBaselineRes.gitDrift.hasDrift, false);

      const docSyncCleanDoctor = parseJsonStrict(
        (await runToolAsync(docSyncProj, 'doctor.mjs', ['--json'])).stdout
      );
      assert.equal(docSyncCleanDoctor.ok, true);
      assert.equal(docSyncCleanDoctor.warnings, 0);
      assert.equal(docSyncCleanDoctor.docSync.status, 'synced');
      assert.equal(docSyncCleanDoctor.docSync.hasHardDrift, false);

      // 10c. code commit triggers gitDrift + hardDrift detection
      writeTextFile(
        path.join(docSyncProj, 'src/billing/invoice.js'),
        'export const createInvoice = () => ({ id: 1 });\n'
      );
      await runGitAsync(docSyncProj, ['add', 'src/billing/invoice.js']);
      await runGitAsync(docSyncProj, [
        '-c',
        'user.name=E2E',
        '-c',
        'user.email=e2e@local',
        'commit',
        '-m',
        'feat: add billing invoice',
      ]);

      const gitDriftRes = parseJsonStrict(
        (await runToolAsync(docSyncProj, 'doc-sync.mjs', ['check', '--strict', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(gitDriftRes.ok, false);
      assert.equal(gitDriftRes.status, 'drift');
      assert.equal(gitDriftRes.hasHardDrift, true);
      assert.equal(gitDriftRes.gitDrift.hasDrift, true);
      assert.ok(gitDriftRes.gitDrift.changedCodeFiles.includes('src/billing/invoice.js'));
      assert.ok(gitDriftRes.gitDrift.staleModules.includes('src'));

      const docSyncDriftDoctor = parseJsonStrict(
        (await runToolAsync(docSyncProj, 'doctor.mjs', ['--json'])).stdout
      );
      assert.equal(docSyncDriftDoctor.ok, true);
      assert.ok(docSyncDriftDoctor.warnings >= 1);
      assert.equal(docSyncDriftDoctor.docSync.status, 'drift');
      assert.equal(docSyncDriftDoctor.docSync.hasHardDrift, true);
      assert.ok(docSyncDriftDoctor.checks.some((c) => c.label.includes('doc-sync.mjs') && c.status === 'warn'));

      writeTextFile(
        path.join(docSyncProj, 'specs/current/app.md'),
        '# 应用核心模块\n\n- 入口文件：`src/app.js`\n- 已删文件：`src/ghost-file.js`\n'
      );
      writeTextFile(
        path.join(docSyncProj, 'specs/project.md'),
        [
          '# 项目总览（Project Spec）',
          '',
          '- **项目名称**：DocSyncApp',
          '- **项目形态**：非界面类',
          '- **一句话目标**：文档同步与漂移检测演示项目',
          '- **锁定技术栈**：Node.js ESM',
          '- **启动 / 运行命令**：`npm run dev`',
          '- **验证 / 测试命令**：`npm run missing-deploy`',
          '',
        ].join('\n')
      );
      const hardDriftRes = parseJsonStrict(
        (await runToolAsync(docSyncProj, 'doc-sync.mjs', ['check', '--strict', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(hardDriftRes.ok, false);
      assert.equal(hardDriftRes.hasHardDrift, true);
      assert.ok(hardDriftRes.deadPaths.some((d) => d.specFile === 'specs/current/app.md' && d.path === 'src/ghost-file.js'));
      assert.ok(
        hardDriftRes.commandDrift.some((c) => c.specFile === 'specs/project.md' && c.command === 'npm run missing-deploy')
      );

      // 10d. resync specs & commit -> synced & doctor 0 warnings
      writeTextFile(
        path.join(docSyncProj, 'specs/project.md'),
        [
          '# 项目总览（Project Spec）',
          '',
          '- **项目名称**：DocSyncApp',
          '- **项目形态**：非界面类',
          '- **一句话目标**：文档同步与漂移检测演示项目',
          '- **锁定技术栈**：Node.js ESM',
          '- **启动 / 运行命令**：`npm run dev`',
          '- **验证 / 测试命令**：`npm test`',
          '',
          '## 核心源码',
          '- 主模块：`src/app.js`',
          '- 计费模块：`src/billing/invoice.js`',
          '',
        ].join('\n')
      );
      writeTextFile(
        path.join(docSyncProj, 'specs/current/app.md'),
        '# 应用核心模块\n\n- 入口文件：`src/app.js`\n- 计费模块：`src/billing/invoice.js`\n'
      );
      await runGitAsync(docSyncProj, ['add', 'specs/']);
      await runGitAsync(docSyncProj, [
        '-c',
        'user.name=E2E',
        '-c',
        'user.email=e2e@local',
        'commit',
        '-m',
        'docs: sync specs with billing',
      ]);

      const resyncedStrictRes = parseJsonStrict(
        (await runToolAsync(docSyncProj, 'doc-sync.mjs', ['check', '--strict', '--json'])).stdout
      );
      assert.equal(resyncedStrictRes.ok, true);
      assert.equal(resyncedStrictRes.status, 'synced');
      assert.equal(resyncedStrictRes.hasHardDrift, false);
      assert.deepEqual(resyncedStrictRes.deadPaths, []);
      assert.deepEqual(resyncedStrictRes.commandDrift, []);
      assert.equal(resyncedStrictRes.gitDrift.hasDrift, false);

      const resyncedDoctor = parseJsonStrict((await runToolAsync(docSyncProj, 'doctor.mjs', ['--json'])).stdout);
      assert.equal(resyncedDoctor.ok, true);
      assert.equal(resyncedDoctor.warnings, 0);
      assert.equal(resyncedDoctor.docSync.status, 'synced');
    });
  });

  it('Step 10 (10e & 10g): Chinese root/subdir docs, Unicode suggestedTarget, Chinese path drift, repo-check <em-name>, struct scan', async () => {
    await withTempDir('dck-docsync-10eg-', async (tmp) => {
      // 10e
      const cnDocProj = path.join(tmp, 'doc-sync-cn-e2e');
      fs.mkdirSync(path.join(cnDocProj, 'specs/current'), { recursive: true });
      writeTextFile(path.join(cnDocProj, 'package.json'), JSON.stringify({ name: 'cn-doc-e2e', version: '1.0.0' }));
      writeTextFile(path.join(cnDocProj, '源码/入口.mjs'), 'export const ok = true;\n');
      writeTextFile(path.join(cnDocProj, 'README.md'), '# 电商中台\n\n入口 `源码/入口.mjs`。\n');
      writeTextFile(
        path.join(cnDocProj, '架构规划.md'),
        '# 架构规划\n\n核心 `源码/入口.mjs`。\n\n数据流：`输入/` -> 处理 -> `输出/`。\n'
      );
      writeTextFile(path.join(cnDocProj, '备货规则.md'), '# 备货规则\n\n规则说明。\n');
      const skippedMetaDoc = `${['CLAU', 'DE'].join('')}.md`;
      writeTextFile(path.join(cnDocProj, skippedMetaDoc), '# Agent Rules\n');
      writeTextFile(path.join(cnDocProj, 'LICENSE.md'), '# MIT\n');
      writeTextFile(path.join(cnDocProj, 'CHANGELOG.md'), '# Changelog\n');
      writeTextFile(path.join(cnDocProj, '网站说明/商品详情.md'), '# 商品详情\n\n页面说明。\n');
      writeTextFile(path.join(cnDocProj, '数据库说明/订单表.md'), '# 订单表\n\n表字段说明。\n');
      writeTextFile(path.join(cnDocProj, '数据库说明/init.sql'), 'CREATE TABLE orders (id INT PRIMARY KEY);\n');
      writeTextFile(path.join(cnDocProj, '运维说明/部署.md'), '# 部署说明\n\n运维指南。\n');
      writeTextFile(
        path.join(cnDocProj, 'specs/project.md'),
        [
          '# 项目总览（Project Spec）',
          '',
          '- **项目名称**：CnDocE2E',
          '- **项目形态**：非界面类',
          '- **一句话目标**：中文文档与路径漂移验证',
          '- **锁定技术栈**：Node.js ESM',
          '- **启动 / 运行命令**：`node 源码/不存在.mjs`',
          '- **验证 / 测试命令**：`node 源码/入口.mjs`',
          '',
          '## 目录',
          '- 存在目录：`源码/入口.mjs`',
          '- 概念标签：`输入/` 与 `输出/`（非目录路径，不应误报）',
          '- 失效目录：`不存在中文目录/`',
          '- 失效多级目录：`模块/不存在子目录/`',
          '',
        ].join('\n')
      );

      await bootstrapRepoAsync(KIT_SOURCE_ROOT, cnDocProj);
      const cnScanRes = parseJsonStrict(
        (await runToolAsync(cnDocProj, 'doc-sync.mjs', ['scan-legacy', '--json'])).stdout
      );
      assert.equal(cnScanRes.count, 6);
      assert.equal(cnScanRes.totalDiscovered, 6);
      assert.equal(cnScanRes.omittedCount, 0);
      assert.equal(cnScanRes.truncated, false);
      for (const expectedRel of [
        'README.md',
        '架构规划.md',
        '备货规则.md',
        '网站说明/商品详情.md',
        '数据库说明/订单表.md',
        '运维说明/部署.md',
      ]) {
        assert.ok(cnScanRes.docs.some((d) => d.relPath === expectedRel));
      }
      for (const skippedRel of [skippedMetaDoc, 'LICENSE.md', 'CHANGELOG.md']) {
        assert.ok(!cnScanRes.docs.some((d) => d.relPath === skippedRel));
      }
      const archScanDoc = cnScanRes.docs.find((d) => d.relPath === '架构规划.md');
      assert.ok(archScanDoc);
      assert.deepEqual(archScanDoc.deadPaths, []);
      assert.equal(archScanDoc.trustLevel, 'verified');
      assert.equal(archScanDoc.suggestedTarget, 'specs/current/架构规划.md');
      assert.equal(cnScanRes.docs.find((d) => d.relPath === '备货规则.md')?.suggestedTarget, 'specs/current/备货规则.md');
      assert.equal(
        cnScanRes.docs.find((d) => d.relPath === '网站说明/商品详情.md')?.suggestedTarget,
        'specs/current/商品详情.md'
      );
      assert.ok(cnScanRes.truthSources.some((t) => t.relPath === '数据库说明/init.sql' && t.kind === 'schema'));
      assert.ok(!cnScanRes.conflictRules.some((r) => r.path === skippedMetaDoc && r.kind === 'legacy-rule'));
      assert.equal(cnScanRes.docDirs.length, 3);
      assert.ok(cnScanRes.docDirs.some((d) => d.path === '网站说明' && d.fileCount === 1 && d.mdCount === 1));
      assert.ok(cnScanRes.docDirs.some((d) => d.path === '数据库说明' && d.fileCount === 2 && d.mdCount === 1));
      assert.ok(cnScanRes.docDirs.some((d) => d.path === '运维说明' && d.fileCount === 1 && d.mdCount === 1));
      assert.ok(Array.isArray(cnScanRes.runtimeArtifactDirs));

      const cnCheckRes = parseJsonStrict(
        (await runToolAsync(cnDocProj, 'doc-sync.mjs', ['check', '--strict', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(cnCheckRes.ok, false);
      assert.ok(!cnCheckRes.deadPaths.some((d) => d.path === '输入' || d.path === '输出'));
      assert.ok(cnCheckRes.deadPaths.some((d) => d.specFile === 'specs/project.md' && d.path === '不存在中文目录'));
      assert.ok(cnCheckRes.deadPaths.some((d) => d.specFile === 'specs/project.md' && d.path === '模块/不存在子目录'));
      assert.ok(
        cnCheckRes.commandDrift.some((c) => c.specFile === 'specs/project.md' && c.command === 'node 源码/不存在.mjs')
      );

      // repo-check.mjs <em-name> placeholder regression test on temp repo copy
      const repoCheckProbeDir = path.join(tmp, 'repo-check-probe');
      fs.mkdirSync(repoCheckProbeDir, { recursive: true });
      for (const rel of TRACKED_KIT_PATHS) {
        const src = path.join(KIT_SOURCE_ROOT, rel);
        if (fs.existsSync(src)) {
          fs.cpSync(src, path.join(repoCheckProbeDir, rel), { recursive: true });
        }
      }
      fs.appendFileSync(
        path.join(repoCheckProbeDir, 'README.md'),
        '\n<!-- probe -->\n- 示例占位符：`kit/commands/dc-<em-name>.md`\n',
        'utf8'
      );
      await runNodeAsync('scripts/repo-check.mjs', [], { cwd: repoCheckProbeDir });

      // 10g. Structured rules / docDirs / runtimeArtifactDirs, source dir not misclassified as docDir
      const scanStructProj = path.join(tmp, 'doc-sync-struct-e2e');
      writeTextFile(path.join(scanStructProj, '数据库/migrate.py'), 'print("migrate")\n');
      writeTextFile(path.join(scanStructProj, '数据库/README.md'), '# 数据库迁移代码说明\n');
      writeTextFile(path.join(scanStructProj, '网站说明/guide.md'), '# 网站使用指南\n');
      writeTextFile(path.join(scanStructProj, '网站说明/AGENTS.md'), '# Subdir Agents\n');
      writeTextFile(path.join(scanStructProj, '.cursorrules'), 'legacy cursor rule\n');
      writeTextFile(path.join(scanStructProj, 'outputs/out.log'), 'ok\n');
      writeTextFile(path.join(scanStructProj, '.runtime/pid'), '1001\n');
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, scanStructProj);
      const structScanRes = parseJsonStrict(
        (await runToolAsync(scanStructProj, 'doc-sync.mjs', ['scan-legacy', '--json'])).stdout
      );
      assert.equal(structScanRes.ok, true);
      assert.ok(structScanRes.conflictRules.some((r) => r.path === '.cursorrules' && r.kind === 'cursorrules'));
      assert.ok(
        structScanRes.conflictRules.some((r) => r.path === '网站说明/AGENTS.md' && r.kind === 'subdir-agents')
      );
      assert.ok(structScanRes.docDirs.some((d) => d.path === '网站说明' && d.mdCount === 1));
      assert.ok(!structScanRes.docDirs.some((d) => d.path === '数据库'));
      assert.ok(!structScanRes.docs.some((d) => d.relPath === '数据库/README.md'));
      assert.ok(
        structScanRes.runtimeArtifactDirs.includes('outputs') &&
          structScanRes.runtimeArtifactDirs.includes('.runtime')
      );
    });
  });

  it('Step 10f: >60 docs without silent truncation, 510 doc cap truncation alert, pip-tools & subdir SQL truthSources', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-docsync-10f-', async (tmp) => {
        const largeDocProj = path.join(tmp, 'doc-sync-large-e2e');
        fs.mkdirSync(path.join(largeDocProj, 'outputs'), { recursive: true });
        fs.mkdirSync(path.join(largeDocProj, '.venv'), { recursive: true });

        writeTextFile(path.join(largeDocProj, 'requirements.in'), 'fastapi\n');
        writeTextFile(path.join(largeDocProj, 'requirements.lock'), 'fastapi==0.110.0\n');
        writeTextFile(path.join(largeDocProj, 'requirements-dev.in'), 'pytest\n');
        writeTextFile(path.join(largeDocProj, 'requirements-dev.lock'), 'pytest==8.0.0\n');
        writeTextFile(
          path.join(largeDocProj, '网站开发/ecommerce-web/task_schema.sql'),
          'CREATE TABLE tasks (id INT PRIMARY KEY);\n'
        );
        writeTextFile(
          path.join(largeDocProj, '网站开发/ecommerce-web/daily_task_schema.sql'),
          'CREATE TABLE daily_tasks (id INT PRIMARY KEY);\n'
        );
        writeTextFile(path.join(largeDocProj, 'outputs/ignored.sql'), 'CREATE TABLE ignored_out (id INT);\n');
        writeTextFile(path.join(largeDocProj, '.venv/ignored.sql'), 'CREATE TABLE ignored_venv (id INT);\n');
        try {
          fs.symlinkSync(path.join(largeDocProj, 'nonexistent-shared-dir'), path.join(largeDocProj, 'shared'));
        } catch {
          // ignore if symlink privilege unavailable
        }

        for (let i = 1; i <= 5; i += 1) {
          writeTextFile(path.join(largeDocProj, `备货说明/doc-${String(i).padStart(3, '0')}.md`), `# 备货 ${i}\n`);
        }
        for (let i = 1; i <= 35; i += 1) {
          writeTextFile(path.join(largeDocProj, `数据库说明/doc-${String(i).padStart(3, '0')}.md`), `# 数据库 ${i}\n`);
        }
        for (let i = 1; i <= 25; i += 1) {
          writeTextFile(path.join(largeDocProj, `网站说明/doc-${String(i).padStart(3, '0')}.md`), `# 网站 ${i}\n`);
        }
        for (let i = 1; i <= 10; i += 1) {
          writeTextFile(path.join(largeDocProj, `运维说明/doc-${String(i).padStart(3, '0')}.md`), `# 运维 ${i}\n`);
        }

        await bootstrapRepoAsync(KIT_SOURCE_ROOT, largeDocProj);
        const largeScan75 = parseJsonStrict(
          (await runToolAsync(largeDocProj, 'doc-sync.mjs', ['scan-legacy', '--json'])).stdout
        );
        assert.equal(largeScan75.ok, true);
        assert.equal(largeScan75.count, 75);
        assert.equal(largeScan75.totalDiscovered, 75);
        assert.equal(largeScan75.omittedCount, 0);
        assert.equal(largeScan75.truncated, false);
        assert.ok(largeScan75.docs.some((d) => d.relPath.startsWith('网站说明/')));
        assert.ok(largeScan75.docs.some((d) => d.relPath.startsWith('运维说明/')));

        for (const expectedManifest of [
          'requirements.in',
          'requirements.lock',
          'requirements-dev.in',
          'requirements-dev.lock',
        ]) {
          assert.ok(largeScan75.truthSources.some((t) => t.relPath === expectedManifest && t.kind === 'manifest'));
        }
        for (const expectedSql of [
          '网站开发/ecommerce-web/task_schema.sql',
          '网站开发/ecommerce-web/daily_task_schema.sql',
        ]) {
          assert.ok(largeScan75.truthSources.some((t) => t.relPath === expectedSql && t.kind === 'schema'));
        }
        assert.ok(
          !largeScan75.truthSources.some((t) => t.relPath.startsWith('outputs/') || t.relPath.startsWith('.venv/'))
        );
        assert.equal(largeScan75.docDirs.length, 4);
        for (const dirName of ['备货说明', '数据库说明', '网站说明', '运维说明']) {
          assert.ok(largeScan75.docDirs.some((d) => d.path === dirName));
        }
        assert.ok(
          largeScan75.runtimeArtifactDirs.includes('outputs') && largeScan75.runtimeArtifactDirs.includes('.venv')
        );

        // Add docs to 510 -> cap 500 + explicit truncation alert
        for (let i = 26; i <= 460; i += 1) {
          writeTextFile(path.join(largeDocProj, `网站说明/doc-${String(i).padStart(3, '0')}.md`), `# 网站 ${i}\n`);
        }
        const largeScan510 = parseJsonStrict(
          (await runToolAsync(largeDocProj, 'doc-sync.mjs', ['scan-legacy', '--json'])).stdout
        );
        assert.equal(largeScan510.count, 500);
        assert.equal(largeScan510.totalDiscovered, 510);
        assert.equal(largeScan510.omittedCount, 10);
        assert.equal(largeScan510.truncated, true);

        const continueScript = path.join(KIT_SOURCE_ROOT, 'kit/tools/continue.mjs');
        const overCapAnalyze = parseJsonStrict(
          (await runNodeAsync(continueScript, ['analyze', '--source', largeDocProj, '--json'], { cwd: tmp })).stdout
        );
        trackContinueCacheKey(overCapAnalyze, cacheKeys);
        trackContinueCacheKey(largeDocProj, cacheKeys);
        assert.equal(overCapAnalyze.legacyDocs.totalDiscovered, 510);
        assert.equal(overCapAnalyze.legacyDocs.truncated, true);
        assert.equal(overCapAnalyze.legacyDocs.omittedCount, 10);
        await runNodeAsync(
          continueScript,
          ['takeover', '--source', largeDocProj, '--target', largeDocProj, '--skip-probe', '--json'],
          { cwd: tmp }
        );
        const overCapIndex = fs.readFileSync(path.join(largeDocProj, 'specs/current/legacy-docs-index.md'), 'utf8');
        assert.ok(overCapIndex.includes('扫描截断提示'));
        assert.ok(overCapIndex.includes('510') && overCapIndex.includes('500') && overCapIndex.includes('10'));
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('Step 12 (12a-12b): legacy-archive.mjs managed move + stealth copy modes, reference guard, conflict abort & lossless restore', async () => {
    const cacheKeys = new Set();
    try {
      await withTempDir('dck-arch-12ab-', async (tmp) => {
        // 12a. managed move mode
        const archiveMoveProj = path.join(tmp, 'legacy-archive-move-e2e');
        writeTextFile(
          path.join(archiveMoveProj, 'src/app.py'),
          [
            'API_DOC = "docs/api-guide.md"',
            'SITE_DOC = "网站说明/被引用说明.md"',
            'SUB_DOCS = "docs/protected-sub/"',
            'LEGACY_DIR = "legacy_used"',
            'def emit(out_dir): (out_dir / "README.md").write_text("sub output")',
            'print("ok")',
            '',
          ].join('\n')
        );
        writeTextFile(
          path.join(archiveMoveProj, 'src/runner.service'),
          [
            '[Unit]',
            'Description=Test runner',
            'Documentation=file:///home/prod/repo/网站说明/服务引用说明.md',
            'Documentation=file://localhost/home/prod/repo/网站说明/localhost-doc.md',
            '',
          ].join('\n')
        );
        writeTextFile(
          path.join(archiveMoveProj, 'src/config.json'),
          JSON.stringify({ index: '.\\INDEX.md', guide: '.\\网站说明\\escaped-guide.md' }, null, 2) + '\n'
        );
        writeTextFile(path.join(archiveMoveProj, 'src/AGENTS.md'), '# Subdir Active Agents\n');
        writeTextFile(path.join(archiveMoveProj, '.cursorrules'), 'legacy cursor rule\n');
        writeTextFile(path.join(archiveMoveProj, 'README.md'), '# Legacy Project Readme\n');
        writeTextFile(path.join(archiveMoveProj, 'INDEX.md'), '# Referenced Root Index\n');
        writeTextFile(path.join(archiveMoveProj, '旧总览.md'), '# 旧总览\n\n历史介绍。\n');
        writeTextFile(path.join(archiveMoveProj, 'docs/api-guide.md'), '# API Guide\n');
        writeTextFile(path.join(archiveMoveProj, 'docs/protected-sub/sub-doc.md'), '# Protected Sub Doc\n');
        writeTextFile(path.join(archiveMoveProj, 'docs/unused.md'), '# Unused Doc\n');
        writeTextFile(path.join(archiveMoveProj, '网站说明/首页说明.md'), '# 首页说明\n');
        writeTextFile(path.join(archiveMoveProj, '网站说明/被引用说明.md'), '# 被引用说明\n');
        writeTextFile(path.join(archiveMoveProj, '网站说明/服务引用说明.md'), '# 服务引用说明\n');
        writeTextFile(path.join(archiveMoveProj, '网站说明/escaped-guide.md'), '# Escaped Guide\n');
        writeTextFile(path.join(archiveMoveProj, '网站说明/localhost-doc.md'), '# Localhost URL Doc\n');
        writeTextFile(path.join(archiveMoveProj, '运维说明/部署.md'), '# 部署\n');
        writeTextFile(path.join(archiveMoveProj, '运维说明/嵌套/旧手册.md'), '# 旧手册\n');
        fs.writeFileSync(
          path.join(archiveMoveProj, '运维说明/架构图.png'),
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        );
        writeTextFile(path.join(archiveMoveProj, '数据库说明/表结构.md'), '# 表结构\n');
        writeTextFile(path.join(archiveMoveProj, '数据库说明/init.sql'), 'CREATE TABLE t (id INT PRIMARY KEY);\n');
        writeTextFile(path.join(archiveMoveProj, 'outputs/report.txt'), 'runtime output\n');
        writeTextFile(path.join(archiveMoveProj, 'outputs/ignored.md'), '# Ignored Runtime Doc\n');
        writeTextFile(path.join(archiveMoveProj, '.runtime/state.pid'), '9999\n');
        writeTextFile(path.join(archiveMoveProj, 'legacy_used/helper.txt'), 'referenced helper\n');
        writeTextFile(path.join(archiveMoveProj, 'old_retired/notes.txt'), 'retired notes\n');
        fs.symlinkSync(
          path.join(archiveMoveProj, 'nonexistent-shared-dir'),
          path.join(archiveMoveProj, 'shared'),
          process.platform === 'win32' ? 'junction' : 'file'
        );

        await runGitAsync(archiveMoveProj, ['init']);
        await runGitAsync(archiveMoveProj, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
        await runGitAsync(archiveMoveProj, ['add', '-A']);
        await runGitAsync(archiveMoveProj, [
          '-c',
          'user.name=E2E',
          '-c',
          'user.email=e2e@local',
          'commit',
          '-m',
          'init legacy repo',
        ]);

        await bootstrapRepoAsync(KIT_SOURCE_ROOT, archiveMoveProj);

        const moveScanRes = parseJsonStrict(
          (await runToolAsync(archiveMoveProj, 'legacy-archive.mjs', ['scan', '--json'])).stdout
        );
        assert.equal(moveScanRes.ok, true);
        assert.equal(moveScanRes.mode, 'move');
        assert.equal(moveScanRes.recommendedMode, 'move');
        assert.ok(
          moveScanRes.conflictRules.some(
            (r) => r.path === 'src/AGENTS.md' && r.kind === 'subdir-agents' && r.activeContext === true
          )
        );
        assert.ok(moveScanRes.conflictRules.some((r) => r.path === '.cursorrules' && r.kind === 'cursorrules'));
        for (const protectedRel of [
          'INDEX.md',
          'docs/api-guide.md',
          'docs/protected-sub/sub-doc.md',
          '网站说明/被引用说明.md',
          '网站说明/服务引用说明.md',
          '网站说明/escaped-guide.md',
          '网站说明/localhost-doc.md',
          'legacy_used',
        ]) {
          assert.ok(moveScanRes.protectedByReference.some((p) => p.path === protectedRel));
        }
        assert.ok(!moveScanRes.protectedByReference.some((p) => p.path === 'README.md'));
        assert.ok(moveScanRes.retiredCandidates.some((c) => c.path === 'legacy_used' && c.referencedByCode === true));
        assert.ok(moveScanRes.retiredCandidates.some((c) => c.path === 'old_retired' && c.referencedByCode === false));
        assert.ok(
          moveScanRes.runtimeArtifactDirs.some((d) => d.path === 'outputs') &&
            moveScanRes.runtimeArtifactDirs.some((d) => d.path === '.runtime')
        );
        assert.ok(moveScanRes.symlinks.some((s) => s.path === 'shared' && s.broken === true));
        assert.ok(!moveScanRes.legacyDocs.some((d) => d.path === 'outputs/ignored.md'));

        const expectedMovePaths = [
          '.cursorrules',
          'src/AGENTS.md',
          'README.md',
          '旧总览.md',
          'docs/unused.md',
          '网站说明/首页说明.md',
          '运维说明/部署.md',
          '运维说明/嵌套/旧手册.md',
          '运维说明/架构图.png',
          '数据库说明/表结构.md',
          'old_retired/notes.txt',
        ];
        const preArchiveHashes = new Map(
          expectedMovePaths.map((rel) => [rel, sha256OfFile(path.join(archiveMoveProj, rel))])
        );

        const moveArchRes = parseJsonStrict(
          (
            await runToolAsync(archiveMoveProj, 'legacy-archive.mjs', [
              'archive',
              '--mode',
              'move',
              '--include-retired',
              'old_retired',
              '--json',
            ])
          ).stdout
        );
        assert.equal(moveArchRes.ok, true);
        assert.equal(moveArchRes.mode, 'move');
        assert.equal(moveArchRes.checkpointStatus, 'created');
        assert.ok(moveArchRes.checkpointTag);
        await runGitAsync(archiveMoveProj, ['rev-parse', '--verify', moveArchRes.checkpointTag]);
        assert.equal(moveArchRes.excludedGitIgnore, true);
        const gitExcludeRaw = fs.readFileSync(path.join(archiveMoveProj, '.git/info/exclude'), 'utf8');
        assert.ok(gitExcludeRaw.includes('.dev-coach/legacy-archive/'));
        assert.equal(moveArchRes.archivedCount, expectedMovePaths.length);
        assert.equal(moveArchRes.fileCount, expectedMovePaths.length);

        const moveManifest = JSON.parse(
          fs.readFileSync(path.join(archiveMoveProj, moveArchRes.manifestPath), 'utf8')
        );
        assert.equal(moveManifest.files.length, expectedMovePaths.length);
        for (const rel of expectedMovePaths) {
          assert.ok(!fs.existsSync(path.join(archiveMoveProj, rel)), `move 归档后原路径应已移走: ${rel}`);
          const mEntry = moveManifest.files.find((f) => f.originalPath === rel);
          assert.ok(mEntry);
          assert.equal(mEntry.sha256, preArchiveHashes.get(rel));
          assert.equal(sha256OfFile(path.join(archiveMoveProj, mEntry.archivePath)), preArchiveHashes.get(rel));
        }

        for (const removedDir of ['运维说明/嵌套', '运维说明', 'old_retired']) {
          assert.ok(!fs.existsSync(path.join(archiveMoveProj, removedDir)));
        }
        for (const keptPath of [
          'src/app.py',
          'src/runner.service',
          'src/config.json',
          'INDEX.md',
          'docs/api-guide.md',
          'docs/protected-sub/sub-doc.md',
          '网站说明/被引用说明.md',
          '网站说明/服务引用说明.md',
          '网站说明/escaped-guide.md',
          '网站说明/localhost-doc.md',
          '数据库说明/init.sql',
          'outputs/report.txt',
          'outputs/ignored.md',
          '.runtime/state.pid',
          'legacy_used/helper.txt',
        ]) {
          assert.ok(fs.existsSync(path.join(archiveMoveProj, keptPath)));
        }
        assert.ok(fs.lstatSync(path.join(archiveMoveProj, 'shared')).isSymbolicLink());

        await runToolAsync(archiveMoveProj, 'checkpoint.mjs', ['save', 'after legacy archive', '--json']);
        assert.equal(
          (await runGitAsync(archiveMoveProj, ['ls-files', '--', '.dev-coach/legacy-archive/'])).stdout.trim(),
          ''
        );
        assert.ok(fs.existsSync(path.join(archiveMoveProj, moveArchRes.manifestPath)));

        const moveListRes = parseJsonStrict(
          (await runToolAsync(archiveMoveProj, 'legacy-archive.mjs', ['list', '--json'])).stdout
        );
        assert.equal(moveListRes.ok, true);
        assert.equal(moveListRes.batches.length, 1);
        assert.equal(moveListRes.batches[0].id, moveArchRes.id);
        assert.equal(moveListRes.batches[0].mode, 'move');
        assert.equal(moveListRes.batches[0].fileCount, expectedMovePaths.length);

        // Conflict detection aborts without partial writes
        writeTextFile(path.join(archiveMoveProj, 'README.md'), '# Conflict README\n');
        const conflictRes = parseJsonStrict(
          (
            await runToolAsync(
              archiveMoveProj,
              'legacy-archive.mjs',
              ['restore', '--id', moveArchRes.id, '--json'],
              { expectFailure: true }
            )
          ).stdout
        );
        assert.equal(conflictRes.ok, false);
        assert.ok(conflictRes.error.includes('冲突') && conflictRes.error.includes('--force'));
        assert.ok(!fs.existsSync(path.join(archiveMoveProj, '旧总览.md')));
        assert.ok(!fs.existsSync(path.join(archiveMoveProj, 'docs/unused.md')));
        fs.rmSync(path.join(archiveMoveProj, 'README.md'));

        const moveRestoreRes = parseJsonStrict(
          (
            await runToolAsync(archiveMoveProj, 'legacy-archive.mjs', ['restore', '--id', moveArchRes.id, '--json'])
          ).stdout
        );
        assert.equal(moveRestoreRes.ok, true);
        assert.equal(moveRestoreRes.restoredCount, expectedMovePaths.length);
        assert.equal(moveRestoreRes.verifiedSha256, true);
        assert.equal(moveRestoreRes.cleanedBatchDir, true);
        for (const rel of expectedMovePaths) {
          const full = path.join(archiveMoveProj, rel);
          assert.ok(fs.existsSync(full));
          assert.equal(sha256OfFile(full), preArchiveHashes.get(rel));
        }
        const moveListEmpty = parseJsonStrict(
          (await runToolAsync(archiveMoveProj, 'legacy-archive.mjs', ['list', '--json'])).stdout
        );
        assert.deepEqual(moveListEmpty.batches, []);

        // 12b. stealth copy mode
        const stealthCopyProj = path.join(tmp, 'legacy-archive-copy-e2e');
        await createGitRepoAsync(stealthCopyProj, {
          'src/index.js': 'export const stealth = true;\n',
          'README.md': '# Original Stealth Readme\n',
          'docs/guide.md': '# Original Guide\n',
          '.cursorrules': 'stealth cursor rule\n',
        });
        trackContinueCacheKey(stealthCopyProj, cacheKeys);

        const copyTrackedPaths = ['README.md', 'docs/guide.md', '.cursorrules'];
        const preCopyHashes = new Map(
          copyTrackedPaths.map((rel) => [rel, sha256OfFile(path.join(stealthCopyProj, rel))])
        );

        await runNodeAsync(
          path.join(KIT_SOURCE_ROOT, 'kit/tools/continue.mjs'),
          ['takeover', '--source', stealthCopyProj, '--mode', 'stealth', '--skip-probe', '--json'],
          { cwd: tmp }
        );
        assert.equal((await runGitAsync(stealthCopyProj, ['status', '--porcelain'])).stdout.trim(), '');

        const copyScanRes = parseJsonStrict(
          (await runToolAsync(stealthCopyProj, 'legacy-archive.mjs', ['scan', '--json'])).stdout
        );
        assert.equal(copyScanRes.mode, 'copy');
        assert.equal(copyScanRes.recommendedMode, 'copy');

        const copyArchRes = parseJsonStrict(
          (await runToolAsync(stealthCopyProj, 'legacy-archive.mjs', ['archive', '--mode', 'copy', '--json'])).stdout
        );
        assert.equal(copyArchRes.ok, true);
        assert.equal(copyArchRes.mode, 'copy');
        assert.equal(copyArchRes.checkpointStatus, 'skipped_copy_mode');
        assert.equal(copyArchRes.excludedGitIgnore, true);
        assert.equal(copyArchRes.archivedCount, copyTrackedPaths.length);
        assert.equal((await runGitAsync(stealthCopyProj, ['status', '--porcelain'])).stdout.trim(), '');
        for (const rel of copyTrackedPaths) {
          assert.equal(sha256OfFile(path.join(stealthCopyProj, rel)), preCopyHashes.get(rel));
        }

        writeTextFile(path.join(stealthCopyProj, 'README.md'), '# Modified Locally\n');
        const copyConflictRes = parseJsonStrict(
          (await runToolAsync(stealthCopyProj, 'legacy-archive.mjs', ['restore', '--json'], { expectFailure: true })).stdout
        );
        assert.equal(copyConflictRes.ok, false);
        assert.ok(copyConflictRes.error.includes('冲突'));
        assert.equal(normLf(fs.readFileSync(path.join(stealthCopyProj, 'README.md'), 'utf8')), '# Modified Locally\n');

        const copyForceRestoreRes = parseJsonStrict(
          (await runToolAsync(stealthCopyProj, 'legacy-archive.mjs', ['restore', '--force', '--json'])).stdout
        );
        assert.equal(copyForceRestoreRes.ok, true);
        assert.equal(copyForceRestoreRes.mode, 'copy');
        assert.equal(copyForceRestoreRes.restoredCount, copyTrackedPaths.length);
        assert.equal(copyForceRestoreRes.verifiedSha256, true);
        assert.equal(copyForceRestoreRes.cleanedBatchDir, false);
        assert.equal(sha256OfFile(path.join(stealthCopyProj, 'README.md')), preCopyHashes.get('README.md'));
        assert.ok(fs.existsSync(path.join(stealthCopyProj, copyArchRes.manifestPath)));
      });
    } finally {
      cleanupTrackedCacheKeys(cacheKeys);
    }
  });

  it('Step 12 (12c-12f): escaped/file://localhost/drive-case refs, managed copy downgrade, layout-style, retired, dynamic refs', async () => {
    await withTempDir('dck-arch-12cf-', async (tmp) => {
      const legacyArchiveScript = path.join(KIT_SOURCE_ROOT, 'kit/tools/legacy-archive.mjs');

      // 12c. ".\README.md", file://localhost, Windows drive-case, vs (out_dir / "README.md")
      const escapedReadmeProj = path.join(tmp, 'legacy-archive-escaped-readme');
      writeTextFile(path.join(escapedReadmeProj, 'README.md'), '# Root Readme\n');
      writeTextFile(
        path.join(escapedReadmeProj, 'src/app.py'),
        'def emit(out_dir): (out_dir / "README.md").write_text("sub")\n'
      );
      const scanOutDirOnly = parseJsonStrict(
        (await runNodeAsync(legacyArchiveScript, ['scan', '--target', escapedReadmeProj, '--json'], { cwd: tmp })).stdout
      );
      assert.ok(!scanOutDirOnly.protectedByReference.some((p) => p.path === 'README.md'));

      writeTextFile(path.join(escapedReadmeProj, 'src/cfg.json'), JSON.stringify({ readme: '.\\README.md' }) + '\n');
      const scanEscapedBackslash = parseJsonStrict(
        (await runNodeAsync(legacyArchiveScript, ['scan', '--target', escapedReadmeProj, '--json'], { cwd: tmp })).stdout
      );
      assert.ok(scanEscapedBackslash.protectedByReference.some((p) => p.path === 'README.md'));

      fs.rmSync(path.join(escapedReadmeProj, 'src/cfg.json'));
      const resolvedEscapedRoot = fs.realpathSync(escapedReadmeProj).replace(/\\/g, '/');
      const localhostUrl = resolvedEscapedRoot.startsWith('/')
        ? `file://localhost${resolvedEscapedRoot}/README.md`
        : `file://localhost/${resolvedEscapedRoot}/README.md`;
      writeTextFile(path.join(escapedReadmeProj, 'src/runner.service'), `[Unit]\nDocumentation=${localhostUrl}\n`);
      const scanLocalhostRoot = parseJsonStrict(
        (await runNodeAsync(legacyArchiveScript, ['scan', '--target', escapedReadmeProj, '--json'], { cwd: tmp })).stdout
      );
      assert.ok(scanLocalhostRoot.protectedByReference.some((p) => p.path === 'README.md'));

      if (process.platform === 'win32' && /^[A-Za-z]:/.test(resolvedEscapedRoot)) {
        const flippedDrive =
          resolvedEscapedRoot[0] === resolvedEscapedRoot[0].toUpperCase()
            ? resolvedEscapedRoot[0].toLowerCase()
            : resolvedEscapedRoot[0].toUpperCase();
        const flippedUrl = `file:///${flippedDrive}${resolvedEscapedRoot.slice(1)}/README.md`;
        writeTextFile(path.join(escapedReadmeProj, 'src/runner.service'), `[Unit]\nDocumentation=${flippedUrl}\n`);
        const scanWinDriveCase = parseJsonStrict(
          (await runNodeAsync(legacyArchiveScript, ['scan', '--target', escapedReadmeProj, '--json'], { cwd: tmp }))
            .stdout
        );
        assert.ok(scanWinDriveCase.protectedByReference.some((p) => p.path === 'README.md'));
      }

      // 12d. managed downgrade copy warning & move removal
      const managedDowngradeProj = path.join(tmp, 'legacy-archive-managed-downgrade');
      writeTextFile(path.join(managedDowngradeProj, '.dev-coach/config.json'), JSON.stringify({ mode: 'managed' }, null, 2) + '\n');
      writeTextFile(path.join(managedDowngradeProj, 'OLD_NOTES.md'), '# Old Notes\n');

      const copyDowngradeRes = parseJsonStrict(
        (
          await runNodeAsync(
            legacyArchiveScript,
            ['archive', '--target', managedDowngradeProj, '--mode', 'copy', '--json'],
            { cwd: tmp }
          )
        ).stdout
      );
      assert.equal(copyDowngradeRes.ok, true);
      assert.equal(copyDowngradeRes.mode, 'copy');
      assert.equal(copyDowngradeRes.recommendedMode, 'move');
      assert.equal(copyDowngradeRes.downgradedFromRecommended, true);
      assert.ok(typeof copyDowngradeRes.warning === 'string' && copyDowngradeRes.warning.includes('--mode move'));
      assert.ok(fs.existsSync(path.join(managedDowngradeProj, 'OLD_NOTES.md')));

      const moveNormalRes = parseJsonStrict(
        (
          await runNodeAsync(
            legacyArchiveScript,
            ['archive', '--target', managedDowngradeProj, '--mode', 'move', '--json'],
            { cwd: tmp }
          )
        ).stdout
      );
      assert.equal(moveNormalRes.ok, true);
      assert.equal(moveNormalRes.mode, 'move');
      assert.equal(moveNormalRes.recommendedMode, 'move');
      assert.equal(moveNormalRes.downgradedFromRecommended, false);
      assert.equal(moveNormalRes.warning, undefined);
      assert.ok(!fs.existsSync(path.join(managedDowngradeProj, 'OLD_NOTES.md')));

      // 12e. --layout-style en/zh + --include-retired file & dir (0 leftover doc dirs) & lossless restore
      const layoutAndRetiredProj = path.join(tmp, 'layout-and-retired-proj');
      writeTextFile(path.join(layoutAndRetiredProj, '旧说明/README.md'), '# Legacy Dir Readme\n');
      writeTextFile(path.join(layoutAndRetiredProj, '旧说明/25-wsl.md'), '# WSL Legacy Doc\n');
      writeTextFile(
        path.join(layoutAndRetiredProj, 'scripts/wsl-dev.json'),
        JSON.stringify({ guide: '旧说明/25-wsl.md' }, null, 2) + '\n'
      );
      writeTextFile(
        path.join(layoutAndRetiredProj, 'temp_tasks/old-run/check.py'),
        'DOC = "旧说明/README.md"\nprint(DOC)\n'
      );

      await bootstrapRepoAsync(KIT_SOURCE_ROOT, layoutAndRetiredProj, { agents: ['codex'] });

      const zhCfgRes = parseJsonStrict(
        (
          await runToolAsync(layoutAndRetiredProj, 'progress.mjs', [
            'init-config',
            '--mode',
            'managed',
            '--category',
            'non-ui',
            '--layout-style',
            'zh',
            '--agents',
            'codex',
            '--command-style',
            'pinyin',
            '--project-type',
            'existing',
            '--json',
          ])
        ).stdout
      );
      assert.equal(zhCfgRes.ok, true);
      assert.equal(zhCfgRes.layoutStyle, 'zh');

      const enCfgRes = parseJsonStrict(
        (await runToolAsync(layoutAndRetiredProj, 'progress.mjs', ['init-config', '--layout-style', 'en', '--json'])).stdout
      );
      assert.equal(enCfgRes.ok, true);
      assert.equal(enCfgRes.layoutStyle, 'en');
      const persistedCfg = parseJsonStrict(
        (await runToolAsync(layoutAndRetiredProj, 'progress.mjs', ['get-config', '--json'])).stdout
      );
      assert.equal(persistedCfg.layoutStyle, 'en');

      const badLayoutRes = await runToolAsync(
        layoutAndRetiredProj,
        'progress.mjs',
        ['init-config', '--layout-style', 'jp', '--json'],
        { expectFailure: true }
      );
      assert.ok(badLayoutRes.combined.includes('--layout-style'));

      const preRetiredScan = parseJsonStrict(
        (await runToolAsync(layoutAndRetiredProj, 'legacy-archive.mjs', ['scan', '--json'])).stdout
      );
      assert.ok(
        preRetiredScan.protectedByReference.some((p) => p.path === '旧说明/25-wsl.md') &&
          preRetiredScan.protectedByReference.some((p) => p.path === '旧说明/README.md')
      );

      const zeroLeftoverRes = parseJsonStrict(
        (
          await runToolAsync(layoutAndRetiredProj, 'legacy-archive.mjs', [
            'archive',
            '--mode',
            'move',
            '--include-retired',
            'scripts/wsl-dev.json,temp_tasks/old-run',
            '--json',
          ])
        ).stdout
      );
      assert.equal(zeroLeftoverRes.ok, true);
      assert.equal(zeroLeftoverRes.mode, 'move');
      assert.equal(zeroLeftoverRes.downgradedFromRecommended, false);
      assert.equal(zeroLeftoverRes.zeroLeftoverDocDirs, true);
      assert.deepEqual(zeroLeftoverRes.remainingDocDirs, []);
      assert.ok(!fs.existsSync(path.join(layoutAndRetiredProj, '旧说明')));
      assert.ok(!fs.existsSync(path.join(layoutAndRetiredProj, 'scripts/wsl-dev.json')));
      assert.ok(!fs.existsSync(path.join(layoutAndRetiredProj, 'temp_tasks/old-run')));

      const restoreRetiredRes = parseJsonStrict(
        (await runToolAsync(layoutAndRetiredProj, 'legacy-archive.mjs', ['restore', '--json'])).stdout
      );
      assert.equal(restoreRetiredRes.ok, true);
      assert.equal(restoreRetiredRes.verifiedSha256, true);
      assert.ok(fs.existsSync(path.join(layoutAndRetiredProj, '旧说明/README.md')));
      assert.ok(fs.existsSync(path.join(layoutAndRetiredProj, '旧说明/25-wsl.md')));
      assert.ok(fs.existsSync(path.join(layoutAndRetiredProj, 'scripts/wsl-dev.json')));
      assert.ok(fs.existsSync(path.join(layoutAndRetiredProj, 'temp_tasks/old-run/check.py')));

      // 12f. dc-init default en layoutStyle, dynamic/active refs, and zeroLeftoverDocDirs boundaries
      const dynRefProj = path.join(tmp, 'legacy-archive-dynamic-refs');
      await createGitRepoAsync(dynRefProj, {
        'src/loader.js': [
          "import path from 'node:path';",
          ['// TO', 'DO: check "wiki" later'].join(''),
          '/* see "adrs" */',
          'const label = "adrs";',
          "export const listDocs = () => glob('docs/**/*.md');",
          'export const readGuide = (id) => `guide/item-${id}.md`;',
          "export const notePath = (f) => path.join(__dirname, 'notes', f);",
          'export const mixedRef = "混合说明/被引用.md";',
          'export const uiText = () => label;',
          'export function calcRatio(total, count, a, b, x, getVal) {',
          '  const r = total / count; // path.join(__dirname, "wiki", "old.md")',
          '  const r2 = total/count; // path.join(__dirname, "wiki", "old.md")',
          '  const m = a / b; /*',
          '   const p = path.join(__dirname, "adrs", "old.md");',
          '   */',
          '  const g = getVal() / 2; // path.join(__dirname, "wiki", "old.md")',
          '  return /[\'"]wiki[\'"]/.test(x) ? r + r2 + m + g : 0;',
          '}',
          '',
        ].join('\n'),
        'src/reader.py':
          ['# TO', 'DO: check "wiki"', '\nlabel = "adrs"\ndef load(page):\n    return f"manuals/{page}.md"\n'].join(''),
        'src/glob-cfg.json': JSON.stringify({ glob: 'guides/sub/**/*.md' }, null, 2) + '\n',
        'docs/a.md': '# Doc A\n',
        'guide/item-1.md': '# Guide 1\n',
        'guides/sub/s1.md': '# Sub Guide 1\n',
        'notes/n1.md': '# Note 1\n',
        'manuals/m1.md': '# Manual 1\n',
        'wiki/old.md': '# Unreferenced Wiki\n',
        'adrs/old.md': '# Unreferenced ADR\n',
        '混合说明/被引用.md': '# 被引用\n',
        '混合说明/废弃项.md': '# 废弃项\n',
        '旧手册/废弃.md': '# 废弃旧手册\n',
      });
      await bootstrapRepoAsync(KIT_SOURCE_ROOT, dynRefProj);

      const defaultInitCfg = parseJsonStrict(
        (
          await runToolAsync(dynRefProj, 'progress.mjs', [
            'init-config',
            '--mode',
            'managed',
            '--category',
            'non-ui',
            '--agents',
            'cursor',
            '--command-style',
            'pinyin',
            '--project-name',
            'dyn-ref-proj',
            '--project-type',
            'existing',
            '--json',
          ])
        ).stdout
      );
      assert.equal(defaultInitCfg.layoutStyle, 'en');

      const dynScanRes = parseJsonStrict(
        (await runToolAsync(dynRefProj, 'legacy-archive.mjs', ['scan', '--json'])).stdout
      );
      for (const protectedPath of ['docs', 'guide', 'guides', 'notes', 'manuals', '混合说明/被引用.md']) {
        assert.ok(dynScanRes.protectedByReference.some((p) => p.path === protectedPath));
      }
      assert.ok(!dynScanRes.protectedByReference.some((p) => p.path === 'wiki' || p.path === 'adrs'));
      assert.ok(dynScanRes.legacyDocs.some((d) => d.path === '旧手册/废弃.md' && d.referencedByCode === false));

      const copyCheckRes = parseJsonStrict(
        (await runToolAsync(dynRefProj, 'legacy-archive.mjs', ['archive', '--mode', 'copy', '--json'])).stdout
      );
      assert.equal(copyCheckRes.zeroLeftoverDocDirs, false);
      assert.ok(copyCheckRes.remainingDocDirs.some((d) => d.path === '旧手册'));

      const moveDynRes = parseJsonStrict(
        (await runToolAsync(dynRefProj, 'legacy-archive.mjs', ['archive', '--mode', 'move', '--json'])).stdout
      );
      assert.equal(moveDynRes.ok, true);
      assert.equal(moveDynRes.zeroLeftoverDocDirs, true);
      assert.deepEqual(moveDynRes.remainingDocDirs, []);
      assert.ok(
        Array.isArray(moveDynRes.preservedDocDirs) &&
          ['docs', 'guide', 'guides', 'notes', 'manuals', '混合说明'].every((p) =>
            moveDynRes.preservedDocDirs.some((d) => d.path === p)
          )
      );
      assert.ok(!fs.existsSync(path.join(dynRefProj, '旧手册')));
      assert.ok(!fs.existsSync(path.join(dynRefProj, 'wiki')));
      assert.ok(!fs.existsSync(path.join(dynRefProj, 'adrs')));
      assert.ok(!fs.existsSync(path.join(dynRefProj, '混合说明/废弃项.md')));
      for (const keptRel of [
        'docs/a.md',
        'guide/item-1.md',
        'guides/sub/s1.md',
        'notes/n1.md',
        'manuals/m1.md',
        '混合说明/被引用.md',
      ]) {
        assert.ok(fs.existsSync(path.join(dynRefProj, keptRel)));
      }
    });
  });

  it('Step 15 (15a-15e): P2 F08/F09/F10 dual-axis review, glossary/adr, gitHistory motives, hotspots & edge cases, retro rules', async () => {
    await withTempDir('dck-p2-step15-', async (tmp) => {
      // 15a: F08 coach-verifier dual-axis review + empirical defect bar
      const p2Proj = path.join(tmp, 'p2-f08-f09-f10');
      const godLines = [
        'export function runComplex(x) {',
        '  let acc = 0;',
        ...Array.from({ length: 42 }, (_, idx) => `  if (x === ${idx}) { acc += ${idx}; }`),
        ...Array.from({ length: 280 }, (_, idx) => `  acc += ${idx % 7};`),
        '  return acc;',
        '}',
        '',
      ].join('\n');
      await createGitRepoAsync(p2Proj, {
        'package.json': JSON.stringify({ name: 'p2-demo', private: true, scripts: { test: 'node -e "process.exit(0)"' } }, null, 2),
        'src/clean.js': 'export const ok = 1;\n',
        'src/god-service.js': godLines,
      });
      await runGitAsync(p2Proj, ['config', 'user.name', 'P2 Tester']);
      await runGitAsync(p2Proj, ['config', 'user.email', 'p2@local']);
      await runGitAsync(p2Proj, ['commit', '--amend', '-m', 'feat: initial auth guard & clean service']);
      for (let c = 1; c <= 3; c += 1) {
        fs.appendFileSync(path.join(p2Proj, 'src/god-service.js'), `// motive commit ${c}\n`, 'utf8');
        await runGitAsync(p2Proj, ['add', '-A']);
        await runGitAsync(p2Proj, ['commit', '-m', `fix(god): preserve edge rule #${c} for legacy caller`]);
      }

      await bootstrapRepoAsync(KIT_SOURCE_ROOT, p2Proj, { agents: ['cursor', 'codex'] });
      verifyCommonFiles(p2Proj, ['cursor', 'codex']);
      for (const rel of [
        '.cursor/agents/coach-verifier.md',
        '.codex/agents/coach-verifier.toml',
        '.cursor/agents/coach-manager.md',
        '.codex/agents/coach-manager.toml',
        '.cursor/skills/08-subagent-dispatch/SKILL.md',
        '.codex/skills/08-subagent-dispatch/SKILL.md',
      ]) {
        const content = fs.readFileSync(path.join(p2Proj, rel), 'utf8');
        assert.ok(content.includes('Axis 1') && content.includes('Axis 2'), `${rel} 缺少双轴独立审查定义`);
        assert.ok(content.includes('实证'), `${rel} 缺少实证缺陷门槛定义`);
      }

      // 15b: F09 glossary.md / adr.md compatible with doc-sync + qa-check ignores verify-*.md
      const p2ProjSpecPath = path.join(p2Proj, 'specs/project.md');
      writeTextFile(
        p2ProjSpecPath,
        fs
          .readFileSync(p2ProjSpecPath, 'utf8')
          .replace('（待项目初始化后填写）', '无')
          .replace('（待项目初始化后填写）', '`npm test`')
      );
      const p2DocSyncInit = parseJsonStrict(
        (await runToolAsync(p2Proj, 'doc-sync.mjs', ['check', '--strict', '--json'])).stdout
      );
      assert.equal(p2DocSyncInit.ok, true);
      assert.equal(p2DocSyncInit.moduleDocsCount, 0);

      writeTextFile(path.join(p2Proj, 'qa/verify-demo.md'), '# 本地实操验证剧本\n- 启动: npm test\n');
      writeTextFile(path.join(p2Proj, 'qa/reports/verify-accidental.md'), '# accidental verify\n');
      const qaIgnoreVerify = parseJsonStrict((await runToolAsync(p2Proj, 'qa-check.mjs', ['--json'])).stdout);
      assert.equal(qaIgnoreVerify.ok, true);
      assert.equal(qaIgnoreVerify.hasReport, false);

      writeTextFile(path.join(p2Proj, 'specs/current/demo.md'), '# Demo Module\n- 源码入口：`src/clean.js`\n');
      const docSyncOk = parseJsonStrict(
        (await runToolAsync(p2Proj, 'doc-sync.mjs', ['check', '--strict', '--json'])).stdout
      );
      assert.equal(docSyncOk.ok, true);
      writeTextFile(
        path.join(p2Proj, 'specs/current/demo.md'),
        '# Demo Module\n- 失效路径：`src/does-not-exist.js`\n'
      );
      const docSyncDead = parseJsonStrict(
        (await runToolAsync(p2Proj, 'doc-sync.mjs', ['check', '--strict', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(docSyncDead.ok, false);
      assert.ok(docSyncDead.deadPaths.some((d) => d.path === 'src/does-not-exist.js'));

      // 15c: F09 Git-History Motive in doc-sync scan-legacy (Git & non-Git)
      const scanWithGit = parseJsonStrict(
        (await runToolAsync(p2Proj, 'doc-sync.mjs', ['scan-legacy', '--json'])).stdout
      );
      assert.equal(scanWithGit.gitHistory.available, true);
      assert.ok(scanWithGit.gitHistory.commitCount >= 4);
      assert.ok(scanWithGit.gitHistory.recentCommits.length >= 4);
      assert.ok(scanWithGit.gitHistory.hotspotFiles.some((h) => h.path === 'src/god-service.js' && h.commits >= 4));
      assert.ok(
        scanWithGit.gitHistory.moduleMotives.some(
          (m) => m.path === 'src/god-service.js' && m.recentReasons.some((r) => r.subject.includes('legacy caller'))
        )
      );

      const p2NonGitDir = path.join(tmp, 'p2-nongit');
      writeTextFile(
        path.join(p2NonGitDir, 'src/big.js'),
        Array.from({ length: 460 }, (_, i) => `export const line${i} = ${i};`).join('\n') + '\n'
      );
      const docSyncScript = path.join(KIT_SOURCE_ROOT, 'kit/tools/doc-sync.mjs');
      const scanNoGit = parseJsonStrict(
        (await runNodeAsync(docSyncScript, ['scan-legacy', '--target', p2NonGitDir, '--json'], { cwd: tmp })).stdout
      );
      assert.equal(scanNoGit.gitHistory.available, false);

      // 15d: F10 hotspots (Git & non-Git)
      const hotspotRes = parseJsonStrict(
        (await runToolAsync(p2Proj, 'doc-sync.mjs', ['hotspots', '--json'])).stdout
      );
      assert.equal(hotspotRes.ok, true);
      assert.equal(hotspotRes.gitAvailable, true);
      const godHotspot = hotspotRes.hotspots.find((h) => h.path === 'src/god-service.js');
      assert.ok(godHotspot);
      assert.ok(godHotspot.churn >= 4 && godHotspot.lines >= 320 && godHotspot.branchCount >= 40);
      assert.ok(godHotspot.reasons.length >= 1);
      assert.equal(hotspotRes.hotspots.some((h) => h.path === 'src/clean.js'), false);

      const hotspotNoGit = parseJsonStrict(
        (await runNodeAsync(docSyncScript, ['hotspots', '--target', p2NonGitDir, '--json'], { cwd: tmp })).stdout
      );
      assert.equal(hotspotNoGit.ok, true);
      assert.equal(hotspotNoGit.gitAvailable, false);
      assert.ok(hotspotNoGit.hotspots.some((h) => h.path === 'src/big.js' && h.lines >= 460));

      // 15d edge cases: 449 trailing newline, 0-byte empty.js, ?. / ?? not counted as branches, --commits/--limit strict ints
      const p2EdgeDir = path.join(tmp, 'p2-hotspots-edge');
      await createGitRepoAsync(p2EdgeDir, {
        'src/lines449.js': Array.from({ length: 449 }, (_, i) => `export const v${i} = ${i};`).join('\n') + '\n',
        'src/empty.js': '',
        'src/optchain40.js': Array.from({ length: 40 }, (_, i) => `const c${i} = obj?.prop${i} ?? fallback${i};`).join('\n') + '\n',
        'src/churn449.js':
          [
            ...Array.from({ length: 40 }, (_, i) => `const q${i} = obj?.p${i} ?? null;`),
            'const realTernary = flag ? 1 : 2;',
            ...Array.from({ length: 408 }, (_, i) => `const pad${i} = ${i};`),
          ].join('\n') + '\n',
      });
      for (let c = 1; c <= 2; c += 1) {
        writeTextFile(
          path.join(p2EdgeDir, 'src/churn449.js'),
          [
            ...Array.from({ length: 40 }, (_, i) => `const q${i} = obj?.p${i} ?? null;`),
            'const realTernary = flag ? 1 : 2;',
            ...Array.from({ length: 408 }, (_, i) => `const pad${i} = ${i + c};`),
          ].join('\n') + '\n'
        );
        await runGitAsync(p2EdgeDir, ['add', '-A']);
        await runGitAsync(p2EdgeDir, [
          '-c',
          'user.name=Edge Tester',
          '-c',
          'user.email=edge@local',
          'commit',
          '-m',
          `chore: churn ${c}`,
        ]);
      }

      const hotspotEdgeRes = parseJsonStrict(
        (await runNodeAsync(docSyncScript, ['hotspots', '--target', p2EdgeDir, '--json'], { cwd: tmp })).stdout
      );
      assert.equal(hotspotEdgeRes.ok, true);
      assert.equal(hotspotEdgeRes.hotspots.some((h) => h.path === 'src/lines449.js'), false);
      assert.equal(hotspotEdgeRes.hotspots.some((h) => h.path === 'src/empty.js'), false);
      assert.equal(hotspotEdgeRes.hotspots.some((h) => h.path === 'src/optchain40.js'), false);
      const churn449Item = hotspotEdgeRes.hotspots.find((h) => h.path === 'src/churn449.js');
      assert.ok(churn449Item);
      assert.equal(churn449Item.lines, 449);
      assert.equal(churn449Item.branchCount, 1);
      assert.equal(churn449Item.reasons.some((r) => r.includes('单文件偏大')), false);

      for (const badArgs of [
        ['--commits', '10abc'],
        ['--commits=-5'],
        ['--commits=1.5'],
        ['--commits', '0'],
        ['--limit', '5xyz'],
        ['--limit=0'],
      ]) {
        const badRes = parseJsonStrict(
          (
            await runNodeAsync(docSyncScript, ['hotspots', '--target', p2EdgeDir, ...badArgs, '--json'], {
              cwd: tmp,
              expectFailure: true,
            })
          ).stdout
        );
        assert.equal(badRes.ok, false, `非法整数参数 ${badArgs.join(' ')} 必须返回非零退出码`);
      }

      // 15e: Session Retro Rules & Rule Byte Caps
      const deployedArchiveSkill = fs.readFileSync(path.join(p2Proj, '.cursor/skills/04-spec-archive/SKILL.md'), 'utf8');
      const deployedBugFixSkill = fs.readFileSync(path.join(p2Proj, '.cursor/skills/06-bug-fix/SKILL.md'), 'utf8');
      assert.ok(deployedArchiveSkill.includes('hotspots') && deployedArchiveSkill.includes('机械检查'));
      assert.ok(deployedBugFixSkill.includes('机械检查') && deployedBugFixSkill.includes('回归测试'));
      assert.ok(fs.statSync(path.join(p2Proj, '.cursor/rules/dev-coach.mdc')).size < 3000);
    });
  });
});
