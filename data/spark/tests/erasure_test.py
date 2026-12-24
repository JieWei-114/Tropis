"""Proof that an erased person is gone from the lake: not from the tables only,
but from every file in the bucket.

Needs the running lake (compose profiles lakehouse and orchestration). It
writes a tenant of its own and removes it again, but runs the real upkeep:
where somebody was erased, that ends the history of the tables.
"""

import os
import sys
import uuid
import zlib
from pathlib import Path

import pyarrow.fs
import pyarrow.parquet

sys.path.insert(0, str(Path(__file__).parent.parent))
import maintain  # noqa: E402
from lake import RETENTION, person_key, session  # noqa: E402

TENANT = f"erasure-test-{uuid.uuid4().hex[:8]}"
VICTIM, OTHER = (person_key(TENANT, who) for who in ("victim", "other"))
DEVICE, OTHER_DEVICE = uuid.uuid4().hex, uuid.uuid4().hex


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


def track(spark, layer: str, person: str | None, device: str) -> None:
    extra = ", current_timestamp()" if layer == "silver" else ""
    spark.sql(f"""
        INSERT INTO lake.{layer}.tracking_events SELECT '{TENANT}', uuid(), 'page.view', '{device}',
        {f"'{person}'" if person else 'NULL'}, 's', '/', '', '', '', '{{}}', current_timestamp(), current_timestamp(){extra}""")


def happened(spark, layer: str, kind: str, person: str, data: str = "{}") -> None:
    extra = ", current_timestamp()" if layer == "silver" else ""
    spark.sql(f"""
        INSERT INTO lake.{layer}.domain_events
        SELECT '{TENANT}', uuid(), '{kind}', '{person}', '{data}', current_timestamp(){extra}""")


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
        assert files_naming(VICTIM, DEVICE), "the search finds nothing even before the erasure"

        # Act
        happened(spark, "bronze", "identity.user.erased", VICTIM)
        maintain.main()

        # Assert: in the tables,
        for table in RETENTION:
            rows = spark.sql(f"SELECT * FROM {table} WHERE tenant_id = '{TENANT}'").collect()
            theirs = [r for r in rows if VICTIM in str(r)]
            tombstones = 1 if table == "lake.bronze.domain_events" else 0
            assert len(theirs) == tombstones, f"{table}: {theirs}"
            others = [r for r in rows if r.person == OTHER]
            assert len(others) == (2 if "tracking" in table else 1), f"{table}: the other person lost rows: {others}"
        # and in every file, but for the event that says they were erased.
        left = [f for f in files_naming(VICTIM) if "/domain_events" not in f or "/silver/" in f]
        assert not left, f"still names the person: {left}"
        shared = files_naming(DEVICE)
        assert all("tracking_events" in f for f in shared), shared
        devices = spark.sql(f"""
            SELECT DISTINCT anonymous_id FROM lake.bronze.tracking_events WHERE tenant_id = '{TENANT}'""").collect()
        assert {d.anonymous_id for d in devices} == {OTHER_DEVICE, DEVICE + "-shared"}, devices
        print("ok: an erased person is in no table and in no file")
    finally:
        for table in RETENTION:
            spark.sql(f"DELETE FROM {table} WHERE tenant_id = '{TENANT}'")


if __name__ == "__main__":
    main()
