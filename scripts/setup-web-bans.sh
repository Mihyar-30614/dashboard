#!/usr/bin/env bash
# Makes fail2ban's web bans work behind the Cloudflare tunnel by enforcing them
# in nginx (config/fail2ban/action.d/nginx-deny.conf). Idempotent; proves a ban
# blocks a test IP, and puts everything back if any step fails.
#   sudo bash scripts/setup-web-bans.sh
#   sudo bash scripts/setup-web-bans.sh --remove
set -euo pipefail

[[ $EUID -eq 0 ]] || { echo "run with sudo" >&2; exit 1; }

HERE="$(cd "$(dirname "$0")/.." && pwd)"
ACTION=/etc/fail2ban/action.d/nginx-deny.conf
JAILS=/etc/fail2ban/jail.d/zz-nginx-deny.local
INCLUDE=/etc/nginx/conf.d/fail2ban-bans.conf
BANS=/etc/nginx/fail2ban
TEST_IP=203.0.113.7 # reserved for documentation, never a real visitor
TEST_HOST=dashboard.mihyarmas.com

remove() {
  # Jails first: restarting runs the old action's stop step, which needs its files.
  rm -f "$JAILS"
  systemctl restart fail2ban
  rm -f "$ACTION" "$INCLUDE"
  rm -rf "$BANS"
  nginx -t -q && systemctl reload nginx
}

if [[ "${1:-}" == "--remove" ]]; then
  remove
  echo "removed; web bans are firewall-only again"
  exit 0
fi

rollback() {
  trap - ERR
  echo "failed; removing the nginx ban setup" >&2
  remove
  exit 1
}

wait_for_fail2ban() {
  for _ in {1..30}; do
    fail2ban-client status nginx-404 >/dev/null 2>&1 && return 0
    sleep 1
  done
  echo "fail2ban did not come back" >&2
  return 1
}

# Status nginx gives the test IP, sent the way cloudflared sends a visitor's IP.
test_status() {
  curl -sk -o /dev/null -w '%{http_code}' --max-time 10 \
    --resolve "$TEST_HOST:443:127.0.0.1" -H "CF-Connecting-IP: $TEST_IP" \
    "https://$TEST_HOST/" || true
}

# expect_blocked yes|no: wait until the test IP is (yes) or is not (no) blocked.
expect_blocked() {
  local want="$1" code
  for _ in {1..15}; do
    code="$(test_status)"
    if [[ "$want" == yes && "$code" == 403 ]]; then return 0; fi
    if [[ "$want" == no && "$code" =~ ^[23] ]]; then return 0; fi
    sleep 1
  done
  echo "test IP: expected blocked=$want, got HTTP $code" >&2
  return 1
}

nginx -t -q
trap rollback ERR

mkdir -p "$BANS"
install -m 644 "$HERE/config/nginx/fail2ban-bans.conf" "$INCLUDE"
install -m 644 "$HERE/config/fail2ban/action.d/nginx-deny.conf" "$ACTION"
install -m 644 "$HERE/config/fail2ban/jail.d/zz-nginx-deny.local" "$JAILS"
nginx -t -q
systemctl reload nginx
fail2ban-client -t
# A restart (not a reload) re-applies current bans through the new action.
systemctl restart fail2ban
wait_for_fail2ban

expect_blocked no
fail2ban-client set nginx-404 banip "$TEST_IP" >/dev/null
expect_blocked yes
fail2ban-client set nginx-404 unbanip "$TEST_IP" >/dev/null
expect_blocked no

trap - ERR
echo "working: a banned test IP got 403, and got through again after unban"
echo "IPs now blocked in nginx: $(cat "$BANS"/*.conf | sort -u | wc -l)"
