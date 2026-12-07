#!/usr/bin/env bash
# Install (or update) the Flowr script on a Shelly Plug US Gen4 over its local RPC API.
# Run from a Mac on the same Wi-Fi as the plug:
#   ./tools/install-plug.sh <plug-ip> <plug-token> [server]   (server defaults to https://flowr.kithold.com)
# Find the plug's IP in the Shelly app (Device > Settings > Device information) or your router.
set -euo pipefail
IP="${1:?plug IP}"; TOKEN="${2:?plug token from Flowr > Settings > Plug Setup}"; SERVER="${3:-https://flowr.kithold.com}"
cd "$(dirname "$0")/.."
RPC="http://$IP/rpc"
rpc() { curl -fsS --max-time 10 -X POST -d "$1" "$RPC"; }

echo "-> checking the plug"
rpc '{"id":1,"method":"Shelly.GetDeviceInfo"}' | python3 -c 'import sys,json;d=json.load(sys.stdin)["result"];print("   ",d.get("model"),d.get("app"),"fw",d.get("ver"))'

CODE=$(sed "s#__FLOWR_URL__#$SERVER/api/plug/$TOKEN#" plug/flowr-plug.js)

# Reuse an existing "flowr" script slot, or create one.
ID=$(rpc '{"id":1,"method":"Script.List"}' | python3 -c 'import sys,json;s=[x for x in json.load(sys.stdin)["result"]["scripts"] if x["name"]=="flowr"];print(s[0]["id"] if s else "")')
if [ -z "$ID" ]; then
  ID=$(rpc '{"id":1,"method":"Script.Create","params":{"name":"flowr"}}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["result"]["id"])')
  echo "-> created script slot $ID"
else
  rpc "{\"id\":1,\"method\":\"Script.Stop\",\"params\":{\"id\":$ID}}" >/dev/null || true
  echo "-> updating script slot $ID"
fi

# Upload in 1 KB chunks (the size Shelly's own uploader uses).
CODEFILE=$(mktemp); printf '%s' "$CODE" > "$CODEFILE"
python3 - "$RPC" "$ID" "$CODEFILE" <<'PY'
import json, sys, urllib.request
rpc, sid = sys.argv[1], int(sys.argv[2])
code = open(sys.argv[3]).read()
for i in range(0, len(code), 1024):
    body = json.dumps({"id": 1, "method": "Script.PutCode", "params": {"id": sid, "code": code[i:i+1024], "append": i > 0}}).encode()
    r = json.load(urllib.request.urlopen(urllib.request.Request(rpc, body), timeout=10))
    if "error" in r: sys.exit("upload failed: %s" % r["error"])
print("   uploaded %d bytes" % len(code))
PY
rm -f "$CODEFILE"

rpc "{\"id\":1,\"method\":\"Script.SetConfig\",\"params\":{\"id\":$ID,\"config\":{\"enable\":true}}}" >/dev/null
rpc "{\"id\":1,\"method\":\"Script.Start\",\"params\":{\"id\":$ID}}" >/dev/null
sleep 3
rpc "{\"id\":1,\"method\":\"Script.GetStatus\",\"params\":{\"id\":$ID}}" | python3 -c 'import sys,json;r=json.load(sys.stdin)["result"];print("-> running:",r.get("running"),"| memory used:",r.get("mem_used"),"| errors:",r.get("errors",[]))'
echo "Done. The diffuser card in Flowr should change from Waiting for Plug within a minute."
