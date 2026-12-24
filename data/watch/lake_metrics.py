"""How the lake is doing, for Prometheus (infra/prometheus/alerts-data.yml).

Fresh data is what a data platform's uptime is: every part can be up while no
row arrives. So this asks the ends of the line, not the parts between them:
how far the lake is behind the stores it copies, when gold was last built, and
how close Debezium's place is to falling out of MongoDB's oplog.

    lake_metrics.py          serves /metrics on :9465, asking every minute
    lake_metrics.py --once   prints them and ends

A source that does not answer takes away its own numbers only, and says so in
`lake_source_up`.
"""

import base64
import datetime as dt
import http.server
import logging
import os
import sys
import threading
import time

import requests
import trino.dbapi
from pymongo import MongoClient

log = logging.getLogger("lake_metrics")
EVERY_S = int(os.environ.get("LAKE_METRICS_EVERY_S", "60"))
LIMIT_S = 20
# Under this a file costs more to open than to read.
SMALL_FILE = 8 * 1024 * 1024
# How far back the newest row is looked for: the whole history would be read
# each time otherwise.
WEEK = "(current_timestamp - INTERVAL '7' DAY)"
BRONZE = ("tracking_events", "domain_events")

HELP = {
    "lake_source_up": "Whether the source answered the last time",
    "lake_behind_seconds": "How much newer the newest row is where it comes from than in the lake",
    "lake_table_built_timestamp_seconds": "When a gold table was last written",
    "lake_table_files": "Data files of a table's current version",
    "lake_table_small_files": "Those under 8 MB",
    "lake_cdc_running": "Whether Debezium's outbox connector and its task run",
    "lake_cdc_position_timestamp_seconds": "The point in MongoDB's oplog Debezium has read to",
    "lake_oplog_oldest_timestamp_seconds": "The oldest entry MongoDB still has",
    "lake_oplog_newest_timestamp_seconds": "The newest one",
    "lake_run_failed": "Whether a schedule's last finished run failed",
}


def sql(query):
    connection = trino.dbapi.connect(
        host=os.environ["TRINO_HOST"], port=int(os.environ["TRINO_PORT"]), user="watch", request_timeout=LIMIT_S
    )
    try:
        cursor = connection.cursor()
        cursor.execute(query)
        return cursor.fetchall()
    finally:
        connection.close()


def seconds(value):
    return value.timestamp() if value else None


def behind(source, lake):
    """Seconds the lake is behind; a source with nothing newer, or nothing at
    all, is not a lake that is late."""
    if source is None:
        return 0
    return max(0, source - (lake if lake is not None else 0))


def tables():
    for table in BRONZE:
        files, small = sql(
            f'SELECT count(*), count_if(file_size_in_bytes < {SMALL_FILE}) FROM lake.bronze."{table}$files"'
        )[0]
        yield "lake_table_files", {"table": table}, files
        yield "lake_table_small_files", {"table": table}, small

    # dbt builds a table under another name first.
    for (table,) in sql(
        """SELECT table_name FROM lake.information_schema.tables
           WHERE table_schema = 'gold' AND table_name NOT LIKE '%dbt_tmp'"""
    ):
        (built,) = sql(f'SELECT max(committed_at) FROM lake.gold."{table}$snapshots"')[0]
        if built:
            yield "lake_table_built_timestamp_seconds", {"table": table}, seconds(built)

    # By the browser's clock, the only one ClickHouse has; one that is ahead
    # would say "new" for as long, so nothing from the future counts.
    ((lake, source),) = sql(
        f"""SELECT (SELECT max(event_time) FROM lake.bronze.tracking_events
                    WHERE received_at > {WEEK} AND event_time <= current_timestamp),
                   (SELECT max(timestamp) FROM clickhouse.logs.user_behavior_v2
                    WHERE timestamp > CAST({WEEK} AT TIME ZONE 'UTC' AS timestamp(3))
                      AND timestamp <= CAST(current_timestamp AT TIME ZONE 'UTC' AS timestamp(3)))"""
    )
    if source is not None and source.tzinfo is None:
        source = source.replace(tzinfo=dt.timezone.utc)
    yield "lake_behind_seconds", {"table": "tracking_events"}, behind(seconds(source), seconds(lake))


def resume_token_seconds(token):
    """The oplog time in a change stream's resume token: Debezium stores the
    token as BSON in base64, and MongoDB begins its hex `_data` with a type
    byte (0x82, a timestamp) and the seconds."""
    raw = base64.b64decode(token)
    data = raw[raw.index(b"_data\x00") + 6 + 4 :].split(b"\x00", 1)[0].decode()
    if not data.startswith("82"):
        raise ValueError("a resume token that does not begin with a timestamp")
    return int(data[2:10], 16)


def connector():
    url = os.environ["CONNECT_URL"] + "/connectors/outbox"
    status = requests.get(url + "/status", timeout=LIMIT_S)
    status.raise_for_status()
    states = [status.json()["connector"]["state"], *(t["state"] for t in status.json()["tasks"])]
    yield "lake_cdc_running", {}, int(len(states) > 1 and set(states) == {"RUNNING"})
    offsets = requests.get(url + "/offsets", timeout=LIMIT_S)
    offsets.raise_for_status()
    for entry in offsets.json()["offsets"]:
        if token := entry["offset"].get("resume_token"):
            yield "lake_cdc_position_timestamp_seconds", {}, resume_token_seconds(token)


def mongodb():
    with MongoClient(os.environ["WATCH_MONGODB_URI"], serverSelectionTimeoutMS=LIMIT_S * 1000) as client:
        oplog = client.local["oplog.rs"]
        for name, order in (("oldest", 1), ("newest", -1)):
            entry = oplog.find_one(sort=[("$natural", order)], projection={"ts": 1})
            yield f"lake_oplog_{name}_timestamp_seconds", {}, entry["ts"].time

        newest = client.tropis.outbox.find_one(sort=[("_id", -1)], projection={"event.time": 1})
    try:
        ((lake,),) = sql(f"SELECT max(event_time) FROM lake.bronze.domain_events WHERE event_time > {WEEK}")
    except Exception as error:  # noqa: BLE001 Trino's own source says that it is down, not MongoDB's
        log.warning("event=lake.behind-unknown table=domain_events error=%s: %s", type(error).__name__, error)
        return
    source = newest["event"]["time"].replace(tzinfo=dt.timezone.utc) if newest else None
    if source and time.time() - seconds(source) > 7 * 86400:
        source = None
    yield "lake_behind_seconds", {"table": "domain_events"}, behind(seconds(source), seconds(lake))


def schedules():
    url = os.environ["AIRFLOW_URL"]
    token = requests.get(url + "/auth/token", timeout=LIMIT_S)
    token.raise_for_status()
    runs = requests.get(
        url + "/api/v2/dags/~/dagRuns",
        params={"order_by": "-run_after", "limit": 100, "state": ["success", "failed"]},
        headers={"Authorization": "Bearer " + token.json()["access_token"]},
        timeout=LIMIT_S,
    )
    runs.raise_for_status()
    seen = set()
    for run in runs.json()["dag_runs"]:
        if run["dag_id"] not in seen:
            seen.add(run["dag_id"])
            yield "lake_run_failed", {"dag": run["dag_id"]}, int(run["state"] == "failed")


SOURCES = {"trino": tables, "debezium": connector, "mongodb": mongodb, "airflow": schedules}


def collect(sources=None):
    samples = []
    for name, ask in (sources or SOURCES).items():
        found = []
        try:
            for sample in ask():
                found.append(sample)
            up = 1
        except Exception as error:  # noqa: BLE001 whatever it is, the others still count
            log.warning("event=lake.source-failed source=%s error=%s: %s", name, type(error).__name__, error)
            up = 0
        samples += [*found, ("lake_source_up", {"source": name}, up)]
    return render(samples)


def render(samples):
    lines = []
    for metric, text in HELP.items():
        mine = [(labels, value) for name, labels, value in samples if name == metric]
        if mine:
            lines += [f"# HELP {metric} {text}", f"# TYPE {metric} gauge"]
            for labels, value in mine:
                inside = ",".join(f'{key}="{label}"' for key, label in labels.items())
                lines.append(f"{metric}{{{inside}}} {value}" if inside else f"{metric} {value}")
    return "\n".join(lines) + "\n"


class Watch(http.server.BaseHTTPRequestHandler):
    page = ""
    asked = 0.0

    def do_GET(self):  # noqa: N802 the name http.server wants
        # Numbers nobody refreshes would look like a lake that is fine.
        alive = time.time() - Watch.asked < EVERY_S + 8 * LIMIT_S
        body = Watch.page.encode() if alive else b"no new numbers\n"
        self.send_response(200 if alive else 503)
        self.send_header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        """Not a line for each scrape."""


def refresh():
    while True:
        Watch.page = collect()
        Watch.asked = time.time()
        time.sleep(EVERY_S)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    if "--once" in sys.argv:
        print(collect(), end="")
    else:
        threading.Thread(target=refresh, daemon=True).start()
        http.server.ThreadingHTTPServer(("", 9465), Watch).serve_forever()
