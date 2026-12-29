#!/bin/zsh
set -eu
label=com.example.heat-aliyun
plist="$HOME/Library/LaunchAgents/$label.plist"
if [[ -f "$plist" ]]; then mv "$plist" "$HOME/.local/share/heat-share/aliyun/停用.plist"; fi
if launchctl print "gui/$(id -u)/$label" >/dev/null 2>&1; then launchctl bootout "gui/$(id -u)/$label"; fi
echo '阿里云外网连接已停用，原工作台和局域网保留。'
