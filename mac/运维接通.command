#!/bin/zsh
set -eu
umask 077
cd "$HOME/.local/share/heat-share/aliyun"
test -s fc-device.pem
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
site="${1:-}"
if [[ -z $site ]]; then read -r 'site?输入公司工作台网址（如 https://portal.example.com/heat/） > '; fi
[[ -n $site ]] || exit 1
node_path=$(command -v node || echo /opt/homebrew/bin/node)
"$node_path" fc.cjs "$site"
label=com.example.heat-aliyun
plist="$HOME/Library/LaunchAgents/$label.plist"
mkdir -p "$HOME/Library/LaunchAgents"
python3 - "$node_path" "$plist" <<'PY'
import sys,plistlib,os
with open(sys.argv[2],'wb') as f:
 plistlib.dump(dict(Label='com.example.heat-aliyun',ProgramArguments=[sys.argv[1],os.path.abspath('fc.cjs')],RunAtLoad=True,KeepAlive=True,ThrottleInterval=20,StandardErrorPath=os.path.abspath('运行错误.log')),f)
PY
plutil -lint "$plist"
domain="gui/$(id -u)"
if launchctl print "$domain/$label" >/dev/null 2>&1; then launchctl bootout "$domain/$label"; fi
launchctl bootstrap "$domain" "$plist"
"$node_path" 验收.cjs
