#!/bin/sh
# Creates an environment's Pulsar namespace and lets each role do what
# access.txt says, and no more. Run it again after a change to that file.
#
#   infra/pulsar/setup.sh tropis/prod
#
# PULSAR_ADMIN: how to call pulsar-admin as a superuser (by default the
# `pulsar-admin` on the PATH, with its client.conf). CLUSTERS: the clusters the
# tenant may use (by default all there are). The broker's own settings, and the
# tokens: docs/deployment.md#pulsar-access.
set -eu
namespace=${1:?usage: setup.sh <tenant>/<namespace>}
tenant=${namespace%/*}
admin=${PULSAR_ADMIN:-pulsar-admin}
access=$(dirname "$0")/access.txt

# Environments may share a cluster, so a role is named after its own:
# tropis-prod-worker.
name="$tenant-${namespace#*/}"

# $admin is a command and its arguments; pulsar-admin must not eat our stdin.
# shellcheck disable=SC2086
pulsar() { $admin "$@" </dev/null; }

if ! pulsar tenants list | tr -d '"' | grep -qx "$tenant"; then
  clusters=${CLUSTERS:-$(pulsar clusters list | tr -d '"' | paste -sd, -)}
  pulsar tenants create "$tenant" --allowed-clusters "$clusters"
fi
if ! pulsar namespaces list "$tenant" | tr -d '"' | grep -qx "$namespace"; then
  pulsar namespaces create "$namespace"
fi
# Acknowledged messages are kept 3 days for a replay or a new consumer. An
# unacknowledged backlog is capped, and at the cap producers wait (the outbox
# holds the events) instead of the broker dropping them. Starting values: size
# them to the traffic, the retention above the quota (Pulsar refuses it otherwise).
pulsar namespaces set-retention "$namespace" --time 3d --size 25G
pulsar namespaces set-backlog-quota "$namespace" --limit 20G --policy producer_request_hold
# A right belongs to a topic that exists, and must not go with one that was
# idle for a while.
pulsar namespaces set-inactive-topic-policies "$namespace" --disable-delete-while-inactive \
  --max-inactive-duration 1d --delete-mode delete_when_no_subscriptions
topics=$(pulsar topics list "$namespace" | tr -d '"')

grants=$(sed -e 's/#.*//' -e '/^[[:space:]]*$/d' "$access")
for topic in $(echo "$grants" | awk '{print $1}' | sort -u); do
  full="persistent://$namespace/$topic"
  wanted=$(echo "$grants" | awk -v t="$topic" '$1 == t {print $2, $3}')
  echo "$topics" | grep -qx "$full" || pulsar topics create "$full"
  echo "$wanted" | while read -r role actions; do
    pulsar topics grant-permission "$full" --role "$name-$role" --actions "$actions"
    echo "$topic: $name-$role may $actions"
  done
  # Not piped from pulsar-admin: sh would not notice that it failed, and
  # nothing would be revoked.
  permissions=$(pulsar topics permissions "$full")
  echo "$permissions" | sed -n 's/^ *"\([^"]*\)" *:.*/\1/p' |
    while read -r role; do
      case "$role" in "$name"-*) ;; *) continue ;; esac
      echo "$wanted" | grep -q "^${role#"$name-"} " && continue
      pulsar topics revoke-permission "$full" --role "$role"
      echo "$topic: $role may nothing any more"
    done
done
