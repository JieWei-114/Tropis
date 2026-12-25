#!/usr/bin/env bash
# Tests outdated.sh with a helm that answers from here.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp "$here/outdated.sh" "$work/"
cat >"$work/Chart.yaml" <<'YAML'
version: 0.0.0
dependencies:
  - name: current
    version: 1.2.0
    repository: https://charts.test
  - name: old
    version: 1.9.0
    repository: https://charts.test
YAML
mkdir "$work/bin"
cat >"$work/bin/helm" <<'SH'
#!/usr/bin/env bash
[[ "$*" == "show chart $3 --repo https://charts.test" ]] || exit 2
[[ "$3" != "${DOWN:-}" ]] || { echo "403 Forbidden" >&2; exit 1; }
case $3 in current) v=1.2.0 ;; old) v=1.10.0 ;; esac
printf 'dependencies:\n- name: other\n  version: 9.9.9\nname: %s\nversion: %s\n' "$3" "$v"
SH
chmod +x "$work/bin/helm"
export PATH="$work/bin:$PATH"

[[ "$(bash "$work/outdated.sh")" == "- old: 1.9.0 → 1.10.0" ]] || { echo "the older chart, and it alone, is listed" >&2; exit 1; }
# The last chart answers, the first does not: still a failure.
if DOWN=current bash "$work/outdated.sh" >/dev/null 2>&1; then
  echo "a chart nobody could look up passed" >&2
  exit 1
fi
echo ok
