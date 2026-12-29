> 历史 ECS 方案。当前任务只使用 [FC 部署指南](../fc/README.md)，请勿执行本目录安装脚本。

# 交给部署方 AI 的任务

请在公司授权范围内完成阿里云入口部署和验收。仅交付一个固定的 HTTPS 根网址。申请人负责把现有工作台接到入口上。你不需要访问申请人的电脑，也不需要业务代码、微信账号、投放数据、口令、私钥或配置回传。

## 先向部署方确认

1. 公司允许使用的域名，建议空闲子域名 heat。确认 DNS 管理权限、备案及阿里云接入条件。中国内地节点参考 https://help.aliyun.com/zh/icp-filing/what-scenarios-need-to-be-filed-in-aliyun 。
2. 公司可用的 Linux ECS、运维授权、HTTPS 证书签发或使用权限、安全组和系统防火墙管理权限。使用公司已有工具和安全凭据通道，不要求任何人在聊天里粘贴密钥。如果缺资源或涉及购买，先找部署方负责人确认。
3. 分配独立子域名并将 A 记录指向 ECS 公网 IPv4。同一域名必须直达该服务器的 443 和 22443，避免仅代理网页的 CDN 和错误的 AAAA 记录。配置有效证书链并安排续期。

## 执行

使用可信独立主机。预期为 Linux、systemd、OpenSSH Server 8.7+、Bash、iproute2、宿主机 Nginx，且 Nginx 包含 /etc/nginx/conf.d/*.conf。保持原站点和管理 SSH 不变。443 供网页访问，22443 仅供工作台用公钥建立专用连接，按公司策略限制来源，如要求固定来源请先核实办公网出口。18764 仅回环，禁止公开 18764、17863、17864 和浏览器调试端口。无需改变默认 SSH 设置。

从仓库主分支获取 server/ 到非公开目录，在该目录内操作。先检查脚本和端口冲突。mac.pub 已是对应设备的公钥，不能替换。核对指纹应为 SHA256:9oyfLVeGcB3Sxl37GKNdFVmw9QWUVjPmYNOPsREgJdA。

在本目录执行，替换以下域名和两个证书文件的绝对路径。私钥始终留在服务器。

```bash
sudo bash setup.sh heat.example.com /etc/ssl/heat/fullchain.pem /etc/ssl/heat/privkey.pem
```

脚本新增用户 heat-link、/etc/heat-link/、/etc/systemd/system/heat-link.service 和 /etc/nginx/conf.d/heat-link.conf。使用独立 sshd，禁止命令执行，只允许 127.0.0.1:18764 反向监听。安装后测试配置、重载 Nginx。若环境与要求不同，请根据现网适配，勿覆盖现有配置或关闭安全防护。必须保留 HTTPS 验证端点、客户端指纹和服务端公钥、原始 Origin、专用端口、禁用缓存与代理重试。保留 /events 流式响应，禁用缓冲和压缩聚合。不要记录请求正文、Cookie 或查询参数。不得将本目录发布到网站。

## 验收并交付

在允许访问的外部网络，用带 curl 和 OpenSSH 客户端的终端在本目录运行以下命令。用实际域名替换示例。

```bash
bash verify.sh heat.example.com
```

脚本校验 HTTPS、设备公钥指纹、22443 可达性和两个端点的主机公钥一致性。可在服务器用 systemctl status heat-link、journalctl -u heat-link 排障。接入前根网址显示 503 工作台暂时离线是预期情况。不要为消除 503 开放其他端口或部署模拟页面。

通过后只把脚本输出的 https://实际域名/ 交给申请人。此时服务端已就绪，工作台还需由申请人一侧接通。不要索取其电脑控制权。

如需撤销，先停止此项专用接入，移走本次新增的站点文件，nginx -t 成功后重载。执行 systemctl disable --now heat-link.service，移走对应 unit 后执行 systemctl daemon-reload。核对无其他依赖后处理专用用户、服务目录、专用安全组规则及解析，不触碰共享证书和其他站点。
