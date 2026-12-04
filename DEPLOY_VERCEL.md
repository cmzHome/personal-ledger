# Vercel + Supabase 上线流程

本版保留 React/Vite 页面，Vercel 同时承载静态页面与 `api/index.ts`，通过 Supabase 用户 JWT 调用 PostgreSQL RPC。Supabase 提供邮箱密码登录和持久数据库。工程、SQL 与部署配置已提供，但账户侧操作、真实登录与网络验收仍由用户执行。

## 1. 初始化 Supabase 数据库

使用自己的项目 `https://dnwynakdwnxdfixvagpz.supabase.co`。

进入 Supabase 项目的 **SQL Editor → New query**，复制 `supabase/setup.sql` 的全部内容并运行。不要运行旧的 `schema.sql` 或 `migrations/0001_initial.sql`，它们是 Cloudflare D1/SQLite 格式。

本次 SQL 创建空的 `ledger_meta`、`ledger_records`、`ledger_allowed_emails` 和 `ledger_request` RPC，没有示例记录，也不会修改 GBuddy 项目。SQL 可重新执行更新函数和策略，不会清空已存记录。记录按登录用户 UUID 隔离；RLS 限制表读取；表写权限不开放给匿名或普通登录角色，写入必须经受控 RPC。数据库层也核对已确认邮箱和白名单，不能通过直接调用 Supabase 绕过。

## 2. 创建自己的登录账号

在 **Authentication → Users** 中，使用 **Add user → Create new user** 创建自己的邮箱密码账号。选中自动确认邮箱（若界面提供），或先完成邮箱确认。本应用拒绝未经确认的邮箱。数据库密码和这个登录密码是不同的密码，都不要发送到聊天。

确认 Email/password 登录可用，并关闭公开注册。不要复制 GBuddy 的匿名公开资料策略，不要为了修复错误而关闭 RLS。多个允许邮箱可以配置，但每个用户拥有独立账本；只有同一个账号的电脑和手机共享同一账本。

然后在 SQL Editor 执行下面这条配置 SQL，把占位邮箱替换为你实际创建的登录邮箱：

```sql
INSERT INTO public.ledger_allowed_emails(email)
VALUES (lower('你的登录邮箱'))
ON CONFLICT (email) DO NOTHING;
```

这不是测试账务数据，而是数据库访问白名单。多个邮箱逐项添加，并与 Vercel 的 `ALLOWED_EMAILS` 保持一致。新邮箱没有加入数据库白名单时，登录后的账本请求会被拒绝。

本版不提供公开注册、OAuth 或邮件链接登录，没有需要手工配置的 OAuth 回调。可将 Supabase Auth 的 Site URL 设置为最终生产地址，以便未来的管理邮件链接使用正确站点；当前密码登录不依赖该回调。

## 3. 获取公开项目 API key

在项目设置的 API Keys 页面复制 **Publishable key**（通常以 `sb_publishable_` 开头）。如果项目仍提供旧式密钥，可以使用 **anon public key**。

本版不需要数据库连接串、数据库密码、`service_role`、Secret key。不得把服务端密钥写进 GitHub、`VITE_*` 或浏览器。即使使用的是公开项目 key，本版也只在 Vercel 服务端读取，浏览器不会直接连接 Supabase。

## 4. 在 Vercel 导入 GitHub 仓库

仓库：`cmzHome/personal-ledger`，分支 `main`。

| 项目设置 | 值 |
| --- | --- |
| Project Name | `personal-ledger` |
| Application / Framework Preset | Vite |
| Root Directory | `./` |
| Build Command | `npm run build:standalone` |
| Output Directory | `dist/standalone` |
| Install Command | `npm ci` |
| Node.js Version | 22.x |

仓库中的 `vercel.json` 也提供同样的构建配置、单个 Node API 函数、API 路由和 SPA 刷新回退。不要再发布 Cloudflare Worker，也不要上传 CloudBase 测试 ZIP。

## 5. 填写 Vercel 环境变量

展开 **Environment Variables**，至少为 Production 填写前三项，然后部署：

| 名称 | 内容 | 是否必填 |
| --- | --- | --- |
| `SUPABASE_URL` | `https://dnwynakdwnxdfixvagpz.supabase.co` | 是 |
| `SUPABASE_PUBLISHABLE_KEY` | 自己项目的 Publishable key 或 anon public key | 是 |
| `ALLOWED_EMAILS` | 上一步创建的登录邮箱；多个用英文逗号分隔 | 是 |
| `APP_ORIGIN` | 最终生产 HTTPS Origin，不带路径、末尾 `/` | 正式使用前设置 |

代码不使用 `VITE_SUPABASE_*` 或 `NEXT_PUBLIC_SUPABASE_*`。白名单和 Supabase 实际登录邮箱必须一致。

首次部署尚不知道域名时，可以暂时不填 `APP_ORIGIN`。后端可以使用 Vercel 自动提供的 `VERCEL_PROJECT_PRODUCTION_URL`；如果系统变量不可用，写入和登录会拒绝请求，不会开放保护。

部署完成后，打开 Vercel 显示的稳定 Production Domain（不是单次预览域名），将实际 Origin 填入 `APP_ORIGIN`，保存后 **Redeploy** 使环境变量生效。不要猜测域名一定是 `personal-ledger.vercel.app`。若以后更换域名，需要同步修改该变量。

预览域名和生产 Origin 不同，因此默认不能在预览地址登录或写入生产账本。不要把预览地址加入生产白名单；如需测试预览，使用独立项目、数据库和明确的测试 Origin。

## 6. 登录与上线验收

1. 打开生产地址，应看到邮箱密码登录页，而不是示例账本。
2. 使用自己创建且已确认的邮箱登录，应看到真实的空账本。
3. 无痕窗口、不登录时访问 `/api/ledger`，应返回401，不能返回账本记录。
4. 非白名单邮箱不能通过本应用登录；数据库记录按 UUID 隔离，不能读到别人的记录。
5. 建立一条明确标注验收用途的记录，电脑保存后，用手机登录 **同一账号** 检查。
6. 手机修改，电脑刷新或自动同步后看到变化；旧版本编辑应冲突，不覆盖新记录。
7. 检查进销日期、利润、刷新持久化、价格参考、删除和恢复、备份导出。
8. 备份恢复在独立测试用户或测试项目完成，不能为了验收覆盖真实账本。
9. 验收结束后清理验收记录，再录入真实数据。

看见静态页面不代表数据库可用。未执行 SQL、错误密钥、身份错误或数据库网络错误会明确报错，不会用默认数据伪装成功。

## 7. 故障排查

| 现象 | 检查 |
| --- | --- |
| 登录服务尚未配置 / 503 | 三个必填环境变量、修改后是否 Redeploy |
| 邮箱不在白名单 / 403 | 登录邮箱与 `ALLOWED_EMAILS`，邮箱是否已确认 |
| 邮箱或密码错误 / 401 | Supabase Auth Users 账号；不是数据库密码 |
| 请求来源不允许 / 403 | 是否使用稳定生产地址；`APP_ORIGIN` 有无尾部 `/`，是否已重新部署 |
| 数据库尚未初始化 / 503 | 是否在正确项目完整执行 `supabase/setup.sql` |
| API 返回 HTML / 404 | 仓库是否含 `api/index.ts` 与 `vercel.json`，函数是否成功构建 |
| 登录后账本不同 | 电脑与手机是否使用同一个账号；不同用户拥有独立账本 |
| 导入超过限制 / 413 | 单次 JSON 最多4 MB，每类记录最多10000条；同用户账本含回收站的容量预算为3.5 MiB，并为删除时间和版本号预留空间，以保护平台响应大小。拆分只能解决单次请求大小，达到总容量后需先离线备份并整理记录 |

不要发送密码、Cookie、登录 Token 或任何 Secret key 来排查问题；提供错误文字和脱敏截图即可。

## 8. 本地开发与后续更新

Supabase 版本：复制 `.env.example` 为 `.env.local` 并填公开 key 和允许邮箱，执行 `npm ci`、`npm run dev:supabase`。开发服务器仅监听127.0.0.1，开发 Origin 自动固定为 `http://127.0.0.1:28647`，仍然要求 Supabase 登录，不能绕过认证。不会自动运行远端 SQL或载入示例。

`npm run dev` 保留旧的本机 Worker/D1 开发与自动化回归环境，只允许确切 loopback 地址在缺少身份接口时使用旧开发模式。不要将旧开发模式当成新的生产部署。

代码更新并提交后执行 `git push`，关联的 Vercel 项目会按 Git 集成触发构建；数据库 SQL 更新需要另行审查和执行。保留独立 JSON 备份，核对账号实际免费额度、使用条款、到期和访问体验，不承诺无限免费或长期网络稳定。
