# 交给部署 AI · 在已有阿里云 FC 上增加 /heat/

**交付物只有一个 HTTPS 网址。** 例子使用 `https://portal.example.com/heat/`。替换为公司现有 FC 自定义域名及空闲路径，末尾保留斜杠。不要操作申请人电脑，勿向其索取密钥、账号或云权限。

## 1　核对环境

- 以公司授权的方式读取现有域名的地域、路由、版本及证书配置，保存回滚副本，确认路径未占用。沿用现有账号、地域和域名。增加一个独立 Web 函数，避免修改主站代码或替换路由表。
- 当前实现服务于小团队的一台工作台。Mac 的 WSS 和所有网页请求需落在同一个函数进程内。检查能否设置函数弹性实例上限为 1，禁用多进程、灰度分流与多版本混用。不能锁定单实例时先报告，不能把实例内状态当成跨实例共享状态。
- 确认主站允许长连接和对应费用。Mac 开着时 WSS 持续占用调用时长，即使无人打开网页也可能持续计费。按公司配置核算费用并设置预算告警。此方案无需额外 Redis 或常驻 ECS。
- 同域不同目录共享浏览器安全边界。只有当该域下的脚本、服务及 Service Worker 均可信，且公司允许同源共享时才挂子路径。否则给同一个 FC 函数绑定独立可信子域名，使用根网址和 `/*`，仍只需交付网址。

## 2　构建

从仓库根目录执行。构建机使用 Bash、Node.js 24、npm、curl、tar、zip。构建脚本在临时目录安装锁定版本的 ws，下载并校验 Linux x86_64 Node.js 24.24.0，保留许可证。函数运行时不需要下载依赖。

```bash
npm --prefix fc ci --ignore-scripts
npm --prefix fc test
bash fc/build.sh
```

只把新生成的 `fc/heat-fc.zip` 上传为函数代码，压缩包根目录含 `server.cjs`、`device.pub`、`bin/node` 及依赖。保留 bin/node 的执行权限。不得替换设备公钥。若上传通道有大小限制，使用公司已授权的同地域私有 OSS 中转。

## 3　配置 FC 3.0 Web 函数

可用公司目前的部署工具或 FC 控制台。创建前核对同名资源，避免覆盖其他函数。以下为建议配置，环境变量值换成实际入口。

| 项目 | 配置 |
| --- | --- |
| 函数名 | `heat-dashboard-fc`，独立 Web 函数 |
| 自定义运行时 | `custom.debian12`，Linux x86_64，单进程 |
| 启动命令 | `/code/bin/node /code/server.cjs`，监听 `0.0.0.0:9000` |
| 环境变量 | `HEAT_URL=https://portal.example.com/heat/`，小写主机名，支持根目录或一级目录 |
| 资源起点 | 0.5 vCPU、512 MB 内存，按实测调整 |
| 超时 | 3600 秒或公司允许的长超时。到期会断开，Mac 和网页会重连 |
| 实例配置 | 单实例并发度 64，最小实例 0，**弹性实例数上限 1**。到弹性配置中的函数配额回读确认 |
| HTTP 触发器 | 同一个版本，GET、POST，匿名触发，应用层认证。关闭默认公网 URL，保留自定义域名 HTTPS。勿开启跨域放行 |
| 路由 | 只新增 `/heat` 和 `/heat/*` 到该函数，保留原前缀，不重写。前者处理补斜杠跳转。保留原站 `/*` 和其他路由 |

如用 API，启动字段为 `customRuntimeConfig: {"command":["/code/bin/node"],"args":["/code/server.cjs"],"port":9000}`。HTTP 触发器配置为 `{"authType":"anonymous","methods":["GET","POST"],"disableURLInternet":true}`。HTTPS 证书仍由公司自定义域名管理，外网只需 443。

- 让 FC 路由直接匹配新函数，不经过主站应用处理。若有前置网关，保留 Host、Origin、Cookie、Set-Cookie、X-Heat 和 X-Heat-Instance。支持 `/heat/_mac` 的 WebSocket Upgrade、`/heat/events` 和 `/heat/_probe` 的流式返回。关闭该路径的缓存、缓冲、响应聚合和自动重试，空闲超时大于 45 秒。核实既有主站路由仍正常。
- 应用只转发工作台 Cookie，限制可用路径和来源。受信任的 FC 进程会处理登录及业务流量，禁止记录正文、查询参数、Cookie 和 WebSocket 帧。按公司策略限制异常访问和连接数。

## 4　外网验收与交付

在外网机器上使用安装过依赖的仓库。此时不需要 Mac 在线，无需提交访问密码。

```bash
node fc/verify.cjs https://portal.example.com/heat/
```

脚本核对协议、网址、设备公钥、未登录拦截、POST、SSE 两段分开发送及 WSS 握手。检查使用无业务副作用的探针。**根页面 503 在 Mac 接通前是预期结果**。若探针失败，请先检查路径被重写、Host、WebSocket Upgrade、代理缓冲和访问控制。若出现间歇 503，核查实例数、版本路由和进程数。

通过后在 [Issue #1](https://github.com/JahanHe/heat-dashboard-relay/issues/1) 留下提交版本、实例上限、并发度、验收结果与阻塞项。公开讨论区勿贴敏感信息，实际网址按公司要求私下发给申请人。

## 5　接通后的联合检查

工作台侧会核对 HTTPS 地址及设备公钥，通过 WSS 签名配对，并测量经公网读取登录页的往返耗时。随后用手机流量和另一台设备登录，确认首屏、切换日期、进度、最终结果和断线恢复。可观察已授权的正常更新，不需要额外建单、付款或变更定时设置。

建议分别记录首次可用时间、进度到达延迟、完成到数据显示延迟和断线恢复时间。把稳定连接下进度到达 P95 小于 1 秒作为试运行目标，单独记录连续 30 次观察的结果。官网采集耗时不计入消息传输延迟。超时或离线期间可能错过中间进度，重连后读取最新状态。写入回执不明时先核对状态，避免重复操作。

回滚时只移除本次增加的路径映射，复核其他站点，再停用专用函数的触发器和资源。工作台本身可继续在本机使用。

[自定义域名路由](https://help.aliyun.com/zh/functioncompute/configure-custom-domain-names) · [Web 函数](https://help.aliyun.com/zh/functioncompute/web-functions) · [WebSocket 超时与计费](https://help.aliyun.com/en/functioncompute/configure-an-http-trigger-for-a-function-that-is-triggered-by-websocket-requests-1) · [SSE 流式响应](https://help.aliyun.com/zh/functioncompute/does-function-compute-support-sse-streaming-response) · [弹性实例数上限](https://help.aliyun.com/zh/functioncompute/overview-of-configuring-the-maximum-number-of-on-demand-instances)
