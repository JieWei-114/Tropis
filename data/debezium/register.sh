#!/bin/sh
# Registers the outbox connector with Kafka Connect. Run again after a change
# of outbox.json; a rerun with the same file changes nothing.
#
# outbox.json, and why it is so:
# - Whole outbox rows, not Debezium's outbox event router: the router turns
#   each payload into a schema and stops the connector at the first event
#   shaped unlike the one before it.
# - field.exclude.list takes personal data off before a row leaves MongoDB, so
#   Kafka never stores it. OutboxRowsTest fails when an event contract gets a
#   field that is neither listed there nor said to be fine.
# - Only inserts: the relay's own updates of a row are no events.
# - The heartbeat moves the stored position on while the outbox is quiet; a
#   position older than MongoDB's oplog could not be resumed.
set -eu

registry() { curl -sS --fail-with-body -H 'Content-Type: application/json' "$@"; }

# A schema that old readers could not read is refused, not published.
rules="$SCHEMA_REGISTRY_URL/apis/registry/v3/admin/rules"
if ! curl -sf -o /dev/null "$rules/COMPATIBILITY"; then
  registry -X POST "$rules" -d '{"ruleType":"COMPATIBILITY","config":"BACKWARD"}'
fi

registry -o /dev/null -X PUT "$CONNECT_URL/connectors/outbox/config" -d @/debezium/outbox.json

i=0
until curl -s "$CONNECT_URL/connectors/outbox/status" | grep -q '"tasks":\[{[^}]*"state":"RUNNING"'; do
  i=$((i + 1))
  if [ "$i" -gt 30 ]; then
    echo "the outbox connector does not run:" >&2
    curl -s "$CONNECT_URL/connectors/outbox/status" >&2
    exit 1
  fi
  sleep 1
done
echo "outbox connector running"
