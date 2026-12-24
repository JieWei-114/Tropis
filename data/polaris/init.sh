#!/bin/sh
# Prepares the lake: its bucket, the Polaris catalog over it, one login per
# engine and the bronze namespace. Every step may run again; a rerun changes
# nothing. Compose runs it once Polaris is up (`polaris-init`).
set -eu

api() { # api <method> <path> [json]: prints the status, keeps the body in /tmp/body
  curl -s -o /tmp/body -w '%{http_code}' -X "$1" "$POLARIS_URL$2" \
    -H "Authorization: Bearer $token" -H 'Content-Type: application/json' ${3:+-d "$3"}
}
want() { # want <what> <status> <accepted status>...
  what=$1 got=$2; shift 2
  for ok in "$@"; do [ "$got" = "$ok" ] && return; done
  echo "$what: HTTP $got $(cat /tmp/body)" >&2; exit 1
}

# 409: it exists, and is ours.
want bucket "$(curl -s -o /tmp/body -w '%{http_code}' -X PUT "$S3_URL/$LAKE_BUCKET" \
  --aws-sigv4 "aws:amz:$AWS_REGION:s3" --user "$AWS_ACCESS_KEY_ID:$AWS_SECRET_ACCESS_KEY")" 200 409

token=$(curl -sf "$POLARIS_URL/api/catalog/v1/oauth/tokens" \
  -d grant_type=client_credentials -d scope=PRINCIPAL_ROLE:ALL \
  --data-urlencode "client_id=$POLARIS_ROOT_ID" --data-urlencode "client_secret=$POLARIS_ROOT_SECRET" |
  sed 's/.*"access_token":"\([^"]*\)".*/\1/')

m=/api/management/v1
# drop-with-purge: dropping a table deletes its files too. Without it the
# engines cannot drop one at all, and a dropped table's rows stay in the bucket.
want catalog "$(api POST $m/catalogs "{\"catalog\":{\"name\":\"lake\",\"type\":\"INTERNAL\",
  \"properties\":{\"default-base-location\":\"s3://$LAKE_BUCKET\",
  \"polaris.config.drop-with-purge.enabled\":\"true\"},
  \"storageConfigInfo\":{\"storageType\":\"S3\",\"allowedLocations\":[\"s3://$LAKE_BUCKET\"],
  \"endpoint\":\"$S3_URL\",\"pathStyleAccess\":true,\"region\":\"$AWS_REGION\",\"stsUnavailable\":true}}}")" 201 409

# The engines read and write tables; only root manages the catalog.
want role "$(api POST $m/catalogs/lake/catalog-roles '{"catalogRole":{"name":"engine"}}')" 201 409
want grant "$(api PUT $m/catalogs/lake/catalog-roles/engine/grants \
  '{"grant":{"type":"catalog","privilege":"CATALOG_MANAGE_CONTENT"}}')" 201
want role "$(api POST $m/principal-roles '{"principalRole":{"name":"engine"}}')" 201 409
want assign "$(api PUT $m/principal-roles/engine/catalog-roles/lake '{"catalogRole":{"name":"engine"}}')" 201

login() { # login <name> <secret>
  want "login $1" "$(api POST $m/principals "{\"principal\":{\"name\":\"$1\"}}")" 201 409
  want "secret of $1" "$(api POST "$m/principals/$1/reset" "{\"clientId\":\"$1\",\"clientSecret\":\"$2\"}")" 200
  want "role of $1" "$(api PUT "$m/principals/$1/principal-roles" '{"principalRole":{"name":"engine"}}')" 201
}
login flink "$LAKE_FLINK_SECRET"
login trino "$LAKE_TRINO_SECRET"
login spark "$LAKE_SPARK_SECRET"

want namespace "$(api POST /api/catalog/v1/lake/namespaces '{"namespace":["bronze"]}')" 200 409
echo 'lake ready'
