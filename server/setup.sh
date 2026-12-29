#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
fail(){ echo "$*" >&2; exit 1; }
[[ $# == 3 ]] || fail '用法：bash setup.sh 子域名 证书链绝对路径 私钥绝对路径'
domain=$1
[[ ${#domain} -lt 254 && $domain =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] || fail '请填小写子域名，去掉 https:// 和路径'
for file in "$2" "$3"; do
  [[ $file =~ ^/[a-zA-Z0-9_./-]+$ ]] || fail '证书路径必须是绝对路径且不含空格或特殊符号'
done
ssh-keygen -lf mac.pub >/dev/null
[[ $(wc -l < mac.pub) -eq 1 && $(cat mac.pub) =~ ^ssh-ed25519\ [A-Za-z0-9+/]{68,80}(\ heat-mac)?$ ]] || fail '公钥内容不符'
fingerprint=$(ssh-keygen -lf mac.pub -E sha256 | awk '{print $2}')
pub=$(cut -d' ' -f1,2 mac.pub)
render(){ sed -e "s|@PUB@|$pub|g" -e "s|@CLIENT@|$fingerprint|g" -e "s|@HOST@|$domain|g" -e "s|@CERT@|$2|g" -e "s|@KEY@|$3|g" nginx.conf.in; }
if [[ ${PREVIEW:-0} == 1 ]]; then render "$@"; exit 0; fi
[[ $EUID == 0 && -d /run/systemd/system && -d /etc/nginx/conf.d && -x /usr/sbin/sshd ]] || fail '需要 Linux、systemd、OpenSSH Server、宿主机 Nginx 和 root 权限'
[[ -s $2 && -s $3 ]] || fail '证书链或私钥不存在'
for bin in ss useradd nginx systemctl ssh-keygen; do command -v "$bin" >/dev/null || fail "缺少 $bin"; done
dir=/etc/heat-link
service=/etc/systemd/system/heat-link.service
site=/etc/nginx/conf.d/heat-link.conf
for f in "$dir" "$site" "$service"; do
 [[ ! -e $f && ! -L $f ]] || fail "$f 已存在。停止以防覆盖，请先核对。"
done
if id heat-link >/dev/null 2>&1 || systemctl cat heat-link.service >/dev/null 2>&1; then fail '已有同名账号或服务'; fi
listeners=$(ss -Hlnpt '( sport = :22443 or sport = :18764 )')
[[ -z $listeners ]] || fail '22443 或 18764 已被占用'
nginx -t
current=$(nginx -T 2>/dev/null)
if grep -Fq "$domain" <<< "$current"; then fail '域名已出现在 Nginx 配置中，请管理员核对'; fi
shell=$(command -v nologin)
made_user=0
rollback(){
 set +e
 echo '安装未完成，撤回本次创建的配置。' >&2
 if [[ -f $site ]]; then unlink "$site"; nginx -t && systemctl reload nginx; fi
 if [[ -f $service ]]; then systemctl disable --now heat-link.service; unlink "$service"; systemctl daemon-reload; fi
 for f in "$dir"/{host_key,host_key.pub,relay.conf,mac.pub}; do [[ ! -f $f ]] || unlink "$f"; done
 rmdir "$dir"
 if [[ $made_user == 1 ]]; then userdel heat-link; fi
}
mkdir -m 755 "$dir"
trap rollback ERR
useradd --system --no-create-home --home-dir /nonexistent --shell "$shell" --password '*' heat-link
made_user=1
install -m 644 mac.pub relay.conf "$dir/"
ssh-keygen -q -t ed25519 -N '' -C heat-link -f "$dir/host_key"
/usr/sbin/sshd -t -f "$dir/relay.conf"
install -m 644 heat-link.service "$service"
systemctl daemon-reload
systemctl enable --now heat-link.service
sleep 1
systemctl is-active --quiet heat-link.service
pub=$(cut -d' ' -f1,2 "$dir/host_key.pub")
render "$@" > "$site"
nginx -t
nginx -T 2>/dev/null | grep -F "server_name $domain;" >/dev/null
systemctl reload nginx
trap - ERR
echo "服务端已安装。请在外网执行 bash verify.sh $domain，验收通过后只需交付 https://$domain/"
