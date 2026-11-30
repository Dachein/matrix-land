# 安装、升级与恢复

本手册描述 0.1.0 已实现的执行流程。产品蓝图是长期约束；本版实际验收边界见 [delivery.md](delivery.md)。

## 安装前准备

- Node.js 22.18+；执行 `npm ci` 安装锁定依赖。macOS/Linux 是本轮验证环境，SSH 服务器目标为 Linux。
- 企业自己的 Cloudflare 账号、已激活 DNS Zone，以及所选模块需要的产品能力。Workers Paid 并非所有安装的统一前置条件；可以先评估 Free 计划，但本项目完整产品的免费计划兼容性尚未通过云端验收。Free 的 HTTP 请求 CPU 时间限额为 10 ms，完整功能与较重任务建议评估 Paid。计划额度与费用以 [Cloudflare 官方说明](https://developers.cloudflare.com/workers/platform/limits/) 为准；R2、邮件、模型等能力需分别核对。
- 一个员工入口域名与一个服务根域名，例如 `work.example.com` 和 `workspace.example.com`。当前安装器要求它们都属于同一账号、同一 DNS Zone。支持多级根域名，不填写 `*.` 或 URL 协议。
- 平台运维 Token（配置字段 `apiTokenRef`）：账号读取、Zone 读取、DNS 编辑、Workers/Pages 部署，以及所选 D1、R2、Queues 等产品的管理权限。令牌权限随模块而变；使用专门的企业令牌，在 Cloudflare 内核对具体权限名称和资源范围。
- 工作室、邮件、Stream、备份使用单独的后台执行令牌（配置字段 `runtimeTokenRef`）。只授予这些模块需要的资源权限，不把个人全局 API Key 当作运行凭据。
- Cloudflare 邮件发送能力及可用的系统发件地址。部署 `send_email` 绑定不等于自动开通发送权限；发件域验证、相关产品开通及必要的邮件路由应事先完成。安装后实际收取验证码是必做验收。
- 入站邮件如需由 Mail Worker 接收，还需在 Cloudflare 配置邮件域的 DNS/MX 与路由。安装器不会覆盖企业已有邮箱域的 MX。
- 小程序需要企业自己的 AppID、微信平台配置和发布流程；仅部署 Miniapp API 不等于发布小程序。

## 图形安装

执行 `npm run setup`，打开终端给出的链接。不要把链接分享给别人。

1. 填写名称、Logo 或品牌简写、配色、默认语言（中文或 English）、域名与实例标识。
2. 配置 Cloudflare、邮箱白名单、首位管理员邮箱和可选 Entra。填写 Account ID 和 Zone ID 后，可以点击对应 Token 输入框旁的 **Generate**，打开限定账号和 Zone 的 Cloudflare 权限预填页。核对权限并在 Cloudflare 确认创建，再把令牌复制回对应输入框；本机随机字符串不能替代 Cloudflare 签发的 API Token。
3. 选择模块和 LiteLLM 接入方式。
4. 设置至少 16 字符的本地凭据库密码。
5. 生成计划并审阅；确认后执行。
6. 服务部署成功后，用指定邮箱完成真实登录，再输入一次性令牌认领所有权。
7. 在 `/admin/operations` 完成 Entra 与模型验收。

首位所有者必须使用配置中的邮箱。普通邮箱注册不自动成为管理员；不能直接停用或删除现有所有者，应先移交给有效账号。

个人邮箱试用可设置 `identity.allowedEmails`，例如 `["owner@gmail.com"]`，同时保留对应的 `allowedEmailDomains`。具体邮箱名单是安装级登录上限，与可编辑的邮箱域策略同时生效；未列出的同域邮箱不能申请验证码或完成登录。名单必须包含首位管理员，空名单或非法配置会被拒绝。图形安装页可填写“允许的具体邮箱”；修改已部署实例的名单需通过安装器升级。

安装器按实例标识生成 Worker 名称，并注入 `WORKSPACE_AUTH_WORKER_NAME`、`WORKSPACE_STREAM_WORKER_NAME` 和 `WORKSPACE_EMAIL_ROUTER_WORKER`。手工部署也必须使用当前实例的真实服务名；缺少配置会阻止对应的应用部署或邮件路由操作。

Cloudflare 配置区的“如何创建？需要哪些权限？”包含创建步骤及第一阶段权限用途。平台运维令牌（Platform Operations Token）由机构运维人员管理，用于平台部署、初始化与升级；用户资源执行令牌（User Resource Execution Token）由后台服务保管，用于工作室执行用户已获授权的资源创建和应用发布。图形安装流程分别配置两枚令牌，便于独立更换和撤销。执行令牌不是每个用户的登录身份或个人 Token；已有应用访问、普通内容操作和模型对话不一定调用 Cloudflare 管理 API。当前两类令牌仍有账号级权限重叠，不能据此声称实现了每用户的 Cloudflare 权限隔离。账号、Zone 范围需在 Cloudflare 确认。旧配置的同一凭据引用仍可读取，但不再提供共用的图形配置入口。

Generate 链接只请求预填范围，并不保证 Cloudflare 页面已采用这些设置。本轮控制台实测中，Zone Resources 仍默认显示 All zones；须手动改为 Specific zone 并选中目标域名，在 Token Summary 再次核对后创建。账号级权限覆盖该账号内对应产品的资源，不能通过资源名前缀限制到单个应用。参考 [Cloudflare Token 模板说明](https://developers.cloudflare.com/fundamentals/api/how-to/account-owned-token-template/)。

本机会话有效期两小时。刷新可继续当前会话、计划和执行进度；停止安装服务后，应使用同一实例配置、目录和凭据库密码重新生成/执行计划，已成功的步骤会通过状态记录恢复。密码不会自动上传或找回。

执行结束后进入 **Summary**，自动保存部署结果到 `.workspace/<实例标识>/summary.json`。部署完成与真实登录、业务验收分别显示；失败的安装也会留下未完成记录。普通表单草稿保存在当前标签页，未提交的密码和 Token 不写入浏览器存储。

安装器把配置引用的外部凭据一起加密保存在 `vault.json`，凭据库密码不保存。Summary 提供“下载安装备份”，导出包含 `installation.json`、`state.json`、加密 `vault.json` 和 `summary.json` 的 JSON 文件；把备份放到受控位置，密码另存密码管理器。该文件不包含云端业务数据库或对象存储内容。

重新打开安装器并填写同一实例标识时，可从磁盘读取 Summary；“编辑配置 / 恢复升级”可继续配置。完整恢复时，将备份 `files` 中的四个 JSON 文件写回原 `.workspace/<实例标识>/`，输入原凭据库密码。保存的凭据仍有效时可用于重试或升级；凭据已撤销或过期时，应提供替代凭据。

## 命令行

将 `config/installation.example.json` 复制到私有位置并修改。配置仅引用环境变量，例如 `env:CLOUDFLARE_API_TOKEN`；不把真实密钥写进配置或计划。

在当前终端通过安全的本地凭据管理方式设置所引用变量，以及 `WORKSPACE_VAULT_PASSWORD`，然后：

```sh
npm run setup:plan -- /private/path/installation.json /private/path/install-plan.json
npm run setup:apply -- /private/path/install-plan.json <计划输出的完整ID>
node packages/installer/src/cli.mjs status <实例标识>
node packages/installer/src/cli.mjs claim-token <实例标识>
```

最后一个命令会显示一次性认领凭据，请只在受控终端使用。计划 ID 绑定配置、版本与源码指纹，源码修改后必须重新审阅计划。`$schema` 是配置版本标识，不依赖在线下载该地址。

工作台上传后，安装器先核对 Cloudflare 生产部署，再检查正式域名上的发布标识与健康响应。新部署或标识尚未生效时，核验最多等待 75 秒并显示当前等待原因。写入发布凭据前会重新核对生产部署。通过后，命令行结果和 Summary 中会显示已核验的部署 ID。 [Cloudflare Pages 项目接口](https://developers.cloudflare.com/api/resources/pages/subresources/projects/methods/get/)

如果结果为 `portal_release_visibility_timeout`，保留原计划与安装目录。在图形安装器中选择继续核验，或重新执行同一个 `setup:apply` 命令与计划 ID。已完成的上传和备份会被跳过。出现 `portal_release_deployment_mismatch` 时，先核对 Cloudflare 当前生产部署是否仍是原计划的发布。真实登录和业务验收在部署核验后单独完成。

## LiteLLM

已有服务：提供 HTTPS 根地址、Team ID、允许模型、月预算、管理/配置 Key 和运行 Key。安装器检查数据库就绪状态、Team 与运行 Key 的范围。若服务版本或许可不允许所需管理能力，流程会失败，不会悄悄把管理 Key 当作用户 Key。

服务器模式：提供 Linux 主机、SSH 用户、私钥文件、已核验的 `known_hosts`、`/opt/...` 安装目录、上游模型与 Key。目标主机预装 Docker、Compose、tar、ss；至少预留 5 GiB 空间，新实例的 80/443 端口应可用。配置 LiteLLM、PostgreSQL 16/17、Caddy 镜像的 SHA256 摘要；本版配置一个初始模型。DNS 应事先指向服务器，网络应允许 HTTPS 证书签发和上游模型访问。

安装器不会修改 SSH 主机校验规则。服务目录须为空或由同一实例管理；数据使用独立持久卷。升级前导出 PostgreSQL，并在无网络的临时容器内尝试恢复；恢复演练通过后才继续。

模型验收从部署后的 Cloudflare 发起，创建有效期 5 分钟、预算 0.05 USD 的临时 Key，调用一次模型并回收 Key，保存结果。实际费用和限制由模型服务执行。

## Microsoft Entra ID

已有应用模式：配置租户 ID、应用 ID、Secret 环境变量与到期时间。回调必须精确设置为 `https://<员工入口域名>/auth/entra/callback`。

辅助创建模式：提供企业租户的 Microsoft Graph 授权令牌和凭据到期时间。安装器创建单租户 Web 应用、服务主体和 Secret。租户授权由管理员负责，本地界面不会替代 Microsoft 的管理员授权流程。

先使用邮箱验证码登录并认领所有权，再在运行与验收页绑定 Microsoft 身份，完成真实 Entra 登录。使用稳定的租户与对象标识关联身份，不按邮箱前缀推断人员或部门。当前版本支持 Client Secret，不包含证书断言登录。

## 隔离验证（开发分支能力）

默认配置为 `"verification": {"mode":"disabled"}`。在 Portal 的改进事项中可准备用例、保存候选包并查看历史验证结果。确认新用例或发起验证前需显式启用隔离运行。确认用例和保存候选包本身不会执行代码。Portal 流程已完成本地验收，托管环境的隔离运行仍待验收。

启用配置为 `"verification": {"mode":"worker_isolate","paidUsageAcknowledged":true}`。安装计划会选入 MCP 服务，只在正式 MCP Worker 上绑定 `VERIFICATION_LOADER`；staging 不绑定加载器并关闭执行开关。此功能不依赖模型或 Mate Runtime，也不会给候选代码数据库、凭据或宿主网络权限。

Cloudflare 当前要求已有 Workers Paid 计划，并按 Dynamic Workers 创建、请求及 CPU 使用量计费；安装器不升级订阅。每条用例创建新 Worker，以保证状态隔离，恢复执行也可能产生新用量。启用前应审阅 [Cloudflare Dynamic Workers 计费](https://developers.cloudflare.com/dynamic-workers/pricing/)。本地 Miniflare 仅运行固定的开发测试程序，不应作为任意不可信代码的生产沙箱。

运行入口只接收已确认的预约 ID，重新验证当前 Auth 会话和核心用户状态。响应不确定时查询原预约或重试该预约；不要新建预约来绕过状态。结果只证明指定候选包通过对应的 HTTP/JSON 用例，不证明完整应用、仓库版本或部署已经通过验收。

## 升级

保留原 `.workspace/<实例标识>` 和密码。获取目标版本源码、执行 `npm ci`，用同一实例配置生成升级计划：

```sh
npm run upgrade -- /private/path/installation.json /private/path/upgrade-plan.json
npm run setup:apply -- /private/path/upgrade-plan.json <计划输出的完整ID>
```

升级执行前导出所有已管理 D1 数据库，应用 `schemas/` 的向前迁移，保留资源标识和密钥，然后重新发布和检查服务。安装器不会自动删除被关闭模块的持久化资源。涉及数据或域名的变更，应先在测试实例验证；本版不提供一键降级或自动恢复旧版本。

## 故障恢复

执行失败后先查看步骤与错误码，修复权限、网络、DNS 或配置，再使用同一计划重试。已成功步骤不会重新执行；创建请求丢失响应时会核对状态记录和同名资源。无所有权记录的同名资源会被拒绝接管。

`.workspace/<实例标识>/state.json`、`vault.json` 和数据库导出应一起安全备份。不要删除状态以绕过冲突。进程异常退出留下锁时，先确认原进程已经终止，再移除该实例的锁文件；保留状态和凭据库。

知识库包含 FTS5 虚拟表，普通 D1 导出不支持它。安装器使用 Cloudflare 的 `sqlite3_cli_only` 快照，将快照转为可导入 D1 的 SQL：普通表按外键依赖写入，虚拟表通过标准 SQL 创建并从内容表重建索引，不修改在线检索表。导出失败会阻止升级。恢复仍须先在隔离数据库中核对数据与外键，SQL 文件不包含 R2 文件正文。

D1 导出文件位于实例的 `backups/<计划ID前缀>/`；PostgreSQL 导出位于服务器安装目录的 `backups/`。数据库恢复属于单独的运维操作，不会因重试部署而自动覆盖当前数据。

## 默认语言与品牌标记

`brand.defaultLocale` 支持 `zh-CN` 和 `en`，旧配置默认中文。首次打开时采用实例默认语言；成员已保存的个人界面语言优先保留。系统邮件使用实例默认语言，覆盖验证码、账户邀请、提及、协作邀请、访问权限、社区贡献和应用创建通知的主题、纯文本、HTML、按钮和页脚。成员自行切换界面语言不改变机构对外系统邮件的语言。新生成的站内提及、回复、贡献、审核、应用与成长动态也采用实例默认语言；已有历史通知不重写。用户填写的标题、评论、通知附言不会自动翻译。

例如，`"brand": {"name":"Matrix land","logoText":"ML","paletteId":"frontier","defaultLocale":"en"}`。安装计划、审阅、Summary 与配置恢复会保留该设置；已有实例修改后按升级流程重新部署。登录、工作区、管理后台和浏览器 favicon 共用品牌标记；邮件使用相同配色与文字标记，以兼容不支持 SVG 的邮件客户端。
