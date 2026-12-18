# {{PROJECT_NAME}}

> **项目定位**：（一句话说明本项目解决什么问题，待 `/dc-init` 或第 1 轮需求讨论后补充）

## 功能模块与目录说明

- **运行中核心模块**：（待 `/dc-init` 扫描或首轮架构确认后按大白话列出，如核心业务源码与入口）
- **原位保护边界（禁止随意移动/删除）**：正在运行的业务源码、运行配置、准文档真相源（如数据库 Schema、依赖清单、环境变量示例）、被代码硬编码引用的文件，以及运行产物目录（如 `outputs/`、`.runtime/`、`dist/`、`.venv/`、`node_modules/`）。
- **已退役 / 历史旧资料**：已停用且零代码引用的旧文档、冲突旧规则与确认退役目录已统一收起至 `.dev-coach/legacy-archive/`（含 `manifest.json` 校验清单，支持运行 `node .dev-coach/scripts/legacy-archive.mjs restore` 一键原路径无损还原）。

## 常用启动与测试命令

- **启动 / 运行**：（待项目初始化或第 1 轮确认后填写唯一真实启动命令）
- **构建 / 测试**：（待项目初始化或第 1 轮确认后填写唯一真实测试命令）

## 项目规范与报告导航

| 路径 | 用途说明 |
| :--- | :--- |
| `AGENTS.md` | 两层精简守则（顶部项目自身规则最高优先 + 底部 Dev/QA 通用红线与路由） |
| `specs/project.md` | 项目总览（形态、技术栈、运行与验证基准命令） |
| `specs/glossary.md` / `adr.md` | 轻量项目术语表（防命名漂移）与简明架构决策记录（ADR） |
| `specs/current/` | 权威模块规格（3~8 份核心模块白话说明 + `legacy-docs-index.md` 旧资料溯源表） |
| `specs/active/` & `archive/` | 进行中的提案方案与已验收归档提案 |
| `specs/backlog.md` | 待展开需求池（含周期性热点重构建议） |
| `qa/verify-<app>.md` & `qa/reports/` | 本地实操自测剧本（启动/点测/留证）与交付测试报告、缺陷单 |
| `.dev-coach/legacy-archive/` | 历史旧文档/旧规则/退役目录本机归档（已自动排除出 Git，支持一键 `restore`） |
