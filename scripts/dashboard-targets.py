"""Read provisioning targets from JSON without importing application code as root."""
import json
import re
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1] / "dashboards"
targets = set()
for file in sorted(root.glob("*/config.json")):
    slug = file.parent.name
    if slug.startswith("."):
        continue
    config = json.loads(file.read_text())
    if config.get("enabled", True) is False:
        continue
    if sys.argv[1] == "nginx" and config.get("nginx_site"):
        site = config["nginx_site"]
        if not re.fullmatch(r"[a-z][a-z0-9_-]*", slug) or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]*", site):
            sys.exit(f"Invalid nginx target for {slug}")
        if config.get("nginx_log") != f"/var/log/nginx/{slug}.access.log":
            sys.exit(f"Unexpected nginx_log for {slug}")
        targets.add(f"{site} {slug}")
    if sys.argv[1] == "postgres" and config.get("db"):
        db = config["db"]
        if db.get("host", "localhost") not in ("127.0.0.1", "localhost") or db.get("port", 5432) != 5432:
            continue
        if db.get("user") != "dashboard_reader":
            continue
        if not re.fullmatch(r"[a-z_][a-z0-9_]*", db["database"]):
            sys.exit(f"Invalid database name for {slug}")
        targets.add(db["database"])
for target in sorted(targets):
    print(target)
