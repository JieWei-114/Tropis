#!/usr/bin/env bash
# The observability stack of a cluster (docs/deployment.md#observability-in-kubernetes):
# Prometheus + Alertmanager + kube-state-metrics, Loki, Tempo, Grafana, the
# OpenTelemetry collectors and the datastore exporters, in the `monitoring`
# namespace, at the chart versions pinned in Chart.yaml.
#
#   infra/k8s/monitoring/install.sh              # install or upgrade into the current kube context
#   TEMPLATE=<absolute dir> infra/k8s/monitoring/install.sh   # render every release into <dir> only (CI; needs no cluster)
#
# Secrets it expects in `monitoring` (created from Vault, never in git):
# grafana-admin, alertmanager-slack, loki-s3, mongodb-exporter,
# redis-state-exporter, redis-cache-exporter; and postgres-exporter and
# elasticsearch-exporter where the environment runs those stores: without its
# Secret their exporter is not installed.
set -euo pipefail

cd "$(dirname "$0")"
NS=monitoring
PROMETHEUS_DIR=../../prometheus
DASHBOARDS_DIR=../../grafana/dashboards
TEMPLATE=${TEMPLATE:-}

# release                 chart
RELEASES=(
  "prometheus              prometheus-community/prometheus"
  "loki                    grafana-community/loki"
  "tempo                   grafana-community/tempo"
  "grafana                 grafana-community/grafana"
  "otel-agent              open-telemetry/opentelemetry-collector"
  "otel-sampler            open-telemetry/opentelemetry-collector"
  "otel-gateway            open-telemetry/opentelemetry-collector"
  "mongodb-exporter        prometheus-community/prometheus-mongodb-exporter"
  "redis-state-exporter    prometheus-community/prometheus-redis-exporter"
  "redis-cache-exporter    prometheus-community/prometheus-redis-exporter"
  "postgres-exporter       prometheus-community/prometheus-postgres-exporter"
  "elasticsearch-exporter  prometheus-community/prometheus-elasticsearch-exporter"
  "blackbox-exporter       prometheus-community/prometheus-blackbox-exporter"
  "opencost                opencost/opencost"
)
OPTIONAL=" postgres-exporter elasticsearch-exporter "

helm repo add prometheus-community https://prometheus-community.github.io/helm-charts >/dev/null
# Loki, Tempo and Grafana: the community charts. grafana/loki is maintained
# for Grafana Enterprise Logs only since 2026-03, and grafana/tempo and
# grafana/grafana are deprecated in favour of these.
helm repo add grafana-community https://grafana-community.github.io/helm-charts >/dev/null
helm repo add open-telemetry https://open-telemetry.github.io/opentelemetry-helm-charts >/dev/null
helm repo add opencost https://opencost.github.io/opencost-helm-chart >/dev/null
helm repo update >/dev/null

if [[ -z "$TEMPLATE" ]]; then
  kubectl create namespace "$NS" --dry-run=client -o yaml | kubectl apply -f -
  # The repository's Prometheus config and rules (values/prometheus.yaml reads
  # this ConfigMap instead of the chart's own).
  kubectl -n "$NS" create configmap prometheus-config \
    --from-file=prometheus.yml="$PROMETHEUS_DIR/prometheus-k8s.yml" \
    --from-file=alerts.yml="$PROMETHEUS_DIR/alerts.yml" \
    --from-file=slo.yml="$PROMETHEUS_DIR/slo.yml" \
    --from-file=alerts-k8s.yml="$PROMETHEUS_DIR/alerts-k8s.yml" \
    --from-file=alerts-data.yml="$PROMETHEUS_DIR/alerts-data.yml" \
    --dry-run=client -o yaml | kubectl apply -f -
  # The dashboards of the Compose stack that read Prometheus
  # (values/grafana.yaml). tracking-analytics reads ClickHouse, which this
  # Grafana has no account for.
  kubectl -n "$NS" create configmap grafana-dashboards \
    --from-file="$DASHBOARDS_DIR/backend-overview.json" \
    --from-file="$DASHBOARDS_DIR/data-platform.json" \
    --from-file="$DASHBOARDS_DIR/cost.json" \
    --dry-run=client -o yaml | kubectl apply -f -
  kubectl apply -f browser-otlp.yaml
fi

for line in "${RELEASES[@]}"; do
  read -r name chart <<<"$line"
  version=$(awk -v chart="${chart#*/}" '$2 == "name:" { name = $3 } $1 == "version:" && name == chart { print $2 }' Chart.yaml)
  # Without one, helm would take the newest.
  [[ -n "$version" ]] || { echo "Chart.yaml has no version of $chart" >&2; exit 1; }
  values="values/$name.yaml"
  if [[ -n "$TEMPLATE" ]]; then
    echo "── $name ($chart $version)"
    helm template "$name" "$chart" --version "$version" -n "$NS" -f "$values" >"$TEMPLATE/$name.yaml"
  elif [[ "$OPTIONAL" == *" $name "* ]] && ! kubectl -n "$NS" get secret "$name" >/dev/null 2>&1; then
    echo "── $name: no Secret of that name, so not installed"
  else
    helm upgrade --install "$name" "$chart" --version "$version" -n "$NS" \
      -f "$values" --wait --timeout 10m
  fi
done
