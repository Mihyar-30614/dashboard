#!/usr/bin/python3 -I
"""Writes the root-only security state the dashboard's Server board shows.

Read-only: it runs status commands and writes one JSON file, so the web app
never needs root. Installed and scheduled by scripts/setup-server-watch.sh.
"""
import datetime
import glob
import grp
import json
import os
import re
import subprocess
import sys
import tempfile
import time

OUT = "/var/lib/server-watch/status.json"
UPDATES_EVERY = 6 * 3600
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}


def run(*cmd, timeout=60):
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=ENV)
    return r.returncode, r.stdout, r.stderr


def active(unit):
    for attempt in range(3):
        if run("systemctl", "is-active", "--quiet", unit)[0] == 0:
            return True
        # A restart in progress is not an outage.
        if attempt < 2:
            time.sleep(5)
    return False


def parse_ufw(text):
    rules = []
    for line in text.splitlines():
        body, _, comment = line.partition("#")
        cols = re.split(r"\s{2,}", body.strip())
        if len(cols) == 3 and re.match(r"(ALLOW|DENY|REJECT|LIMIT)\b", cols[1]):
            if "Fail2Ban" in comment:
                continue
            rules.append({"to": cols[0], "action": cols[1], "from": cols[2], "comment": comment.strip()})
    default = re.search(r"^Default: (\w+) \(incoming\)", text, re.M)
    return {
        "active": bool(re.search(r"^Status: active", text, re.M)),
        "default_incoming": default.group(1) if default else None,
        "rules": rules,
    }


def fail2ban():
    jails = []
    code, out, _ = run("fail2ban-client", "status")
    names = re.search(r"Jail list:\s*(.*)", out)
    for name in re.split(r",\s*", names.group(1).strip()) if code == 0 and names else []:
        if not name:
            continue
        _, s, _ = run("fail2ban-client", "status", name)
        banned = re.search(r"Banned IP list:[ \t]*(.*)", s)
        jails.append({"name": name, "banned": banned.group(1).split() if banned else []})
    return {"active": active("fail2ban"), "jails": jails}


def parse_ports(text):
    ports = {}
    for line in text.splitlines():
        cols = line.split()
        if len(cols) < 4:
            continue
        addr, _, port = cols[3].rpartition(":")
        addr = addr.strip("[]").split("%")[0]
        if addr.startswith("127.") or addr in ("::1", "::ffff:127.0.0.1"):
            continue
        proc = re.search(r'\(\("([^"]+)"', line)
        p = ports.setdefault(int(port), {"port": int(port), "process": None, "addresses": []})
        p["process"] = p["process"] or (proc.group(1) if proc else None)
        if addr not in p["addresses"]:
            p["addresses"].append(addr)
    return sorted(ports.values(), key=lambda p: p["port"])


def certificates():
    certs = []
    for path in sorted(glob.glob("/etc/letsencrypt/live/*/cert.pem")):
        _, out, _ = run("openssl", "x509", "-noout", "-enddate", "-in", path)
        m = re.search(r"notAfter=(.*)", out)
        if m:
            end = datetime.datetime.strptime(m.group(1).strip(), "%b %d %H:%M:%S %Y %Z")
            certs.append({"name": path.split("/")[-2], "expires": end.isoformat() + "Z"})
    return certs


def ssh_settings():
    _, out, _ = run("sshd", "-T")
    conf = dict(line.split(" ", 1) for line in out.splitlines() if " " in line)
    return {
        "password": conf.get("passwordauthentication"),
        "root": conf.get("permitrootlogin"),
    }


def updates(previous):
    if previous and time.time() - previous.get("checked", 0) < UPDATES_EVERY:
        return previous
    # Prints "<all>;<security>" on stderr.
    _, _, err = run("/usr/lib/update-notifier/apt-check", timeout=180)
    m = re.search(r"(\d+);(\d+)", err)
    if not m:
        raise RuntimeError("apt-check gave no counts")
    return {"all": int(m.group(1)), "security": int(m.group(2)), "checked": int(time.time())}


def main():
    try:
        with open(OUT) as f:
            previous = json.load(f)
    except (OSError, ValueError):
        previous = {}
    state = {"errors": []}
    sections = {
        "ufw": lambda: parse_ufw(run("ufw", "status", "verbose")[1]),
        "fail2ban": fail2ban,
        "ports": lambda: parse_ports(run("ss", "-tlnpH")[1]),
        "certificates": certificates,
        "ssh": ssh_settings,
        "updates": lambda: updates(previous.get("updates")),
        "reboot_required": lambda: os.path.exists("/run/reboot-required"),
    }
    for name, collect in sections.items():
        try:
            state[name] = collect()
        except Exception as e:  # one failed command must not hide the rest
            state[name] = None
            state["errors"].append(f"{name}: {e}")
    state["generated_at"] = datetime.datetime.now(datetime.timezone.utc).isoformat()

    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(OUT))
    with os.fdopen(fd, "w") as f:
        json.dump(state, f)
    os.chown(tmp, 0, grp.getgrnam("adm").gr_gid)
    os.chmod(tmp, 0o640)
    os.replace(tmp, OUT)


if __name__ == "__main__":
    sys.exit(main())
