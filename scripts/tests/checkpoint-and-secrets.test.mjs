import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  KIT_SOURCE_ROOT,
  bootstrapRepoAsync,
  createGitRepoAsync,
  httpRequest,
  normLf,
  parseJsonStrict,
  readTextFile,
  runGitAsync,
  runNodeAsync,
  runToolAsync,
  withBoardServer,
  withTempDir,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';

describe('Checkpoint & Secret Guard Suite', { concurrency: 3 }, () => {
  it('Step 3 & 3b: Single-commit checkpoints, runtime exclusion, lossless restore & deleted-tag filtering', async () => {
    await withTempDir('dck-step3-', async (tmpRoot) => {
      const newProj = path.join(tmpRoot, 'proj');
      fs.mkdirSync(newProj, { recursive: true });
      await bootstrapRepoAsync(newProj, ['cursor', 'codex']);
      await runToolAsync(newProj, 'progress.mjs', [
        'init-config', '--mode', 'managed', '--category', 'ui', '--manager', 'true', '--sync', 'wave', '--project-name', 'DemoApp', '--project-type', 'new', '--json',
      ]);
      await runToolAsync(newProj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'hello-btn',
        '--id', 'M1',
        '--title', '首页按钮里程碑',
        '--mode', 'manager-nested',
        '--waves', '1',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: '添加按钮', wave: 1, files: ['app.txt'] }]),
        '--json',
      ]);

      writeTextFile(path.join(newProj, 'app.txt'), 'version-1\n');
      await runToolAsync(newProj, 'checkpoint.mjs', ['save', 'First v1']);
      assert.equal((await runGitAsync(['rev-list', '--count', 'HEAD'], newProj)).stdout.trim(), '1', '第 1 个检查点应仅产生 1 个提交');
      assert.equal(
        (
          await runGitAsync(
            ['ls-files', '--', '.dev-coach/config.json', '.dev-coach/milestone-progress.json', '.dev-coach/checkpoints.json'],
            newProj
          )
        ).stdout.trim(),
        '',
        '.dev-coach/config.json 与 milestone-progress.json 不得被暂存提交'
      );

      writeTextFile(path.join(newProj, 'app.txt'), 'version-2\n');
      writeTextFile(path.join(newProj, 'extra.txt'), 'unwanted\n');
      await runToolAsync(newProj, 'checkpoint.mjs', ['save', 'Second v2']);
      assert.equal((await runGitAsync(['rev-list', '--count', 'HEAD'], newProj)).stdout.trim(), '2', '第 2 个检查点应累计 2 个提交');
      assert.equal((await runGitAsync(['status', '--porcelain'], newProj)).stdout.trim(), '', 'save 后工作区应保持干净');

      const cpList = parseJsonStrict((await runToolAsync(newProj, 'checkpoint.mjs', ['list', '--json'])).stdout);
      assert.equal(cpList.length, 2);
      for (const cp of cpList) {
        const tagCommit = (await runGitAsync(['rev-parse', cp.tag], newProj)).stdout.trim();
        assert.equal(cp.commit, tagCommit, `${cp.tag} commit 字段必须与 tag 指向一致`);
      }

      writeTextFile(path.join(newProj, 'app.txt'), 'broken-dirty\n');
      writeTextFile(path.join(newProj, 'scratch.txt'), 'temp\n');
      await runToolAsync(newProj, 'checkpoint.mjs', ['restore', 'devcoach-cp-001']);

      assert.equal(normLf(readTextFile(path.join(newProj, 'app.txt'))), 'version-1\n');
      assert.ok(!fs.existsSync(path.join(newProj, 'extra.txt')), 'restore 应清理目标点之后新增的文件');
      assert.ok(!fs.existsSync(path.join(newProj, 'scratch.txt')), 'restore 应清理未跟踪临时文件');
      assert.ok(fs.existsSync(path.join(newProj, '.dev-coach/config.json')), 'restore 后 .dev-coach/config.json 必须保留');
      assert.ok(fs.existsSync(path.join(newProj, '.dev-coach/milestone-progress.json')), 'restore 后 .dev-coach/milestone-progress.json 必须保留');
      await runGitAsync(['symbolic-ref', '--short', 'HEAD'], newProj);

      const cpAfterRestore = parseJsonStrict((await runToolAsync(newProj, 'checkpoint.mjs', ['list', '--json'])).stdout);
      assert.equal(cpAfterRestore.length, 4);
      for (const cp of cpAfterRestore) {
        const tagCommit = (await runGitAsync(['rev-parse', cp.tag], newProj)).stdout.trim();
        assert.equal(cp.commit, tagCommit, `restore 后 ${cp.tag} commit 字段必须与 tag 指向一致`);
      }

      // 3b. 删除单个与全部 tag 后，checkpoint.mjs list 必须严格过滤失效标签
      const cpDeletedProj = path.join(tmpRoot, 'cp-deleted-tags');
      fs.mkdirSync(path.join(cpDeletedProj, '.dev-coach', 'scripts'), { recursive: true });
      fs.copyFileSync(
        path.join(newProj, '.dev-coach/scripts/checkpoint.mjs'),
        path.join(cpDeletedProj, '.dev-coach/scripts/checkpoint.mjs')
      );
      fs.cpSync(
        path.join(newProj, '.dev-coach/scripts/lib'),
        path.join(cpDeletedProj, '.dev-coach/scripts/lib'),
        { recursive: true }
      );
      writeTextFile(path.join(cpDeletedProj, 'demo.txt'), 'v1\n');
      await runToolAsync(cpDeletedProj, 'checkpoint.mjs', ['save', 'Tag one']);
      writeTextFile(path.join(cpDeletedProj, 'demo.txt'), 'v2\n');
      await runToolAsync(cpDeletedProj, 'checkpoint.mjs', ['save', 'Tag two']);

      await runGitAsync(['tag', '-d', 'devcoach-cp-002'], cpDeletedProj);
      const listAfterOneDelete = parseJsonStrict((await runToolAsync(cpDeletedProj, 'checkpoint.mjs', ['list', '--json'])).stdout);
      assert.deepEqual(
        listAfterOneDelete.map((x) => x.tag),
        ['devcoach-cp-001'],
        '删除单个 tag 后 list 必须过滤已删除标签'
      );

      await runGitAsync(['tag', '-d', 'devcoach-cp-001'], cpDeletedProj);
      const listAfterAllDelete = parseJsonStrict((await runToolAsync(cpDeletedProj, 'checkpoint.mjs', ['list', '--json'])).stdout);
      assert.deepEqual(listAfterAllDelete, [], '删除全部 tag 后 list --json 必须返回 []');
    });
  });

  it('Step 3c: Pre-commit .env, hardcoded secrets (JSON/minified/dotcall/underscore/straddle), redaction & large-file guard', async () => {
    await withTempDir('dck-step3c-', async (tmpRoot) => {
      const cpGuardProj = path.join(tmpRoot, 'cp-secret-guard');
      fs.mkdirSync(path.join(cpGuardProj, '.dev-coach', 'scripts'), { recursive: true });
      fs.mkdirSync(path.join(cpGuardProj, 'src'), { recursive: true });
      fs.mkdirSync(path.join(cpGuardProj, 'assets'), { recursive: true });
      fs.copyFileSync(
        path.join(KIT_SOURCE_ROOT, 'kit/tools/checkpoint.mjs'),
        path.join(cpGuardProj, '.dev-coach/scripts/checkpoint.mjs')
      );
      fs.cpSync(
        path.join(KIT_SOURCE_ROOT, 'kit/tools/lib'),
        path.join(cpGuardProj, '.dev-coach/scripts/lib'),
        { recursive: true }
      );
      writeTextFile(path.join(cpGuardProj, '.gitignore'), 'node_modules/\n');
      writeTextFile(path.join(cpGuardProj, 'src/app.js'), 'console.log("ok");\n');
      await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'baseline', '--json']);

      // 1) .env 与 .env.local 必须拦截，且 .git/index 保持干净；加入 .gitignore 后放行
      writeTextFile(path.join(cpGuardProj, '.env'), 'PORT=3000\n');
      writeTextFile(path.join(cpGuardProj, '.env.local'), 'LOCAL_PORT=3001\n');
      const envBlockRes = parseJsonStrict(
        (await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'should block env', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(envBlockRes.ok, false);
      assert.ok(
        Array.isArray(envBlockRes.blocked) &&
          envBlockRes.blocked.some((b) => b.path === '.env' && b.reason === 'env-file') &&
          envBlockRes.blocked.some((b) => b.path === '.env.local' && b.reason === 'env-file'),
        'checkpoint.mjs 必须拦截 .env 与 .env.local'
      );
      assert.ok(envBlockRes.error.includes('.gitignore'), '拦截提示必须引导补齐 .gitignore');
      const statusAfterEnvBlock = (await runGitAsync(['status', '--porcelain'], cpGuardProj)).stdout;
      assert.ok(!/^[AM]/m.test(statusAfterEnvBlock), `拦截后不得暂存文件到 Git 索引，实际:\n${statusAfterEnvBlock}`);

      writeTextFile(path.join(cpGuardProj, '.gitignore'), 'node_modules/\n.env\n.env.*\n!.env.example\n');
      const cpAfterGitignore = parseJsonStrict(
        (await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'env gitignored', '--json'])).stdout
      );
      assert.ok(cpAfterGitignore.tag, '将 .env 加入 .gitignore 后应放行存档');

      // 2) .env.example 占位符文件应放行
      writeTextFile(path.join(cpGuardProj, '.env.example'), 'API_KEY=demo\nSECRET_KEY=\n');
      const cpExampleRes = parseJsonStrict(
        (await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'allow env example', '--json'])).stdout
      );
      assert.ok(cpExampleRes.tag, '.env.example 应允许正常提交');

      // 3) 硬编码密钥/私钥/密码必须拦截且输出脱敏
      const fakeSk = ['sk', 'live', '1234567890abcdefghij1234'].join('-');
      const fakeAws = ['AKIA', 'IOSFODNN7EXAMPLE'].join('');
      const fakePem = ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join('');
      const fakeDbPass = 'SuperSecretValue123';
      writeTextFile(
        path.join(cpGuardProj, 'src/secrets.js'),
        [
          `export const k = "${fakeSk}";`,
          `export const aws = "${fakeAws}";`,
          `export const pem = "${fakePem}";`,
          `export const dbPassword = "${fakeDbPass}";`,
          '',
        ].join('\n')
      );
      const secretBlockOut = (
        await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'should block secrets', '--json'], { expectFailure: true })
      ).stdout;
      const secretBlockRes = parseJsonStrict(secretBlockOut);
      assert.equal(secretBlockRes.ok, false);
      assert.ok(
        secretBlockRes.blocked.some((b) => b.path === 'src/secrets.js' && b.reason === 'hardcoded-secret'),
        'checkpoint.mjs 必须拦截硬编码密钥'
      );
      assert.ok(!secretBlockOut.includes(fakeSk), '输出中严禁回显明文 sk 密钥');
      assert.ok(!secretBlockOut.includes(fakeDbPass), '输出中严禁回显明文密码');

      // 3c-extra) JSON 带引号键名、>16KB 单行压缩文件与 Stripe sk_live_ 下划线密钥拦截
      const jsonPass = 'MySecretPassword123';
      const jsonApiKey = 'RealApiKeyValue999';
      writeTextFile(
        path.join(cpGuardProj, 'config.json'),
        JSON.stringify({ password: jsonPass, api_key: jsonApiKey })
      );
      const jsonBlockOut = (
        await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'should block json quoted secret', '--json'], { expectFailure: true })
      ).stdout;
      const jsonBlockRes = parseJsonStrict(jsonBlockOut);
      assert.equal(jsonBlockRes.ok, false);
      assert.ok(
        jsonBlockRes.blocked.some((b) => b.path === 'config.json' && b.reason === 'hardcoded-secret'),
        'checkpoint.mjs 必须拦截 JSON 带引号键名的硬编码密码/API Key'
      );
      assert.ok(!jsonBlockOut.includes(jsonPass) && !jsonBlockOut.includes(jsonApiKey), 'JSON 密钥拦截输出必须脱敏');
      fs.rmSync(path.join(cpGuardProj, 'config.json'));

      const longPad = 'var a=1;'.repeat(2100);
      writeTextFile(path.join(cpGuardProj, 'src/bundle.min.js'), `${longPad}window.__k="${fakeSk}";\n`);
      const longLineOut = (
        await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'should block >16KB minified line secret', '--json'], { expectFailure: true })
      ).stdout;
      const longLineRes = parseJsonStrict(longLineOut);
      assert.equal(longLineRes.ok, false);
      assert.ok(
        longLineRes.blocked.some((b) => b.path === 'src/bundle.min.js' && b.reason === 'hardcoded-secret'),
        'checkpoint.mjs 必须拦截 >16KB 单行压缩代码中的高置信密钥'
      );
      assert.ok(!longLineOut.includes(fakeSk), '超长单行密钥拦截输出必须脱敏');
      fs.rmSync(path.join(cpGuardProj, 'src/bundle.min.js'));

      const fakeStripeSk = ['sk', 'live', '1234567890abcdefghijklmnop'].join('_');
      writeTextFile(path.join(cpGuardProj, 'src/stripe.js'), `export const stripeKey = "${fakeStripeSk}";\n`);
      const stripeOut = (
        await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'should block stripe sk_live_', '--json'], { expectFailure: true })
      ).stdout;
      const stripeRes = parseJsonStrict(stripeOut);
      assert.equal(stripeRes.ok, false);
      assert.ok(
        stripeRes.blocked.some(
          (b) => b.path === 'src/stripe.js' && b.reason === 'hardcoded-secret' && b.rule === 'api-key-sk'
        ),
        'checkpoint.mjs 必须拦截 sk_live_... 下划线密钥'
      );
      assert.ok(!stripeOut.includes(fakeStripeSk), 'sk_live_ 密钥拦截输出必须脱敏');
      fs.rmSync(path.join(cpGuardProj, 'src/stripe.js'));

      // 3c-edge) 链式调用属性赋值、带内部下划线的 sk_live_ 密钥与跨边界超长密钥
      const dotCallPass = 'DotCallSecretPassword123';
      writeTextFile(path.join(cpGuardProj, 'src/dotcall.js'), `getConfig().password = "${dotCallPass}";\n`);
      const dotCallOut = (
        await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'should block dotcall password', '--json'], { expectFailure: true })
      ).stdout;
      const dotCallRes = parseJsonStrict(dotCallOut);
      assert.equal(dotCallRes.ok, false);
      assert.ok(
        dotCallRes.blocked.some(
          (b) => b.path === 'src/dotcall.js' && b.reason === 'hardcoded-secret' && b.rule === 'hardcoded-credential'
        ),
        `checkpoint.mjs 必须拦截 getConfig().password 链式赋值，实际: ${dotCallOut}`
      );
      assert.ok(!dotCallOut.includes(dotCallPass), '链式调用密码拦截输出必须脱敏');
      fs.rmSync(path.join(cpGuardProj, 'src/dotcall.js'));

      const fakeStripeUnderscoreSk = ['sk', 'live', '51H8x', 'abc123def456ghi789'].join('_');
      writeTextFile(path.join(cpGuardProj, 'src/stripe-underscore.js'), `export const stripeKey = "${fakeStripeUnderscoreSk}";\n`);
      const stripeUnderscoreOut = (
        await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'should block sk_live_ with underscore', '--json'], { expectFailure: true })
      ).stdout;
      const stripeUnderscoreRes = parseJsonStrict(stripeUnderscoreOut);
      assert.equal(stripeUnderscoreRes.ok, false);
      assert.ok(
        stripeUnderscoreRes.blocked.some(
          (b) => b.path === 'src/stripe-underscore.js' && b.reason === 'hardcoded-secret' && b.rule === 'api-key-sk'
        ),
        'checkpoint.mjs 必须拦截内部含下划线的 sk_live_ 密钥'
      );
      assert.ok(!stripeUnderscoreOut.includes(fakeStripeUnderscoreSk), '内部含下划线 sk_live_ 拦截输出必须脱敏');
      fs.rmSync(path.join(cpGuardProj, 'src/stripe-underscore.js'));

      const straddlePad = 'var p=1;'.repeat(1940);
      const straddleSecret = `StraddleSec_${'x'.repeat(1260)}_End9`;
      writeTextFile(path.join(cpGuardProj, 'src/straddle.min.js'), `${straddlePad}const api_key="${straddleSecret}";\n`);
      const straddleOut = (
        await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'should block >1.2KB straddling secret', '--json'], { expectFailure: true })
      ).stdout;
      const straddleRes = parseJsonStrict(straddleOut);
      assert.equal(straddleRes.ok, false);
      assert.ok(
        straddleRes.blocked.some(
          (b) => b.path === 'src/straddle.min.js' && b.reason === 'hardcoded-secret' && b.rule === 'hardcoded-credential'
        ),
        'checkpoint.mjs 必须拦截跨越 15360/16384 边界的超长(>1.2KB)引号凭据'
      );
      assert.ok(!straddleOut.includes(straddleSecret), '跨块超长凭据拦截输出必须脱敏');
      fs.rmSync(path.join(cpGuardProj, 'src/straddle.min.js'));

      writeTextFile(
        path.join(cpGuardProj, 'src/secrets.js'),
        'export const k = process.env.API_KEY;\nexport const dbPassword = process.env.DB_PASSWORD;\n'
      );
      const cpCleanSecret = parseJsonStrict(
        (await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'use env vars', '--json'])).stdout
      );
      assert.ok(cpCleanSecret.tag, '改用 process.env 后应正常通过');

      // 4) 超限大文件 (>5MB 及环境变量覆盖阈值)
      fs.writeFileSync(path.join(cpGuardProj, 'assets/huge.bin'), Buffer.alloc(5 * 1024 * 1024 + 1024, 0x61));
      const largeBlockRes = parseJsonStrict(
        (await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'should block large file', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(largeBlockRes.ok, false);
      assert.ok(
        largeBlockRes.blocked.some((b) => b.path === 'assets/huge.bin' && b.reason === 'large-file'),
        'checkpoint.mjs 必须拦截超过 5MB 的大文件'
      );
      assert.ok(largeBlockRes.error.includes('.gitignore'), '大文件拦截必须提示加入 .gitignore');

      fs.appendFileSync(path.join(cpGuardProj, '.gitignore'), 'assets/huge.bin\n', 'utf8');
      fs.writeFileSync(path.join(cpGuardProj, 'assets/medium.bin'), Buffer.alloc(2048, 0x62));
      const mediumRes = await runToolAsync(
        cpGuardProj,
        'checkpoint.mjs',
        ['save', 'custom max bytes', '--json'],
        { env: { DEV_COACH_CHECKPOINT_MAX_BYTES: '1024' }, expectFailure: true }
      );
      const mediumParsed = parseJsonStrict(mediumRes.stdout);
      assert.equal(
        mediumParsed.ok === false && mediumParsed.blocked.some((b) => b.path === 'assets/medium.bin' && b.reason === 'large-file'),
        true,
        'DEV_COACH_CHECKPOINT_MAX_BYTES 阈值覆盖必须生效'
      );
      fs.rmSync(path.join(cpGuardProj, 'assets/medium.bin'));

      // 5) 已被 git add -f 暂存/追踪的 .env 必须拦截并引导 git rm --cached
      await runGitAsync(['add', '-f', '.env'], cpGuardProj);
      const stagedEnvRes = parseJsonStrict(
        (await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'staged env blocked', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(stagedEnvRes.ok, false);
      assert.ok(
        stagedEnvRes.error.includes('git rm --cached') || stagedEnvRes.error.includes('git reset HEAD'),
        `已暂存/追踪的 .env 必须提示取消追踪或暂存，实际: ${stagedEnvRes.error}`
      );
      await runGitAsync(['rm', '--cached', '.env'], cpGuardProj);
      const cpUnstagedEnv = parseJsonStrict(
        (await runToolAsync(cpGuardProj, 'checkpoint.mjs', ['save', 'after rm cached env', '--json'])).stdout
      );
      assert.ok(cpUnstagedEnv.tag, '取消追踪 .env 后应恢复正常存档');
    });
  });

  it('Step 3d (M2 Regression): Read-only .git/info/exclude structured error + --fallback-backup snapshot', async () => {
    await withTempDir('dck-step3d-', async (tmpRoot) => {
      const cpReadonlyProj = path.join(tmpRoot, 'cp-readonly-git');
      fs.mkdirSync(path.join(cpReadonlyProj, '.dev-coach', 'scripts'), { recursive: true });
      fs.copyFileSync(
        path.join(KIT_SOURCE_ROOT, 'kit/tools/checkpoint.mjs'),
        path.join(cpReadonlyProj, '.dev-coach/scripts/checkpoint.mjs')
      );
      fs.cpSync(
        path.join(KIT_SOURCE_ROOT, 'kit/tools/lib'),
        path.join(cpReadonlyProj, '.dev-coach/scripts/lib'),
        { recursive: true }
      );
      writeTextFile(path.join(cpReadonlyProj, 'src/index.js'), 'export const v = 1;\n');
      await runGitAsync(['init', '-b', 'main'], cpReadonlyProj);
      await runGitAsync(['config', 'user.name', 'RO Tester'], cpReadonlyProj);
      await runGitAsync(['config', 'user.email', 'ro@local'], cpReadonlyProj);
      await runGitAsync(['add', '-A'], cpReadonlyProj);
      await runGitAsync(['commit', '-m', 'init readonly fixture'], cpReadonlyProj);

      const excludeFile = path.join(cpReadonlyProj, '.git', 'info', 'exclude');
      writeTextFile(excludeFile, '# initial exclude\n');
      fs.chmodSync(excludeFile, 0o444);
      try {
        writeTextFile(path.join(cpReadonlyProj, 'src/index.js'), 'export const v = 2;\n');
        if (typeof process.getuid !== 'function' || process.getuid() !== 0) {
          const roErrOut = (
            await runToolAsync(cpReadonlyProj, 'checkpoint.mjs', ['save', 'readonly exclude check', '--json'], { expectFailure: true })
          ).stdout;
          const roErr = parseJsonStrict(roErrOut);
          assert.equal(roErr.ok, false, '只读 .git/info/exclude 必须返回 ok: false');
          assert.equal(roErr.sandboxReadonlyGit, true, '只读 .git 失败必须返回 sandboxReadonlyGit: true');
          assert.ok(
            Array.isArray(roErr.guidance) &&
              roErr.guidance.some((g) => g.includes('danger-full-access')) &&
              roErr.guidance.some((g) => g.includes('--fallback-backup')),
            `只读 .git guidance 应包含 danger-full-access 与 --fallback-backup，实际: ${roErrOut}`
          );
        }
        const fbRes = parseJsonStrict(
          (await runToolAsync(cpReadonlyProj, 'checkpoint.mjs', ['save', 'readonly fallback snapshot', '--fallback-backup', '--json'])).stdout
        );
        assert.equal(fbRes.ok, true);
        assert.equal(fbRes.fallbackBackup, true);
        assert.ok(fbRes.filesCount >= 1, 'fallbackBackup 应至少备份 1 个改动文件');
        assert.ok(fs.existsSync(path.join(cpReadonlyProj, fbRes.manifestPath)), 'fallbackBackup 应生成 manifest.json');
        assert.ok(fs.existsSync(path.join(cpReadonlyProj, fbRes.sha256SumsPath)), 'fallbackBackup 应生成 SHA256SUMS');
      } finally {
        fs.chmodSync(excludeFile, 0o644);
      }
    });
  });

  it('T2-F5-04: checkpoint.mjs excludes runtime .dev-coach JSONs from commits and preserves .dev-coach on restore', async () => {
    await withTempDir('dck-t2f504-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'src/app.js': 'export const v = 1;\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      await runToolAsync(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);
      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'cp-excl',
        '--id', 'M1',
        '--title', 'CP',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'Task 1', wave: 1 }]),
        '--json',
      ]);

      const cp1 = parseJsonStrict((await runToolAsync(proj, 'checkpoint.mjs', ['save', 'v1', '--json'])).stdout, 'cp save v1');
      const cpId = cp1.checkpoint ? cp1.checkpoint.id : cp1.id;
      assert.ok(cpId, 'Expected checkpoint id from checkpoint.mjs save --json');

      const committedFiles = (await runGitAsync(['ls-tree', '-r', '--name-only', 'HEAD'], proj)).stdout.split(/\r?\n/);
      for (const excluded of [
        '.dev-coach/checkpoints.json',
        '.dev-coach/config.json',
        '.dev-coach/milestone-progress.json',
      ]) {
        assert.equal(committedFiles.includes(excluded), false, `${excluded} must NOT be committed by checkpoint.mjs`);
      }

      writeTextFile(path.join(proj, 'src/app.js'), 'export const v = 2;\n');
      await runToolAsync(proj, 'progress.mjs', ['update-task', '--id', 'T1', '--status', 'done', '--json']);
      await runToolAsync(proj, 'checkpoint.mjs', ['restore', cpId]);

      assert.equal(normLf(readTextFile(path.join(proj, 'src/app.js'))), 'export const v = 1;\n');
      assert.ok(fs.existsSync(path.join(proj, '.dev-coach', 'config.json')));
      const mp = parseJsonStrict(readTextFile(path.join(proj, '.dev-coach', 'milestone-progress.json')));
      assert.equal(mp.completionPercent, 100, 'Runtime progress must survive checkpoint restore');
    });
  });

  it('T5-04: checkpoint.mjs excludes runtime files & .state.lock, untracks committed runtime files, preserves --json labels, and shell-off cleans exclude rules', async () => {
    await withTempDir('dck-t504-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'src/app.js': 'export const v = 1;\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      // 1. Save checkpoint BEFORE init-config / init-milestone exist
      await runToolAsync(proj, 'checkpoint.mjs', ['save', 'before-runtime-files', '--json']);
      await runToolAsync(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'non-ui', '--json']);
      await runToolAsync(proj, 'progress.mjs', [
        'init-milestone',
        '--slug', 'cp-adv',
        '--id', 'M1',
        '--title', 'CP Adv',
        '--tasks-json', JSON.stringify([{ id: 'T1', title: 'A', wave: 1 }]),
        '--json',
      ]);

      const excludeText = readTextFile(path.join(proj, '.git', 'info', 'exclude'));
      for (const rel of [
        '.dev-coach/checkpoints.json',
        '.dev-coach/config.json',
        '.dev-coach/milestone-progress.json',
        '.dev-coach/.state.lock',
      ]) {
        assert.ok(excludeText.includes(rel), `.git/info/exclude missing ${rel}`);
      }
      assert.equal((await runGitAsync(['status', '--porcelain'], proj)).stdout.trim(), '', 'git status must stay clean after init-config/init-milestone');

      // 2. Previously committed runtime file is cleanly untracked on checkpoint save
      await runGitAsync(['add', '-f', '.dev-coach/config.json'], proj);
      await runGitAsync(['-c', 'user.name=Test', '-c', 'user.email=test@local', 'commit', '-m', 'accidentally track config'], proj);
      await runToolAsync(proj, 'progress.mjs', ['init-config', '--mode', 'managed', '--category', 'ui', '--json']);
      await runToolAsync(proj, 'checkpoint.mjs', ['save', 'untrack-runtime', '--json']);

      assert.equal(
        (await runGitAsync(['ls-files', '--', '.dev-coach/config.json'], proj)).stdout.trim(),
        '',
        '.dev-coach/config.json must be untracked after checkpoint save'
      );
      assert.equal((await runGitAsync(['status', '--porcelain'], proj)).stdout.trim(), '', 'git status must be clean after untracking');
      assert.ok(fs.existsSync(path.join(proj, '.dev-coach', 'config.json')), '.dev-coach/config.json must remain on disk');

      // 3. Literal "--json" label via CLI `-- --json` and board.mjs POST /api/checkpoint/save
      writeTextFile(path.join(proj, 'src/app.js'), 'export const v = 2;\n');
      const cliLabelRes = parseJsonStrict(
        (await runToolAsync(proj, 'checkpoint.mjs', ['save', '--json', '--', '--json'])).stdout,
        'checkpoint save -- --json'
      );
      assert.equal(cliLabelRes.label, '--json');

      writeTextFile(path.join(proj, 'src/app.js'), 'export const v = 3;\n');
      await withBoardServer(proj, async ({ port }) => {
        const res = await httpRequest(port, 'POST', '/api/checkpoint/save', { label: '--json' });
        assert.equal(res.status, 200);
        const data = parseJsonStrict(res.body, 'POST /api/checkpoint/save --json label');
        assert.equal(data.status.checkpoints[0].label, '--json', 'board.mjs must preserve literal "--json" checkpoint label');
      });

      // 4. P4.1: .dev-coach/.state.lock on disk is excluded from git commits & cleaned up by shell-off
      writeTextFile(path.join(proj, '.dev-coach', '.state.lock'), '99999\n');
      writeTextFile(path.join(proj, 'src/app.js'), 'export const v = 4;\n');
      await runToolAsync(proj, 'checkpoint.mjs', ['save', 'with-state-lock', '--json']);
      const headFiles = (await runGitAsync(['ls-tree', '-r', '--name-only', 'HEAD'], proj)).stdout.split(/\r?\n/);
      assert.equal(headFiles.includes('.dev-coach/.state.lock'), false, '.dev-coach/.state.lock must never be committed to HEAD');
      assert.equal((await runGitAsync(['ls-files', '--', '.dev-coach/.state.lock'], proj)).stdout.trim(), '');
      assert.equal((await runGitAsync(['status', '--porcelain'], proj)).stdout.trim(), '');

      const shellOffRes = await runNodeAsync(
        path.join(KIT_SOURCE_ROOT, 'kit', 'tools', 'continue.mjs'),
        ['shell-off', '--target', proj, '--json'],
        { cwd: KIT_SOURCE_ROOT }
      );
      const shellOffJson = parseJsonStrict(shellOffRes.stdout, 'shell-off after .state.lock');
      assert.equal(shellOffJson.ok, true);
      assert.equal(shellOffJson.clean, true);
      assert.equal(fs.existsSync(path.join(proj, '.dev-coach')), false);
      const excludeAfterOff = readTextFile(path.join(proj, '.git', 'info', 'exclude'));
      assert.equal(excludeAfterOff.includes('.dev-coach/.state.lock'), false);
    });
  });
});
