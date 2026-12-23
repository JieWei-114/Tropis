JAR          := target/flink-jobs-0.0.1.jar
FLINK        := http://localhost:8081
# The job runs inside the Flink containers, so the addresses below are the
# Compose service names (localhost would be the Flink container itself).
PULSAR_URL   := pulsar://pulsar:6650
PULSAR_ADMIN := http://pulsar:8080
PULSAR_TOPIC := persistent://public/default/analytics-events
CH_JDBC      := jdbc:clickhouse://clickhouse:8123/logs
CH_USER      := default
CH_TABLE     := analytics_events_v2
STREAM_ENV   := local
JOB          ?= PulsarToClickHouseJob
# Every job parameter is required (JobConfig). The ClickHouse password is not
# an argument: the JobManager reads CLICKHOUSE_PASSWORD from its environment.
ARGS         ?= --env $(STREAM_ENV) --pulsar-url $(PULSAR_URL) --pulsar-admin $(PULSAR_ADMIN) --pulsar-topic $(PULSAR_TOPIC) --ch-url $(CH_JDBC) --ch-user $(CH_USER) --ch-table $(CH_TABLE)

.PHONY: build test submit logs

## Build the fat JAR (runs the tests first)
build:
	mvn clean package -q -f pom.xml

## Unit and MiniCluster tests
test:
	mvn verify -q -f pom.xml

## Submit one job (JOB=<class in jobs/>, ARGS=<program args>) to the local Flink cluster; builds first
submit: build
	curl -s -X POST $(FLINK)/jars/upload \
	  -H "Expect:" \
	  -F "jarfile=@$(JAR)" \
	  | python3 -c "import sys,json; print(json.load(sys.stdin)['filename'])" \
	  | xargs -I{} curl -s -X POST \
	      "$(FLINK)/jars/{}/run" \
	      -H "Content-Type: application/json" \
	      -d '{"entryClass":"dev.tropis.flink.jobs.$(JOB)","programArgs":"$(ARGS)"}'

## Tail Flink TaskManager logs
logs:
	docker logs -f tropis_flink_tm
