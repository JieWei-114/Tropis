"""Proof that an erased person is gone from the lake: not from the tables only,
but from every file in the bucket, and from what the lake gave back to
ClickHouse. The first run dies half way, as one short of memory does.

Needs the running lake (compose profiles lakehouse and orchestration) and
ClickHouse's own tables (make migrate). It
writes a tenant of its own and removes it again, but runs the real upkeep:
where somebody was erased, that ends the history of the tables.
"""

import os
import subprocess
import sys
import uuid
import zlib
from datetime import date
from pathlib import Path

import pyarrow.fs
import pyarrow.parquet

sys.path.insert(0, str(Path(__file__).parent.parent))
import maintain  # noqa: E402
from lake import RETENTION, clickhouse, person_key, session  # noqa: E402

TENANT = f"erasure-test-{uuid.uuid4().hex[:8]}"
VICTIM, OTHER = (person_key(TENANT, who) for who in ("victim", "other"))
DEVICE, OTHER_DEVICE = uuid.uuid4().hex, uuid.uuid4().hex
VISIT, OTHER_VISIT = str(uuid.uuid4()), str(uuid.uuid4())
RECORDED = "it's-theirs"  # whoever sends an event names it
# A day only the test has rows of, to give back to ClickHouse nothing else.
FAR_DAY, DAY_AFTER = date(2090, 1, 1), date(2090, 1, 2)


def avro_blocks(raw: bytes) -> bytes:
    """An Avro file's rows, unpacked: a manifest keeps each column's bounds."""
    pos = 4

    def number() -> int:
        nonlocal pos
        shift = value = 0
        while True:
            byte = raw[pos]
            pos += 1
            value |= (byte & 0x7F) << shift
            if byte < 0x80:
                return (value >> 1) ^ -(value & 1)
            shift += 7

    def text() -> bytes:
        nonlocal pos
        size = number()
        pos += size
        return raw[pos - size : pos]

    meta = {}
    while count := number():
        if count < 0:
            number()
        for _ in range(abs(count)):
            key = text()
            meta[key] = text()
    pos += 16
    out = []
    while pos < len(raw):
        number()
        block = text()
        out.append(zlib.decompress(block, -15) if meta.get(b"avro.codec") == b"deflate" else block)
        pos += 16
    return b"".join(out)


def files_naming(*secrets: str) -> list[str]:
    s3 = pyarrow.fs.S3FileSystem(
        endpoint_override=os.environ["S3_URL"],
        region=os.environ["AWS_REGION"],
        access_key=os.environ["AWS_ACCESS_KEY_ID"],
        secret_key=os.environ["AWS_SECRET_ACCESS_KEY"],
    )
    # Iceberg cuts a text column's bounds at 16 characters.
    needles = [s[:16].encode() for s in secrets]
    found = []
    for info in s3.get_file_info(pyarrow.fs.FileSelector("lake", recursive=True)):
        if info.type != pyarrow.fs.FileType.File:
            continue
        with s3.open_input_file(info.path) as f:
            raw = f.read()
            if info.path.endswith(".parquet"):
                f.seek(0)
                raw += repr(pyarrow.parquet.read_table(f).to_pydict()).encode()
            elif info.path.endswith(".avro"):
                raw += avro_blocks(raw)
            elif info.path.endswith(".gz.metadata.json"):
                raw = zlib.decompress(raw, 31)
        if any(n in raw for n in needles):
            found.append(info.path)
    return found


def in_clickhouse(spark) -> set[str]:
    return {
        r.id
        for r in clickhouse(spark, f"""
            SELECT toString(event_id) AS id FROM logs.user_behavior_v2 WHERE tenant_id = '{TENANT}'
            UNION ALL SELECT event_id FROM logs.analytics_events_v2 WHERE tenant_id = '{TENANT}'""").collect()
    }


def track(spark, layer: str, person: str | None, device: str, event_id: str = "", at: str = "current_timestamp()") -> None:
    extra = ", current_timestamp()" if layer == "silver" else ""
    spark.sql(f"""
        INSERT INTO lake.{layer}.tracking_events SELECT '{TENANT}', '{event_id or uuid.uuid4()}', 'page.view', '{device}',
        {f"'{person}'" if person else 'NULL'}, 's', '/', '', '', '', '{{}}', {at}, {at}{extra}""")


def happened(spark, layer: str, kind: str, person: str, data: str = "{}", at: str = "current_timestamp()") -> None:
    extra = ", current_timestamp()" if layer == "silver" else ""
    data = data.replace("'", "\\'")
    spark.sql(f"""
        INSERT INTO lake.{layer}.domain_events
        SELECT '{TENANT}', uuid(), '{kind}', '{person}', '{data}', {at}{extra}""")


def main() -> None:
    spark = session("erasure-test")
    try:
        # Arrange: two people, each signed out first and then signed in.
        for layer in ("bronze", "silver"):
            for person, device in ((VICTIM, DEVICE), (OTHER, OTHER_DEVICE)):
                track(spark, layer, None, device)
                track(spark, layer, person, device)
            # A browser two people used: the other one's row must stay.
            track(spark, layer, OTHER, DEVICE + "-shared")
            track(spark, layer, VICTIM, DEVICE + "-shared")
            happened(spark, layer, "identity.user.created", VICTIM)
            happened(spark, layer, "identity.user.created", OTHER, f'{{"invitedBy":"{VICTIM}"}}')
        # ClickHouse lost a visit and a recorded event of each.
        far = f"TIMESTAMP '{FAR_DAY} 10:00:00'"
        for person, visit, recorded in ((VICTIM, VISIT, RECORDED), (OTHER, OTHER_VISIT, "other")):
            track(spark, "silver", person, uuid.uuid4().hex, visit, far)
            happened(spark, "silver", "analytics.event.recorded", person,
                     f'{{"eventId":"{recorded}","eventType":"x","timestamp":3786948000000}}', far)
        # A client of its own, as in Airflow: what it leaves in the server is no
        # longer refreshed, and must not break the writes after it.
        script = Path(__file__).parent.parent / "rebuild_clickhouse.py"
        subprocess.run([sys.executable, script, str(FAR_DAY), str(DAY_AFTER)], check=True)
        assert in_clickhouse(spark) == {VISIT, OTHER_VISIT, RECORDED, "other"}, in_clickhouse(spark)
        assert files_naming(VICTIM, DEVICE), "the search finds nothing even before the erasure"

        # Act
        happened(spark, "bronze", "identity.user.erased", VICTIM)
        maintain.erase(spark)  # and dies: the next run finds no row to delete
        maintain.main()

        # Assert: in the tables,
        for table in RETENTION:
            rows = spark.sql(f"SELECT * FROM {table} WHERE tenant_id = '{TENANT}'").collect()
            theirs = [r for r in rows if VICTIM in str(r)]
            tombstones = 1 if table == "lake.bronze.domain_events" else 0
            assert len(theirs) == tombstones, f"{table}: {theirs}"
            others = [r for r in rows if r.person == OTHER]
            assert len(others) == ("tracking" in table) + 1 + ("silver" in table), f"{table}: the other person lost rows: {others}"
        # and in every file, but for the event that says they were erased.
        left = [f for f in files_naming(VICTIM) if "/domain_events" not in f or "/silver/" in f]
        assert not left, f"still names the person: {left}"
        shared = files_naming(DEVICE)
        assert all("tracking_events" in f for f in shared), shared
        devices = spark.sql(f"""
            SELECT DISTINCT anonymous_id FROM lake.bronze.tracking_events WHERE tenant_id = '{TENANT}'""").collect()
        assert {d.anonymous_id for d in devices} == {OTHER_DEVICE, DEVICE + "-shared"}, devices
        assert in_clickhouse(spark) == {OTHER_VISIT, "other"}, in_clickhouse(spark)
        print("ok: an erased person is in no table, in no file, and not back in ClickHouse")
    finally:
        for table in RETENTION:
            spark.sql(f"DELETE FROM {table} WHERE tenant_id = '{TENANT}'")
        for table in ("logs.user_behavior_v2", "logs.analytics_events_v2", "logs.analytics_minutely_v2_agg"):
            clickhouse(spark, "SELECT 1 AS done", first=f"""
                ALTER TABLE {table} DELETE WHERE tenant_id = '{TENANT}' SETTINGS mutations_sync = 2""").collect()


if __name__ == "__main__":
    main()
