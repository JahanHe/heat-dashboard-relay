#!/bin/zsh
cd ~/.local/share/heat-share
if ! launchctl list local.heat.lan 2>/dev/null | grep -q '"PID"'; then
 launchctl remove local.heat.lan 2>/dev/null
 launchctl submit -l local.heat.lan -e "$PWD/error.log" -- /bin/zsh -c 'cd ~/.local/share/heat-share && exec /opt/homebrew/bin/node share.cjs'
fi
sleep 1
curl --noproxy '*' -fsS http://127.0.0.1:17864/ >/dev/null && echo 'http://heat-mac.local:17864/  密码见访问密码.txt'
