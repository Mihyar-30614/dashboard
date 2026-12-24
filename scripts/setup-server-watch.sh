#!/usr/bin/env bash
# Installs the root snapshot behind the dashboard's Server board: a timer that
# runs scripts/server-watch.py every 5 minutes. Idempotent.
#   sudo bash scripts/setup-server-watch.sh
#   sudo bash scripts/setup-server-watch.sh --remove
set -euo pipefail

[[ $EUID -eq 0 ]] || { echo "run with sudo" >&2; exit 1; }

HERE="$(cd "$(dirname "$0")/.." && pwd)"
BIN=/usr/local/sbin/server-watch
UNIT=/etc/systemd/system/server-watch
STATE=/var/lib/server-watch

if [[ "${1:-}" == "--remove" ]]; then
  systemctl disable --now server-watch.timer
  rm -f "$BIN" "$UNIT.service" "$UNIT.timer"
  rm -rf "$STATE"
  systemctl daemon-reload
  echo "removed"
  exit 0
fi

# A root-owned copy: root must never run a file another user can edit.
install -o root -g root -m 755 "$HERE/scripts/server-watch.py" "$BIN"
install -d -o root -g adm -m 750 "$STATE"

cat > "$UNIT.service" <<UNITFILE
[Unit]
Description=Security snapshot for the dashboard

[Service]
Type=oneshot
ExecStart=$BIN
TimeoutStartSec=240
Nice=10
UNITFILE

cat > "$UNIT.timer" <<UNITFILE
[Unit]
Description=Security snapshot for the dashboard, every 5 minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
UNITFILE

systemctl daemon-reload
systemctl start server-watch.service
systemctl enable --now server-watch.timer
python3 -I - "$STATE/status.json" <<'PY'
import json, sys
s = json.load(open(sys.argv[1]))
if s["errors"]:
    sys.exit("snapshot written, but some checks failed: " + "; ".join(s["errors"]))
print(f"working: UFW active={s['ufw']['active']}, {len(s['ufw']['rules'])} rules, "
      f"{len(s['fail2ban']['jails'])} jails, {len(s['ports'])} open ports, {len(s['certificates'])} certificates")
PY
