# 视频号加热工作台 · 阿里云 FC 接入

**给技术同事和部署 AI**　请按 [FC 部署与验收](fc/README.md) 操作。只发布 `fc/` 构建出的函数包。在现有 FC 自定义域名下为 `/heat/` 增加独立 Web 函数路由。保留主站及其他功能，无需 ECS、SSH、22443、访问申请人的电脑或上传数据库。旧版 `server/` 不参与本次部署。

1. 准备一个空闲路径，例如 `https://portal.example.com/heat/`。示例域名需替换。检查同源信任、计费、WebSocket 和流式响应。
2. 部署方设置**弹性实例上限 1，单实例并发 64**，然后运行 [公开入口验收脚本](fc/verify.cjs)。在 [联调讨论帖](https://github.com/JahanHe/heat-dashboard-relay/issues/1) 更新脱敏结果，只需向申请人交付一个完整 HTTPS 网址。
3. 申请人在 Mac 上配对。Mac 保持联网、唤醒和工作台运行。接通前入口显示 503 属正常现象。接通后同事用浏览器登录，授权范围沿用工作台分享设置，支付与分享管理仅限本机。

Mac 主动通过 WSS 443 连接函数。网页通过 HTTPS 请求和 SSE 接收进度，更新完成后按版本读取数据。重连时补读当前状态，网页不会自动重发写请求。网络延迟、官网采集时间与数据刷新周期分开测量。

**本仓库及讨论区公开。** 请勿上传私钥、密码、会话、业务数据、公司内部地址或未脱敏的截图与日志。共享密码能查看多个账号的数据并修改采集任务，仅通过公司私密渠道交给获授权的人员。只配对已核实的公司网址。

## 开发与联调

- [fc](fc/) 包含 Web 函数、设备公钥、构建与验收脚本。
- [mac](mac/) 包含工作台侧程序。FC 入口是 `fc.cjs`，使用预配在设备上的专用私钥，复用 `connect.cjs` 的首屏打包逻辑及 `share.cjs` 的登录和权限检查。
- [source](source/) 为脱敏后的工作台源码。旧档规则和账号是示例，勿覆盖生产数据库。云端无需部署。
- [test](test/) 包含双端接收、断线恢复等联调测试。测试使用模拟账号，不能证明公网能达到同样速度。

使用 Node.js 24 从仓库根目录运行离线测试。

```bash
npm --prefix fc ci --ignore-scripts
node --test test/fc.test.cjs mac/test.cjs mac/realtime.test.cjs
cd source/视频号加热数据工作台/程序
node check.cjs
node --test all.test.cjs audience.test.cjs goods.test.cjs history.test.cjs mixed-warning.test.cjs task-db.test.cjs task-service.test.cjs lan.test.cjs
```
