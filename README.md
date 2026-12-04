# 小账 · Ledger

个人单件货品进销账本：经营总览、进销记账、价格参考。React 19 + TypeScript + Vite 前端，正式部署使用 Vercel API + Supabase Auth/PostgreSQL。提供登录、按用户隔离的账本、备份迁移、回收站和并发冲突保护。旧 Worker/D1 保留用于本机开发与回归测试。

## 正式上线

按 `DEPLOY_VERCEL.md` 操作：在 Supabase SQL Editor 执行 `supabase/setup.sql`，创建并确认自己的邮箱密码账号，在 Vercel 导入 GitHub 仓库，只需填写 `SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEY`、`ALLOWED_EMAILS`。生产域名读取 Vercel 自动系统变量，不需手工配置。不需要数据库密码或 `service_role`，数据库初始为空。

构建命令 `npm run build:standalone`，输出 `dist/standalone`，Node.js 22；`vercel.json` 提供 API 与 SPA 路由。网页静态资源公开，但账本 API 必须登录；不会在服务异常时展示假数据。没有公开注册入口，Supabase 侧应关闭公开注册。多个允许邮箱各自拥有独立账本，电脑与手机使用同一个账号才共享数据。

本地联调 Supabase：复制 `.env.example` 为 `.env.local` 填好配置后执行 `npm run dev:supabase`，仍需登录，不自动建库或插入测试数据。以下 `npm run dev` 是旧本机 D1 开发流程，不是 Vercel 上线流程。

## 本地启动

需要 Node.js 22.12 或更高的22.x版本；仓库包含 `.nvmrc`。

```sh
nvm install
nvm use
npm ci
npm run dev
```

前端：`http://127.0.0.1:28647`；后端及独立构建预览：`http://127.0.0.1:8787`。启动命令先构建独立静态资源，再应用本地迁移，同时启动两个服务。停止时按 Ctrl+C。

首次启动数据库为空；点击“载入示例账本”可查看带示例备注的记录，也可直接新增真实记录。正式云端不提供载入示例接口。

数据保存在 `.wrangler/state` 下，不依赖 localStorage。更换浏览器可读取同一本地数据库；清理浏览器数据不删除服务端账本，但删除 `.wrangler` 目录会删除本地数据库。请定期通过“备份与恢复”导出 JSON，不能只依赖开发目录。

旧本地开发模式仅对 loopback URL 免登录，两个服务都绑定127.0.0.1；这不是可供手机网络或公网访问的已部署系统。新生产版本由 Supabase 验证身份、Vercel 校验邮箱白名单，数据库按用户 UUID 隔离；缺少配置默认拒绝服务。

## 功能与口径

- 金额输入元，内部使用整数分，最多两位小数和七位整数。
- 每件货品独立 ID，一次进货、最多一次出货；未售利润为空。
- 利润 = 售价 − 收货价 − 进货邮费 − 出货邮费；利润率 = 利润 / 售价，零售价显示“—”。
- 进货投入按进货日统计；销售和利润按出货日统计，跨期出售仍扣完整采购成本。
- 默认最近14个上海自然日，包含起止日；日期查询最多十年。
- 名称、品类、备注搜索；进货/出货日期和库存状态筛选；列表每页50条。
- 写入后刷新同源数据库，页面切回及每10秒同步；旧版本编辑返回409，不静默覆盖。
- 新增使用稳定 ID 幂等；服务端和数据库独立校验输入，云端利润通过 SQL 聚合计算。
- 删除进入回收站，可恢复；完整 JSON 备份包含回收站。
- 导入先预检；重复内容跳过，同 ID 不同内容整批拒绝；以事务与账本修订号保护合并，不覆盖现有记录。
- 可迁移旧版 `personal-ledger:v1` 浏览器账本，原 localStorage 不会被清理。

当前每类记录最多10000条，Vercel 版本导入请求最多4 MB，同用户账本含回收站的容量预算为3.5 MiB，含删除时间和版本号预留；旧本地 D1 接口最多16 MB。备份包含个人账务信息，请保存在自己的安全目录，不要提交到版本库。批量采购、部分出售、退款、佣金、税费不属于当前“一件一进一售”模型。

## 验证

```sh
npm run lint
npm test
npx playwright install chromium
npm run test:e2e
npm run test:e2e:supabase
npm run build
npm run build:standalone
```

单元测试覆盖账务、日期、旧版迁移和格式约束；旧 API 集成测试运行真实 workerd / 本地 D1。新增 PGlite 内存 PostgreSQL 测试执行完整 Supabase SQL，覆盖 RLS、数据库白名单、事务、CRUD、汇总、备份和容量；新 API 测试覆盖 Supabase 身份验证、Cookie 刷新、注销和 Origin 保护。

`npm run test:e2e:supabase` 在28648端口使用内存 PostgreSQL、真实 Node API 和构建后的页面，模拟外部 Supabase Auth/REST 边界，验证登录、CRUD、同账号手机同步、用户隔离、冲突与退出。它不会写入远端 Supabase 或本地日常账本，但不等于真实云端登录验收。

Playwright 启动独立测试服务，数据库位于 `.wrangler/e2e`，不接触默认本地账本。测试覆盖三个页面、刷新、表单校验、独立手机浏览器上下文、冲突提示、回收站、导入导出、375px布局和网络失败。运行端到端测试前，停止占用28647/8787端口的开发服务。真实手机与电脑网络、Access 登录及云端 D1 仍需部署后实测。

## 构建与预览

- `npm run build` 保留妙搭模板分层产物：`dist/output` + `dist/output_resource`，需匹配其托管链路。
- `npm run build:standalone` 生成完整 `dist/standalone`，HTML、JS/CSS 同目录部署，适合 Worker 静态资源。
- 独立构建并完成本地迁移后，`npm run preview` 在8787端口预览相同 Worker + 静态资源；直接刷新 `/trades`、`/prices` 使用 SPA 回退。

## 历史 Cloudflare / CloudBase 方案

当前已选择 Vercel + Supabase，以下为历史方案，不再是推荐上线流程。`cloudbase-smoke/` 仅为无敏感数据连通性试验，不是正式账本。旧 Cloudflare 后端保留用于本机回归，新身份页面不用于旧 Cloudflare 公网发布。

代码已提供可部署服务，但不会自动创建收费资源、替用户登录或直接发布公网。先在自己的 Cloudflare 账户核对 Free 计划、额度和常用网络访问体验。下面的远端操作由账户所有者确认后执行：

1. 创建独立测试 D1：`npx wrangler d1 create personal-ledger`。将返回的数据库 ID 填入 `wrangler.jsonc` 顶层 `d1_databases`；不要修改本地环境的占位 ID。
2. 应用测试库迁移：`npx wrangler d1 migrations apply personal-ledger --remote`。
3. 创建 Zero Trust Access 应用，保护完整 Worker 域名及所有路径，添加个人邮箱白名单；关闭其他公开入口。版本预览 URL 已在配置中关闭。
4. 将以下值作为 Worker 配置/secret 设置：`APP_ORIGIN`（完整 HTTPS 站点 Origin，无尾部斜杠）、`ACCESS_TEAM_DOMAIN`（例如 `your-team.cloudflareaccess.com`，不带协议）、`ACCESS_AUD`、`ALLOWED_EMAILS`（逗号分隔）。可使用 `npx wrangler secret put KEY`，不要放进 `VITE_*` 或提交到仓库。
5. `npm run build:standalone` 后执行 `npx wrangler deploy`，生产 `APP_ENV` 保持 `production`。未配置访问控制时返回403，不会开放空保护账本。
6. 验证匿名 API、错误身份、过期凭据被拒；确认手机/电脑能登录、写入同一本账本，重复请求只有一条，旧版本返回409，备份在独立测试库恢复成功。

首次发布可能需要先获得 Worker URL 才能完成 Access 应用配置。此时只部署缺少鉴权配置、默认403的版本；完成 Access 保护和白名单前，不启用任何绕过开关。不自动购买域名或升级套餐。

## 代码结构

```text
shared/ledger.ts          金额、日期、类型、Zod校验、示例及共享统计
worker/auth.ts            Access身份验证、来源校验、开发模式边界
worker/index.ts           D1 CRUD、分页、统计、事务导入和安全响应
migrations/               可重复执行的数据库迁移
src/components/Layout.tsx 异步账本状态、重试、同步和操作锁
src/components/DataTools.tsx 备份、旧数据迁移和回收站
src/components/TradeForm.tsx 单件进销表单
src/pages/                总览、进销和价格参考页面
tests/                    业务、身份、数据库集成及端到端测试
scripts/dev.mjs           本地构建、迁移和服务生命周期
```

保留模板 Provider 入口 `src/index.tsx` 与内置 `src/components/ui/*`，不要为业务需求直接改动它们。新增业务逻辑优先进入共享领域模块或对应页面；不要在 UI 中重复维护金额公式。`TECHNICAL_PLAN.md` 保存选型依据；Word 文档是原设计稿，运行状态以本 README 和自动化测试为准。
