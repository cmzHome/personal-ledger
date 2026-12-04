# CloudBase 连通性试部署

当前阶段只验证公开 HTML、静态 JSON 和只读 HTTP 云函数。不迁移真实账本，不读写数据库，不配置个人账务访问权限。Cloudflare 配置和数据保持原样。页面测试通过后，必须另外完成身份认证、后端及数据库迁移、跨设备同步和备份恢复验收，才能正式使用。

## 1. 用户准备环境

登录腾讯云并按平台要求完成账号验证，进入 CloudBase 云开发控制台，创建用于试部署的环境，例如 `ledger-trial`。只选择账号实际可用的免费体验套餐；记录环境 ID 和地域。

核对控制台显示的套餐、到期时间、免费资源与续期规则。不要选择付费升级、充值、预置并发或自动购买。若账号没有免费选项，或静态网站/HTTP 云函数要求付费、绑定域名、备案，先暂停并记录页面提示，不为了继续测试而开通收费功能。

## 2. 上传静态页面

打开该环境的静态网站托管。如果免费环境允许启用，上传 `cloudbase-smoke/frontend/` 里的 `index.html` 和 `probe.json` 到网站根目录。也可使用准备好的 `dist/cloudbase-smoke-frontend.zip`，但只有控制台支持 ZIP 解压部署时才能直接上传 ZIP。

最终文件布局应为 `/index.html` 和 `/probe.json`，不是 `/frontend/index.html`。打开控制台给出的 HTTPS 默认网站地址，点击“检查静态资源”。

必须在电脑 Wi-Fi 和手机移动网络分别看到页面，并显示静态资源检测通过。默认域名只用于试用；访问限制和正式域名要求以实际环境为准。不要把正式账本构建产物直接上传到这里，现有 `/api` 仍依赖 Cloudflare。

## 3. 上传只读 HTTP 云函数

在同一环境进入云函数管理，创建名为 `ledger-smoke` 的 **HTTP 云函数**，不是普通事件函数。选择控制台支持的 Node.js LTS 运行时（本测试要求 Node.js 18 或以上，优先 22）。

使用本地 ZIP 上传方式，上传 `dist/cloudbase-smoke-function.zip`。ZIP 根目录包含 `package.json`、`index.js`、`server.cjs` 和有执行权限的 `scf_bootstrap`，不含外层文件夹。函数监听 `0.0.0.0:9000`，无需 npm 依赖、数据库绑定或密钥。启动文件切换到平台代码目录 `/var/user` 后执行 Node.js。

根据控制台的 HTTP 访问配置取得公开 HTTPS 测试地址，保留官方地址中的 `webfn=true`（如有）。如果该功能要求付费或自有域名，先停止，不假设免费环境一定提供可公开访问的函数地址。

此函数只能返回五个公开字段，任何业务写入方法都会返回405。为跨域测试设置 `Access-Control-Allow-Origin: *`，没有凭据或账务数据；**不要把这个公共权限配置复制到正式账本接口**。

## 4. 接口与网络验收

将 HTTP 函数的公开访问地址粘贴到静态测试页，点击“检查接口”。不要粘贴带 Token、密码或签名的链接。测试采用随机探针、禁止缓存、20秒超时，要求实时 JSON 返回匹配的服务名、版本、时间和探针。

分别记录：

| 设备/网络 | 页面打开 | 静态资源通过 | HTTP 接口通过 |
| --- | --- | --- | --- |
| 电脑 / 当前 Wi-Fi | 待验证 | 待验证 | 待验证 |
| 手机 / 移动网络 | 待验证 | 待验证 | 待验证 |

单独在地址栏打开函数成功，不能替代浏览器跨域检查。HTTP 401/403 应检查函数访问配置；HTML 或404应检查地址、部署文件和网关路径；网络重置/超时仍需对照不同网络。不要关闭原账本的鉴权。

## 5. 本地测试和重新打包

在项目根目录执行：

```bash
export PATH="/Users/bytedance/.nvm/versions/node/v22.23.5/bin:$PATH"
npx vitest run tests/cloudbase-smoke.test.ts
mkdir -p dist
chmod +x cloudbase-smoke/function/scf_bootstrap
(cd cloudbase-smoke/frontend && zip -q ../../dist/cloudbase-smoke-frontend.zip index.html probe.json)
(cd cloudbase-smoke/function && zip -q ../../dist/cloudbase-smoke-function.zip package.json index.js server.cjs scf_bootstrap)
```

## 6. 后续正式迁移门槛

1. 两台设备的静态页面、资源、HTTP 接口连通性均通过。
2. 确认套餐支持所需数据库、认证方式和网站入口，且费用符合预期。
3. 用独立测试数据适配后端、认证和数据库，保留账本现有版本冲突、幂等、金额精度及备份协议。
4. 验证匿名与其他账号不能访问正式账本；电脑和手机登录同一账本并同步。
5. 独立库验证备份恢复后，才确认真实数据迁移。仅上线前端不算完成迁移。

官方核对入口：CloudBase 文档的静态网站托管、Node.js HTTP 云函数快速开始，以及腾讯云云开发免费体验套餐说明。资源能力以创建环境时控制台实际提供的选项为准。
