import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  bootstrapRepoAsync,
  createGitRepoAsync,
  httpRequest,
  normLf,
  parseJsonStrict,
  readTextFile,
  runToolAsync,
  withBoardServer,
  withTempDir,
  writeSpecStages,
  writeTextFile,
} from './helpers/e2e-helpers.mjs';
import { stripAdapterCheatSheet } from '../../kit/tools/lib/host-render.mjs';

describe('Spec Gates & S/M/L Lanes Suite', { concurrency: 3 }, () => {
  it('Step 2 (2a-2e): Four sequential stage gates, out-of-order blocking, UI prototype.html & non-UI checks', async () => {
    await withTempDir('dck-step2ae-', async (tmpRoot) => {
      const newProj = path.join(tmpRoot, 'proj');
      fs.mkdirSync(newProj, { recursive: true });
      await bootstrapRepoAsync(newProj, ['cursor', 'codex']);

      const featDir = path.join(newProj, 'specs/active/hello-btn');
      fs.mkdirSync(featDir, { recursive: true });
      const writeStageFiles = (opts) => {
        writeTextFile(
          path.join(featDir, 'brief.md'),
          `# 首页按钮\n\n- 状态: ${opts.briefStatus || '待确认'}\n\n> 提示：不要误把正文里的 状态: 已确认 当作已确认。\n`
        );
        writeTextFile(
          path.join(featDir, 'prototype.md'),
          `# 首页按钮原型\n\n- 项目类型: ${opts.category || '非界面类'}\n- 状态: ${opts.protoStatus || '待确认'}\n\n## 交互说明\n- 按钮交互原型\n`
        );
        if (opts.protoHtml !== undefined) {
          writeTextFile(path.join(featDir, 'prototype.html'), opts.protoHtml);
        } else if (fs.existsSync(path.join(featDir, 'prototype.html'))) {
          fs.rmSync(path.join(featDir, 'prototype.html'));
        }
        writeTextFile(
          path.join(featDir, 'architecture.md'),
          `# 首页按钮架构\n\n- 状态: ${opts.archStatus || '待确认'}\n- 锁定技术栈: Vite + React + Tailwind CSS\n\n## 模块分工\n- UI 按钮组件\n`
        );
        writeTextFile(
          path.join(featDir, 'milestone.md'),
          [
            '# 里程碑方案 M1：首页按钮',
            '',
            `- 状态: ${opts.milestoneStatus || '待确认'}`,
            '- 里程碑编号: M1',
            '',
            opts.omitReqHeading ? '## 目标' : '## 本里程碑解决的需求',
            '- 新增首页可点击按钮',
            '',
            opts.omitTaskHeading ? '## 事项' : '## 本里程碑开启的开发任务',
            '| 任务ID | 任务内容 | 涉及文件 | 依赖 | 波次 |',
            '| :--- | :--- | :--- | :--- | :--- |',
            '| T1 | 添加按钮与测试 | `src/button.js` | 无 | Wave 1 |',
            '',
          ].join('\n')
        );
        writeTextFile(path.join(featDir, 'plan.md'), opts.planContent || '# 计划\n\n- [ ] 切片 1: 添加按钮\n');
        writeTextFile(path.join(featDir, 'changes.md'), '# 变化\n\n## 新增\n- 首页按钮\n');
      };

      // 2a. 全部待确认时，结构校验通过，但所有阶段门禁必须拦截
      writeStageFiles({});
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn']);
      for (const st of ['brief', 'prototype', 'architecture', 'milestone', 'apply']) {
        await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn', '--stage', st], { expectFailure: true });
      }
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn', '--require-approved'], { expectFailure: true });

      // 2b. 跳级逆序违规必须无条件拦截（即使未传 --stage）
      writeStageFiles({ briefStatus: '待确认', protoStatus: '已确认' });
      const orderErr1 = (await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn'], { expectFailure: true })).combined;
      assert.ok(orderErr1.includes('阶段顺序违规'), `prototype 越级确认应报阶段顺序违规:\n${orderErr1}`);

      writeStageFiles({ briefStatus: '已确认', protoStatus: '待确认', archStatus: '已确认' });
      const orderErr2 = (await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn'], { expectFailure: true })).combined;
      assert.ok(orderErr2.includes('阶段顺序违规'), `architecture 越级确认应报阶段顺序违规:\n${orderErr2}`);

      writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', archStatus: '待确认', milestoneStatus: '已确认' });
      const orderErr3 = (await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn'], { expectFailure: true })).combined;
      assert.ok(orderErr3.includes('阶段顺序违规'), `milestone 越级确认应报阶段顺序违规:\n${orderErr3}`);

      // 2c. 界面类项目缺少/空 prototype.html 阻断；补齐后放行；非界面类无需 prototype.html
      writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', category: '界面类' });
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn', '--stage', 'prototype'], { expectFailure: true });
      writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', category: '界面类', protoHtml: '   \n' });
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn', '--stage', 'prototype'], { expectFailure: true });
      writeStageFiles({
        briefStatus: '已确认',
        protoStatus: '已确认',
        category: '界面类',
        protoHtml: '<!doctype html><html><body><button>Demo</button></body></html>\n',
      });
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn', '--stage', 'prototype']);
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn', '--stage', 'architecture'], { expectFailure: true });

      writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', category: '非界面类' });
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn', '--stage', 'prototype']);

      // 2d. 缺少状态行、缺少任务清单、milestone 缺章节时必须拦截
      writeTextFile(path.join(featDir, 'brief.md'), '# 首页按钮\n\n缺少状态行\n');
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn'], { expectFailure: true });

      writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', archStatus: '已确认', planContent: '# 计划\n\n没有任何勾选任务\n' });
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn'], { expectFailure: true });

      writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', archStatus: '已确认', omitReqHeading: true });
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn'], { expectFailure: true });
      writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', archStatus: '已确认', omitTaskHeading: true });
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn'], { expectFailure: true });

      // 2e. 架构与里程碑逐步确认，未确认 milestone 前阻断 apply
      writeStageFiles({ briefStatus: '已确认', protoStatus: '已确认', archStatus: '已确认', milestoneStatus: '待确认' });
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn', '--stage', 'architecture']);
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn', '--stage', 'milestone'], { expectFailure: true });
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn', '--stage', 'apply'], { expectFailure: true });
      await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn', '--require-approved'], { expectFailure: true });

      writeStageFiles({
        briefStatus: '已确认',
        protoStatus: '已确认',
        archStatus: '已确认',
        milestoneStatus: '已确认',
        category: '界面类',
        protoHtml: '<!doctype html><html><body><button>Hello</button></body></html>\n',
      });
      const finalGateJson = parseJsonStrict(
        (await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn', '--require-approved', '--json'])).stdout
      );
      assert.equal(finalGateJson.ok, true);
      assert.equal(finalGateJson.features[0].projectCategory, 'ui');
      assert.deepEqual(finalGateJson.features[0].gates, {
        brief: true,
        prototype: true,
        architecture: true,
        milestone: true,
        apply: true,
      });

      // 非界面类/文字原型若误生成 prototype.html 也必须被拦截
      writeStageFiles({
        briefStatus: '已确认',
        protoStatus: '已确认',
        category: '非界面类',
        protoHtml: '<html><body>多余网页原型</body></html>',
      });
      const nonUiHtmlErr = (
        await runToolAsync(newProj, 'spec-check.mjs', ['hello-btn', '--stage', 'prototype'], { expectFailure: true })
      ).combined;
      assert.ok(nonUiHtmlErr.includes('prototype.html'), `非界面类附带 prototype.html 应被拦截:\n${nonUiHtmlErr}`);
    });
  });

  it('Step 2 (2f): 免原型 skips prototype gate and rejects extra prototype.html', async () => {
    await withTempDir('dck-step2f-', async (tmpRoot) => {
      const newProj = path.join(tmpRoot, 'proj');
      fs.mkdirSync(newProj, { recursive: true });
      await bootstrapRepoAsync(newProj, ['cursor', 'codex']);

      const dbSlug = 'db-import-refactor';
      const dbFeatDir = path.join(newProj, 'specs/active', dbSlug);
      writeTextFile(
        path.join(dbFeatDir, 'brief.md'),
        '# 商品数据入库与表结构改造\n\n- 状态: 待确认\n- 原型需求: 免原型\n- 免原型原因: 纯数据库表结构改造与数据入库，不涉及页面变更\n'
      );
      writeTextFile(
        path.join(dbFeatDir, 'architecture.md'),
        '# 数据库改造架构\n\n- 状态: 已确认\n\n## 表结构与数据流\n- 仅调整数据库表与导入脚本\n'
      );
      const dbOrderErr = (await runToolAsync(newProj, 'spec-check.mjs', [dbSlug], { expectFailure: true })).combined;
      assert.ok(dbOrderErr.includes('阶段顺序违规'), `brief 未确认时免原型也不得越级确认架构:\n${dbOrderErr}`);

      writeTextFile(
        path.join(dbFeatDir, 'brief.md'),
        '# 商品数据入库与表结构改造\n\n- 状态: 已确认\n- 原型需求: 免原型\n- 免原型原因: 纯数据库表结构改造与数据入库，不涉及页面变更\n'
      );
      writeTextFile(
        path.join(dbFeatDir, 'architecture.md'),
        '# 数据库改造架构\n\n- 状态: 待确认\n\n## 表结构与数据流\n- 仅调整数据库表与导入脚本\n'
      );
      await runToolAsync(newProj, 'spec-check.mjs', [dbSlug, '--stage', 'brief']);
      const dbProtoPass = parseJsonStrict(
        (await runToolAsync(newProj, 'spec-check.mjs', [dbSlug, '--stage', 'prototype', '--json'])).stdout
      );
      assert.equal(dbProtoPass.ok, true);
      assert.equal(dbProtoPass.features[0].prototypeMode, 'none');
      assert.equal(dbProtoPass.features[0].prototypeSkipped, true);
      assert.equal(dbProtoPass.features[0].gates.prototype, true);
      await runToolAsync(newProj, 'spec-check.mjs', [dbSlug, '--stage', 'architecture'], { expectFailure: true });

      // 免原型变更若误生成 prototype.html 必须被拦截
      writeTextFile(path.join(dbFeatDir, 'prototype.html'), '<html><body>多余原型</body></html>');
      const dbExtraHtmlErr = (
        await runToolAsync(newProj, 'spec-check.mjs', [dbSlug, '--stage', 'prototype'], { expectFailure: true })
      ).combined;
      assert.ok(dbExtraHtmlErr.includes('prototype.html'), `免原型附带 prototype.html 应被拦截:\n${dbExtraHtmlErr}`);
      fs.rmSync(path.join(dbFeatDir, 'prototype.html'));

      writeTextFile(
        path.join(dbFeatDir, 'architecture.md'),
        '# 数据库改造架构\n\n- 状态: 已确认\n\n## 表结构与数据流\n- 仅调整数据库表与导入脚本\n'
      );
      writeTextFile(
        path.join(dbFeatDir, 'milestone.md'),
        [
          '# 里程碑方案 M1：数据库改造与入库',
          '',
          '- 状态: 已确认',
          '- 里程碑编号: M1',
          '',
          '## 本里程碑解决的需求',
          '- 完成商品表扩展与数据入库脚本',
          '',
          '## 本里程碑开启的开发任务',
          '| 任务ID | 任务内容 | 涉及文件 | 依赖 | 波次 |',
          '| :--- | :--- | :--- | :--- | :--- |',
          '| T1 | 扩展商品表并导入初始数据 | `scripts/import-products.js` | 无 | Wave 1 |',
          '',
        ].join('\n')
      );
      writeTextFile(path.join(dbFeatDir, 'plan.md'), '# 计划\n\n- [ ] 切片 1: 扩展表结构并入库\n');
      writeTextFile(path.join(dbFeatDir, 'changes.md'), '# 变化\n\n## 新增\n- 商品数据入库\n');
      const dbApplyPass = parseJsonStrict(
        (await runToolAsync(newProj, 'spec-check.mjs', [dbSlug, '--stage', 'apply', '--require-approved', '--json'])).stdout
      );
      assert.equal(dbApplyPass.ok, true);
      assert.equal(dbApplyPass.features[0].prototypeMode, 'none');
      assert.equal(dbApplyPass.features[0].prototypeSkipped, true);
      assert.deepEqual(dbApplyPass.features[0].gates, {
        brief: true,
        prototype: true,
        architecture: true,
        milestone: true,
        apply: true,
      });
    });
  });

  it('Step 13 (13a-13g): P0 S/M/L lanes, board integration, fenced M-spoof, --lane l override & F01/F04 contract parity', async () => {
    await withTempDir('dck-step13-', async (tmpRoot) => {
      const laneProj = path.join(tmpRoot, 'sml-lanes-e2e');
      fs.mkdirSync(laneProj, { recursive: true });
      await bootstrapRepoAsync(laneProj, ['cursor', 'codex']);

      // 13a. 空 specs/active/
      const emptyDefaultRes = parseJsonStrict(
        (await runToolAsync(laneProj, 'spec-check.mjs', ['--require-approved', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(emptyDefaultRes.ok, false, '空 specs/active/ 默认 --require-approved 必须拦截');

      const emptyLaneSRes = parseJsonStrict(
        (await runToolAsync(laneProj, 'spec-check.mjs', ['--lane', 's', '--require-approved', '--json'])).stdout
      );
      assert.equal(emptyLaneSRes.ok, true);
      assert.equal(emptyLaneSRes.lane, 's');

      // 13b. S 级显式 brief.md
      const sDir = path.join(laneProj, 'specs/active/fix-typo');
      writeTextFile(path.join(sDir, 'brief.md'), '# 文案微调\n\n- 风险等级: S\n- 状态: 已确认\n');
      const sFeatureRes = parseJsonStrict(
        (await runToolAsync(laneProj, 'spec-check.mjs', ['fix-typo', '--stage', 'apply', '--require-approved', '--json'])).stdout
      );
      assert.equal(sFeatureRes.ok, true);
      assert.equal(sFeatureRes.features[0].lane, 's');
      assert.equal(sFeatureRes.features[0].stageApproved, true);
      fs.rmSync(sDir, { recursive: true, force: true });

      // 13c. M 级非界面（brief.md + plan.md）与 board.mjs /api/status + 0 字节 prototype.md + 密钥 HTTP 500
      const mDir = path.join(laneProj, 'specs/active/add-export');
      writeTextFile(
        path.join(mDir, 'brief.md'),
        '# 导出功能\n\n- 风险等级: M\n- 原型需求: 免原型\n- 状态: 已确认\n'
      );
      writeTextFile(
        path.join(mDir, 'plan.md'),
        '# 切片计划\n\n- 状态: 待确认\n\n## 影响范围\n- 预计新增/修改的文件：`src/export.js`\n- 明确不触碰的既有文件/模块：`src/auth.js`\n\n- [ ] T1：实现 CSV 导出\n'
      );
      const mPendingRes = parseJsonStrict(
        (await runToolAsync(laneProj, 'spec-check.mjs', ['add-export', '--stage', 'apply', '--require-approved', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(mPendingRes.ok, false, 'M 级 plan.md 为待确认时必须阻断 apply');

      await withBoardServer(laneProj, async ({ port }) => {
        const pendingBoardRes = await httpRequest(port, 'GET', '/api/status');
        assert.equal(pendingBoardRes.status, 200);
        const pendingBoardData = parseJsonStrict(pendingBoardRes.body);
        assert.ok(
          pendingBoardData.stage < 5,
          `M 级 plan.md 为待确认时 board.mjs stage 必须 < 5，实际: ${pendingBoardData.stage}`
        );
        assert.equal(pendingBoardData.activeChange.gates.apply, false);

        // M 级未声明免原型且存在 0 字节 prototype.md 时，board.mjs 与 spec-check.mjs 均判定原型未通过
        writeTextFile(path.join(mDir, 'brief.md'), '# 导出功能\n\n- 风险等级: M\n- 状态: 已确认\n');
        writeTextFile(path.join(mDir, 'prototype.md'), '');
        const emptyProtoSpec = parseJsonStrict(
          (await runToolAsync(laneProj, 'spec-check.mjs', ['add-export', '--stage', 'prototype', '--require-approved', '--json'], { expectFailure: true })).stdout
        );
        assert.equal(emptyProtoSpec.ok, false, 'M 级 0 字节 prototype.md 时 spec-check.mjs 必须阻断');
        const emptyProtoData = parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body);
        assert.equal(emptyProtoData.activeChange.gates.prototype, false, 'M 级 0 字节 prototype.md 不得显示为已跳过/通过');
        fs.rmSync(path.join(mDir, 'prototype.md'));
        writeTextFile(
          path.join(mDir, 'brief.md'),
          '# 导出功能\n\n- 风险等级: M\n- 原型需求: 免原型\n- 状态: 已确认\n'
        );

        writeTextFile(
          path.join(mDir, 'plan.md'),
          '# 切片计划\n\n- 状态: 已确认\n\n## 影响范围\n- 预计新增/修改的文件：`src/export.js`\n- 明确不触碰的既有文件/模块：`src/auth.js`\n\n- [ ] T1：实现 CSV 导出\n'
        );
        const mReadyRes = parseJsonStrict(
          (await runToolAsync(laneProj, 'spec-check.mjs', ['add-export', '--stage', 'apply', '--require-approved', '--json'])).stdout
        );
        assert.equal(mReadyRes.ok, true);
        assert.equal(mReadyRes.features[0].lane, 'm');
        assert.equal(mReadyRes.features[0].prototypeSkipped, true);
        assert.equal(mReadyRes.features[0].gates.architecture, true);
        assert.equal(mReadyRes.features[0].gates.milestone, true);
        assert.equal(mReadyRes.features[0].gates.apply, true);

        const laneStatus = await httpRequest(port, 'GET', '/api/status');
        assert.equal(laneStatus.status, 200);
        const laneData = parseJsonStrict(laneStatus.body);
        assert.equal(laneData.stage, 5, 'M 级通过门禁后 board.mjs stage 应直接推进到 5');
        assert.equal(laneData.activeChange.lane, 'm', 'board.mjs activeChange 应标注 lane === m');
        assert.equal(laneData.activeChange.gates.apply, true);

        // POST /api/checkpoint/save 遇到硬编码密钥时应返回 HTTP 500 且输出脱敏
        const boardSecret = ['sk', 'live', 'boardHttpSecret99999999'].join('_');
        writeTextFile(path.join(laneProj, 'src/leak.js'), `export const k = "${boardSecret}";\n`);
        const blockedHttpSave = await httpRequest(port, 'POST', '/api/checkpoint/save', {
          label: 'blocked by secret',
        });
        assert.equal(blockedHttpSave.status, 500, 'POST /api/checkpoint/save 被密钥拦截时应返回 HTTP 500');
        assert.ok(!blockedHttpSave.body.includes(boardSecret), 'board HTTP 500 错误不得回显明文密钥');
        fs.rmSync(path.join(laneProj, 'src/leak.js'));
      });

      // 13d. M 级单文件合并 brief + plan
      const mInlineDir = path.join(laneProj, 'specs/active/inline-m');
      writeTextFile(
        path.join(mInlineDir, 'brief.md'),
        '# 轻量单文件\n\n- 风险等级: M\n- 状态: 已确认\n\n- [ ] T1：单文件切片任务\n'
      );
      const mInlineRes = parseJsonStrict(
        (await runToolAsync(laneProj, 'spec-check.mjs', ['inline-m', '--stage', 'apply', '--require-approved', '--json'])).stdout
      );
      assert.equal(mInlineRes.ok, true);
      assert.equal(mInlineRes.features[0].lane, 'm');
      assert.equal(mInlineRes.features[0].tasks.total, 1);

      // 13e. M 级界面改动（原型需求: 界面原型）
      const mUiDir = path.join(laneProj, 'specs/active/ui-widget');
      writeTextFile(
        path.join(mUiDir, 'brief.md'),
        '# 界面挂件\n\n- 风险等级: M\n- 原型需求: 界面原型\n- 状态: 已确认\n'
      );
      writeTextFile(path.join(mUiDir, 'plan.md'), '# 切片\n\n- 状态: 已确认\n\n- [ ] T1：界面按钮\n');
      const mUiBlocked = parseJsonStrict(
        (await runToolAsync(laneProj, 'spec-check.mjs', ['ui-widget', '--stage', 'apply', '--require-approved', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(mUiBlocked.ok, false, 'M 级界面原型缺失 prototype.md / prototype.html 时必须阻断');

      writeTextFile(path.join(mUiDir, 'prototype.md'), '# 原型\n\n- 变更类型: 界面类\n- 状态: 已确认\n');
      writeTextFile(path.join(mUiDir, 'prototype.html'), '<!doctype html><html><body>ok</body></html>\n');
      const mUiReady = parseJsonStrict(
        (await runToolAsync(laneProj, 'spec-check.mjs', ['ui-widget', '--stage', 'apply', '--require-approved', '--json'])).stdout
      );
      assert.equal(mUiReady.ok, true);
      assert.equal(mUiReady.features[0].prototypeMode, 'ui');

      // 13f. 防代码块伪造与 --lane l 显式覆盖校验
      const fencedDir = path.join(laneProj, 'specs/active/fenced-l');
      writeTextFile(
        path.join(fencedDir, 'brief.md'),
        '# 伪造测试\n\n- 状态: 已确认\n\n```markdown\n- 风险等级: M\n```\n'
      );
      writeTextFile(path.join(fencedDir, 'plan.md'), '# 切片\n\n- [ ] T1\n');
      const fencedRes = parseJsonStrict(
        (await runToolAsync(laneProj, 'spec-check.mjs', ['fenced-l', '--stage', 'apply', '--require-approved', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(fencedRes.ok, false, '代码块内的风险等级声明不得绕过 L 级门禁');
      assert.equal(fencedRes.features[0].lane, 'l');

      const forceLRes = parseJsonStrict(
        (await runToolAsync(laneProj, 'spec-check.mjs', ['add-export', '--lane', 'l', '--stage', 'apply', '--require-approved', '--json'], { expectFailure: true })).stdout
      );
      assert.equal(forceLRes.ok, false, '--lane l 显式覆盖时必须强制要求 architecture.md 与 milestone.md');

      // 13g. Cursor 与 Codex 部署产物的 F01/F04 规范一致落盘校验
      for (const rel of [
        '.cursor/skills/03-spec-apply/SKILL.md',
        '.codex/skills/03-spec-apply/SKILL.md',
        '.cursor/agents/coach-manager.md',
        '.codex/agents/coach-manager.toml',
        '.cursor/agents/coach-worker.md',
        '.codex/agents/coach-worker.toml',
      ]) {
        const content = readTextFile(path.join(laneProj, rel));
        assert.ok(content.includes('attack-the-premise'), `${rel} 缺少 attack-the-premise 规范`);
      }
      for (const rel of ['.cursor/skills/06-bug-fix/SKILL.md', '.codex/skills/06-bug-fix/SKILL.md']) {
        const content = readTextFile(path.join(laneProj, rel));
        assert.ok(content.includes('attack-the-premise'), `${rel} 缺少 attack-the-premise`);
        assert.ok(content.includes('7 级复现反馈环'), `${rel} 缺少 7 级复现反馈环`);
        assert.ok(content.includes('<REDACTED>'), `${rel} 缺少 <REDACTED> 脱敏规范`);
      }
    });
  });

  it('T1-F2-01..05: Brief, UI/Non-UI prototype, multi-round iteration & specs templates', async () => {
    await withTempDir('dck-t1f2-1to5-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex'], { projectName: 'TemplateCheckApp' });

      // T1-F2-01
      const help = await runToolAsync(proj, 'spec-check.mjs', ['--help']);
      assert.ok(help.stdout.includes('--stage'), 'spec-check.mjs --help should document --stage');
      writeSpecStages(proj, 'brief-only', {
        briefApproved: true,
        includePrototype: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      assert.equal(
        parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['brief-only', '--stage', 'brief', '--json'])).stdout, 'spec-check --stage brief').ok,
        true
      );

      // T1-F2-02
      writeSpecStages(proj, 'ui-proto', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        createPrototypeHtml: true,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      assert.equal(
        parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['ui-proto', '--stage', 'prototype', '--json'])).stdout, 'spec-check ui prototype').ok,
        true
      );

      // T1-F2-03
      writeSpecStages(proj, 'cli-proto', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        createPrototypeHtml: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      assert.equal(fs.existsSync(path.join(proj, 'specs', 'active', 'cli-proto', 'prototype.html')), false);
      assert.equal(
        parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['cli-proto', '--stage', 'prototype', '--json'])).stdout, 'spec-check non-ui prototype').ok,
        true
      );

      // T1-F2-04
      const dir = writeSpecStages(proj, 'iter-proto', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: false,
        createPrototypeHtml: true,
        prototypeHtmlContent: '<html><body><p>Round 1 draft</p></body></html>',
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      const blocked = await runToolAsync(proj, 'spec-check.mjs', ['iter-proto', '--stage', 'prototype', '--json'], { expectFailure: true });
      assert.equal(parseJsonStrict(blocked.stdout, 'blocked prototype').ok, false);
      writeTextFile(
        path.join(dir, 'prototype.md'),
        '# 原型方案: iter-proto\n\n项目类型: 界面类\n状态: 已确认\n\n## 第2轮修改\n- 已按用户意见调整布局\n'
      );
      writeTextFile(path.join(dir, 'prototype.html'), '<html><body><p>Round 2 confirmed</p></body></html>');
      const passed = await runToolAsync(proj, 'spec-check.mjs', ['iter-proto', '--stage', 'prototype', '--json']);
      assert.equal(parseJsonStrict(passed.stdout, 'confirmed prototype').ok, true);

      // T1-F2-05
      const projectMd = readTextFile(path.join(proj, 'specs', 'project.md'));
      assert.ok(projectMd.includes('TemplateCheckApp'), 'specs/project.md missing substituted project name');
      const activeReadme = readTextFile(path.join(proj, 'specs', 'active', 'README.md'));
      const combinedSpecs = `${projectMd}\n${activeReadme}`;
      for (const tok of ['prototype.md', 'architecture.md', 'milestone.md']) {
        assert.ok(combinedSpecs.includes(tok), `specs templates missing workflow artifact reference: ${tok}`);
      }
    });
  });

  it('T1-F2-06: brief.md 原型需求: 免原型 skips prototype gate in UI project, syncs board.mjs stage=3, and rejects spoof/conflict', async () => {
    await withTempDir('dck-t1f206-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);
      await runToolAsync(proj, 'progress.mjs', ['init-config', '--category', 'ui', '--json']);

      const skipDir = path.join(proj, 'specs', 'active', 'db-schema-upgrade');
      fs.mkdirSync(skipDir, { recursive: true });

      // Fenced 免原型 must NOT skip Gate 2
      writeTextFile(
        path.join(skipDir, 'brief.md'),
        [
          '# 数据库结构升级',
          '',
          '- 状态: 已确认',
          '',
          '```markdown',
          '- 原型需求: 免原型',
          '```',
          '',
        ].join('\n')
      );
      const fencedSkipBlocked = await runToolAsync(proj, 'spec-check.mjs', ['db-schema-upgrade', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(fencedSkipBlocked.stdout, 'fenced skip must fail').ok, false);

      // Real 免原型 declaration skips prototype.md & prototype.html and advances board.mjs straight to stage 3
      writeTextFile(
        path.join(skipDir, 'brief.md'),
        '# 数据库结构升级\n\n- 状态: 已确认\n- 原型需求: 免原型\n- 免原型原因: 纯数据库结构升级与导入数据\n'
      );
      writeTextFile(
        path.join(skipDir, 'architecture.md'),
        '# 架构方案\n\n- 状态: 待确认\n\n## 数据库改造说明\n- 仅更新数据表与导入脚本\n'
      );

      await withBoardServer(proj, async ({ port }) => {
        const snap = parseJsonStrict((await httpRequest(port, 'GET', '/api/status')).body, 'board skip prototype check');
        assert.equal(snap.gates.brief, true);
        assert.equal(snap.gates.prototype, true);
        assert.equal(snap.stage, 3, 'board.mjs must jump from stage 1 directly to stage 3 when prototype is skipped');
        assert.equal(snap.active[0].prototypeSkipped, true);
        assert.equal(snap.active[0].prototypeMode, 'none');
      });

      // Conflict between brief.md (免原型) and prototype.md (界面类) must fail
      writeTextFile(path.join(skipDir, 'prototype.md'), '# 原型\n\n- 项目类型: 界面类\n- 状态: 已确认\n');
      const conflictProto = await runToolAsync(proj, 'spec-check.mjs', ['db-schema-upgrade', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(conflictProto.stdout, 'brief skip vs prototype ui conflict').ok, false);
      fs.rmSync(path.join(skipDir, 'prototype.md'));

      // Complete remaining approvals -> apply passes
      writeTextFile(
        path.join(skipDir, 'architecture.md'),
        '# 架构方案\n\n- 状态: 已确认\n\n## 数据库改造说明\n- 仅更新数据表与导入脚本\n'
      );
      writeTextFile(
        path.join(skipDir, 'milestone.md'),
        '# 里程碑方案 M1: 数据库改造\n\n- 状态: 已确认\n\n## 本里程碑解决的需求\n- R1: 数据导入与表改造\n\n## 本里程碑开启的开发任务\n- T1 (Wave 1): 执行迁移与入库\n'
      );
      writeTextFile(path.join(skipDir, 'plan.md'), '# 计划\n\n- [ ] T1 数据库改造与入库\n');
      writeTextFile(path.join(skipDir, 'changes.md'), '# 变更\n\n## 新增\n- 数据入库迁移\n');

      const applyRes = await runToolAsync(proj, 'spec-check.mjs', ['db-schema-upgrade', '--stage', 'apply', '--require-approved', '--json']);
      const applyJson = parseJsonStrict(applyRes.stdout, 'skip prototype apply pass');
      assert.equal(applyJson.ok, true);
      assert.equal(applyJson.features[0].prototypeSkipped, true);
      assert.equal(applyJson.features[0].prototypeMode, 'none');
      assert.equal(applyJson.features[0].gates.prototype, true);
      assert.equal(applyJson.features[0].gates.apply, true);
    });
  });

  it('T1-F3-01..05: Architecture, milestone, full apply, multi-wave dependencies & 04-spec-archive parity', async () => {
    await withTempDir('dck-t1f3-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      // T1-F3-01
      writeSpecStages(proj, 'arch-ok', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      assert.equal(
        parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['arch-ok', '--stage', 'architecture', '--json'])).stdout, 'spec-check architecture').ok,
        true
      );

      // T1-F3-02
      writeSpecStages(proj, 'ms-ok', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        milestoneIncludeReqs: true,
        milestoneIncludeTasks: true,
        includePlan: false,
        createChanges: false,
      });
      assert.equal(
        parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['ms-ok', '--stage', 'milestone', '--json'])).stdout, 'spec-check milestone').ok,
        true
      );

      // T1-F3-03
      writeSpecStages(proj, 'apply-ok', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });
      assert.equal(parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['apply-ok', '--stage', 'apply', '--json'])).stdout, 'apply').ok, true);
      assert.equal(parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['apply-ok', '--require-approved', '--json'])).stdout, 'require-approved').ok, true);

      // T1-F3-04
      const dir = writeSpecStages(proj, 'ms-waves', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        includePlan: false,
        createChanges: false,
      });
      writeTextFile(
        path.join(dir, 'milestone.md'),
        [
          '# 里程碑方案 M1: 多波次调度',
          '',
          '状态: 已确认',
          '',
          '## 需求范围',
          '- 需求 R1: 基础存储模块',
          '- 需求 R2: HTTP API 暴露',
          '- 验收标准: 单元测试与集成测试全绿',
          '',
          '## 开发任务',
          '### Wave 1 (可并行)',
          '- T1: 数据模型 (`src/model.js`, `tests/model.test.js`)',
          '- T2: 参数校验 (`src/validate.js`, `tests/validate.test.js`)',
          '### Wave 2 (依赖 Wave 1: T1, T2)',
          '- T3: 路由集成 (`src/routes.js`, `tests/routes.test.js`)',
          '',
        ].join('\n')
      );
      assert.equal(
        parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['ms-waves', '--stage', 'milestone', '--json'])).stdout, 'multi-wave milestone').ok,
        true
      );

      // T1-F3-05
      const cursorArchive = normLf(readTextFile(path.join(proj, '.cursor', 'skills', '04-spec-archive', 'SKILL.md')));
      const codexArchive = normLf(readTextFile(path.join(proj, '.codex', 'skills', '04-spec-archive', 'SKILL.md')));
      assert.equal(
        normLf(stripAdapterCheatSheet(cursorArchive)),
        normLf(stripAdapterCheatSheet(codexArchive)),
        '04-spec-archive Cursor/Codex core parity'
      );
      assert.ok(cursorArchive.includes('里程碑'), '04-spec-archive must cover milestone acceptance');
      assert.ok(
        cursorArchive.includes('dc-ceshijiaofu') && cursorArchive.includes('dc-qa'),
        '04-spec-archive must mention dc-ceshijiaofu and dc-qa transition'
      );
    });
  });

  it('T2-F2-01..05: F2 boundary & out-of-order rejection cases', async () => {
    await withTempDir('dck-t2f2-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      // T2-F2-01
      writeSpecStages(proj, 'unconf-brief', {
        briefApproved: false,
        category: 'non-ui',
        prototypeApproved: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      const briefBlockRes = await runToolAsync(proj, 'spec-check.mjs', ['unconf-brief', '--stage', 'prototype', '--json'], { expectFailure: true });
      assert.equal(parseJsonStrict(briefBlockRes.stdout, 'unconfirmed brief blocks prototype').ok, false);

      writeSpecStages(proj, 'unconf-proto', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      for (const stage of ['prototype', 'architecture', 'milestone', 'apply']) {
        const res = await runToolAsync(proj, 'spec-check.mjs', ['unconf-proto', '--stage', stage, '--json'], { expectFailure: true });
        assert.equal(parseJsonStrict(res.stdout, `stage ${stage}`).ok, false);
      }

      const invalidCatDir = writeSpecStages(proj, 'bad-category', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      writeTextFile(path.join(invalidCatDir, 'prototype.md'), '# 原型方案: bad-category\n\n项目类型: desktop\n状态: 已确认\n');
      const badCatRes = await runToolAsync(proj, 'spec-check.mjs', ['bad-category', '--stage', 'prototype', '--json'], { expectFailure: true });
      assert.equal(parseJsonStrict(badCatRes.stdout, 'invalid prototype category').ok, false);

      // T2-F2-02
      writeSpecStages(proj, 'ui-no-html', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        createPrototypeHtml: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      const noHtmlRes = await runToolAsync(proj, 'spec-check.mjs', ['ui-no-html', '--stage', 'prototype', '--json'], { expectFailure: true });
      assert.equal(parseJsonStrict(noHtmlRes.stdout, 'ui missing prototype.html').ok, false);

      // T2-F2-03
      writeSpecStages(proj, 'ui-empty-html', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        createPrototypeHtml: true,
        prototypeHtmlContent: '   \n\t  \n',
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      const emptyHtmlRes = await runToolAsync(proj, 'spec-check.mjs', ['ui-empty-html', '--stage', 'prototype', '--json'], { expectFailure: true });
      assert.equal(parseJsonStrict(emptyHtmlRes.stdout, 'ui empty prototype.html').ok, false);

      // T2-F2-04
      writeSpecStages(proj, 'ooo-proto', {
        briefApproved: false,
        category: 'non-ui',
        prototypeApproved: true,
        includeArchitecture: false,
        includeMilestone: false,
        planWithSlices: true,
        createChanges: true,
      });
      assert.equal(parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['ooo-proto', '--json'], { expectFailure: true })).stdout).ok, false);
      assert.equal(parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['ooo-proto', '--stage', 'prototype', '--json'], { expectFailure: true })).stdout).ok, false);

      writeSpecStages(proj, 'ooo-arch', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: false,
        architectureApproved: true,
        includeMilestone: false,
        planWithSlices: true,
        createChanges: true,
      });
      assert.equal(parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['ooo-arch', '--json'], { expectFailure: true })).stdout).ok, false);
      assert.equal(parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['ooo-arch', '--stage', 'architecture', '--json'], { expectFailure: true })).stdout).ok, false);

      // T2-F2-05
      writeSpecStages(proj, 'ooo-ms', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: false,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: true,
      });
      assert.equal(parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['ooo-ms', '--json'], { expectFailure: true })).stdout).ok, false);
      assert.equal(parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['ooo-ms', '--stage', 'milestone', '--json'], { expectFailure: true })).stdout).ok, false);
    });
  });

  it('T2-F3-01..05: F3 architecture, milestone & apply negative boundaries', async () => {
    await withTempDir('dck-t2f3-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# app\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      // T2-F3-01
      writeSpecStages(proj, 'unconf-arch', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: false,
        milestoneApproved: false,
      });
      for (const stage of ['architecture', 'milestone', 'apply']) {
        const res = await runToolAsync(proj, 'spec-check.mjs', ['unconf-arch', '--stage', stage, '--json'], { expectFailure: true });
        assert.equal(parseJsonStrict(res.stdout, `unconfirmed arch ${stage}`).ok, false);
      }

      // T2-F3-02
      writeSpecStages(proj, 'unconf-ms', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: false,
      });
      for (const args of [
        ['unconf-ms', '--stage', 'milestone', '--json'],
        ['unconf-ms', '--stage', 'apply', '--json'],
        ['unconf-ms', '--require-approved', '--json'],
      ]) {
        const res = await runToolAsync(proj, 'spec-check.mjs', args, { expectFailure: true });
        assert.equal(parseJsonStrict(res.stdout, args.join(' ')).ok, false);
      }

      // T2-F3-03
      writeSpecStages(proj, 'ms-no-req', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        milestoneIncludeReqs: false,
        milestoneIncludeTasks: true,
      });
      assert.equal(
        parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['ms-no-req', '--stage', 'milestone', '--json'], { expectFailure: true })).stdout).ok,
        false
      );

      // T2-F3-04
      writeSpecStages(proj, 'ms-no-tasks', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        milestoneIncludeReqs: true,
        milestoneIncludeTasks: false,
      });
      assert.equal(
        parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['ms-no-tasks', '--stage', 'milestone', '--json'], { expectFailure: true })).stdout).ok,
        false
      );

      // T2-F3-05
      writeSpecStages(proj, 'no-slices', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: false,
        createChanges: true,
      });
      assert.equal(
        parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['no-slices', '--stage', 'apply', '--json'], { expectFailure: true })).stdout).ok,
        false
      );
      writeSpecStages(proj, 'no-changes', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        planWithSlices: true,
        createChanges: false,
      });
      assert.equal(
        parseJsonStrict((await runToolAsync(proj, 'spec-check.mjs', ['no-changes', '--stage', 'apply', '--json'], { expectFailure: true })).stdout).ok,
        false
      );
    });
  });

  it('T5-02 (spec-check parts 1 & 3): Conflicting/fenced status, EISDIR prototype.html/, UI order violation & empty milestone sections', async () => {
    await withTempDir('dck-t502-spec-', async (tmp) => {
      const proj = await createGitRepoAsync(path.join(tmp, 'proj'), { 'README.md': '# gates-adv\n' });
      await bootstrapRepoAsync(proj, ['cursor', 'codex']);

      // 1. Conflicting status lines & fenced markdown code block bypass (``` and ~~~)
      const featConflict = writeSpecStages(proj, 'adv-conflict', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: false,
        includeArchitecture: false,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      writeTextFile(
        path.join(featConflict, 'prototype.md'),
        '# 原型\n\n- 项目类型: 非界面类\n- 状态: 待确认\n\n## 补充\n- 状态: 已确认\n'
      );
      const conflictRes = await runToolAsync(proj, 'spec-check.mjs', ['adv-conflict', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      const conflictJson = parseJsonStrict(conflictRes.stdout, 'conflicting status');
      assert.equal(conflictJson.ok, false);
      assert.equal(conflictJson.features[0].gates.prototype, false);

      writeTextFile(
        path.join(featConflict, 'prototype.md'),
        [
          '# 原型',
          '',
          '- 项目类型: 非界面类',
          '- 状态: 待确认',
          '',
          '```markdown',
          '- 状态: 已确认',
          '```',
          '',
          '~~~markdown',
          '- 状态: 已确认',
          '~~~',
          '',
        ].join('\n')
      );
      const fencedRes = await runToolAsync(proj, 'spec-check.mjs', ['adv-conflict', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(fencedRes.stdout, 'fenced bypass').ok, false);

      // 3. UI prototype.html directory (EISDIR protection) & missing prototype.html + approved architecture order violation
      const uiDir = writeSpecStages(proj, 'adv-ui-dir', {
        briefApproved: true,
        category: 'ui',
        prototypeApproved: true,
        createPrototypeHtml: false,
        architectureApproved: true,
        includeMilestone: false,
        includePlan: false,
        createChanges: false,
      });
      const missingHtmlOrder = await runToolAsync(proj, 'spec-check.mjs', ['adv-ui-dir', '--json'], { expectFailure: true });
      const missingHtmlJson = parseJsonStrict(missingHtmlOrder.stdout, 'ui missing html order violation');
      assert.equal(missingHtmlJson.ok, false);
      assert.ok(
        missingHtmlJson.features[0].orderViolations.length > 0,
        'Expected orderViolations when architecture is approved without UI prototype.html'
      );

      fs.mkdirSync(path.join(uiDir, 'prototype.html'), { recursive: true });
      const eisdirRes = await runToolAsync(proj, 'spec-check.mjs', ['adv-ui-dir', '--stage', 'prototype', '--json'], {
        expectFailure: true,
      });
      const eisdirJson = parseJsonStrict(eisdirRes.stdout, 'prototype.html directory structured error');
      assert.equal(eisdirJson.ok, false);
      assert.ok(
        eisdirJson.features[0].errors.some((e) => e.includes('prototype.html') && e.includes('目录')),
        `Expected structured directory error for prototype.html/, got: ${JSON.stringify(eisdirJson.features[0].errors)}`
      );

      fs.rmSync(uiDir, { recursive: true, force: true });
      const emptyMsDir = writeSpecStages(proj, 'adv-empty-ms', {
        briefApproved: true,
        category: 'non-ui',
        prototypeApproved: true,
        architectureApproved: true,
        milestoneApproved: true,
        includePlan: false,
        createChanges: false,
      });
      writeTextFile(
        path.join(emptyMsDir, 'milestone.md'),
        '# 里程碑 M1\n\n- 状态: 已确认\n\n## 本里程碑解决的需求\n\n## 本里程碑开启的开发任务\n'
      );
      const emptyMsRes = await runToolAsync(proj, 'spec-check.mjs', ['adv-empty-ms', '--stage', 'milestone', '--json'], {
        expectFailure: true,
      });
      assert.equal(parseJsonStrict(emptyMsRes.stdout, 'empty milestone sections').ok, false);
    });
  });
});
