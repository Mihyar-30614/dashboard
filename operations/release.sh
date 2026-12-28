#!/usr/bin/env bash
# Deploy a committed checkout on the existing single-process dashboard host.
set -euo pipefail
cd "$(dirname "$0")/.."
state=operations/.state
mkdir -p "$state"
exec 9>"$state/release.lock"
flock -n 9 || { echo 'Another deployment is running' >&2; exit 1; }
if [[ -n $(git status --porcelain) ]]; then
  echo 'Commit or set aside working tree changes before deployment' >&2
  exit 1
fi
target=$(git rev-parse HEAD)
if [[ -s $state/live-commit && $# == 0 ]]; then
  previous=$(cat "$state/live-commit")
elif [[ $# == 2 && $1 == --previous ]]; then
  previous=$2
else
  echo 'Specify --previous <live commit> for the first deployment' >&2
  exit 1
fi
previous=$(git rev-parse --verify --end-of-options "$previous^{commit}")
git diff --quiet "$previous" "$target" -- package-lock.json || {
  echo 'Dependency changes require a separate release with matching dependencies' >&2
  exit 1
}
[[ -s web-prod/index.html && -f server/start.js ]]
npm run config:check
npm run build
[[ -s web/dist/index.html ]]
node --check server/index.js
node --check server/start.js
node operations/probe.cjs web-prod
# Additive only. The old API can still use raw samples during rollback.
npm run history:migrate

# Prepare the rollback runtime before touching the live bundle. Its own
# configuration comes from the previous revision. Shared state stays in place.
mkdir -p "$state/releases"
slot=$(mktemp -d "$PWD/$state/releases/runtime.XXXXXXXX")
git archive "$previous" server operations dashboards config servers package.json | tar -x -C "$slot"
ln -s "$PWD/$state" "$slot/operations/.state"
for name in .env node_modules server/node_modules backups logs; do
  ln -s "$PWD/$name" "$slot/$name"
done
cp -a web-prod "$slot/web-prod"
echo "$previous" > "$state/live-commit"
rollback() {
  trap - EXIT INT TERM HUP
  echo 'Deployment failed. Restoring previous release.' >&2
  ln -sfnT "$slot" "$state/rollback"
  rsync -ac --delete-delay --delay-updates "$slot/web-prod/" web-prod/
  pm2 restart dashboard 9>&-
  node operations/probe.cjs web-prod
  echo "Restored $previous" >&2
  exit 1
}
trap rollback EXIT
trap 'exit 1' INT TERM HUP
rsync -ac --delete-delay --delay-updates web/dist/ web-prod/
if [[ -L $state/rollback ]]; then unlink "$state/rollback"; fi
pm2 restart dashboard 9>&-
node operations/probe.cjs web/dist
echo "$target" > "$state/live-commit.tmp"
mv "$state/live-commit.tmp" "$state/live-commit"
trap - EXIT INT TERM HUP
for old in "$PWD/$state/releases"/runtime.????????; do
  if [[ -d $old && $old != "$slot" && -L $old/operations/.state ]]; then rm -r -- "$old"; fi
done
echo "Deployed $target"
