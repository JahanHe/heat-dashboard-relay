#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
domain=${1:-}
[[ ${#domain} -lt 254 && $domain =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] || { echo '请填写小写子域名，不加 https://'; exit 1; }
body=$(curl --proto '=https' -fsS --max-time 15 "https://$domain/_heat_ready")
fp=$(ssh-keygen -lf mac.pub -E sha256 | awk '{print $2}')
[[ $(printf '%s\n' "$body" | sed -n '1p') == heat-link-v2 && $(printf '%s\n' "$body" | sed -n '3p') == "$fp" && $(printf '%s\n' "$body" | wc -l) -eq 3 ]] || { echo '配对信息不匹配，请检查域名与 Nginx 站点'; exit 1; }
pub=$(printf '%s\n' "$body" | sed -n '2p')
keys=$(ssh-keyscan -4 -T 10 -p 22443 -t ed25519 "$domain" 2>/dev/null) || { echo '22443 不可达，请检查来源许可、安全组或服务'; exit 1; }
printf '%s\n' "$keys" | awk '{print $2" "$3}' | grep -Fx "$pub" >/dev/null || { echo 'HTTPS 与 SSH 主机公钥不一致，暂停交付'; exit 1; }
echo "服务端验收通过，请交付 https://$domain/"
