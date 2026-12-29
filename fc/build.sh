#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
out="$PWD/heat-fc.zip"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/code"
cp package.json package-lock.json server.cjs device.pub "$tmp/code/"
cd "$tmp/code"
npm ci --ignore-scripts --omit=dev --no-fund --no-audit
# 在构建机校验并打入 Linux x86_64 版 Node，无需函数启动时联网安装。
curl -fsSL --retry 2 --max-time 600 'https://registry.npmjs.org/node-linux-x64/-/node-linux-x64-24.24.0.tgz' -o ../node.tgz
node - <<'JS'
const sum=require('node:crypto').createHash('sha512').update(require('node:fs').readFileSync('../node.tgz')).digest('base64');
if(sum!=='xYN4A7XAcYxmqIBttSk7fqc+bJzsZoID7vOkRt0Q15P21Sjc9NdoOQWk94YYs8LQNaCUhN7P0Kz0quC7Q6+/TA==')throw Error('Node.js 文件校验失败');
JS
tar -xzf ../node.tgz --strip-components=1 package/bin/node package/LICENSE
chmod 755 bin/node
node -e "require('./server.cjs').create('https://portal.example.com/heat/')"
zip -Xqr ../heat-fc.zip bin/node LICENSE server.cjs device.pub package.json package-lock.json node_modules/ws
mv ../heat-fc.zip "$out"
echo "$out"
