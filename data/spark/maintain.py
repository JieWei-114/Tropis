"""Nightly upkeep of the lake: forget who asked to be forgotten, drop what is
past its retention, and join the small files streaming leaves behind.

A delete in Iceberg writes a new snapshot; the old files stay, readable with
FOR VERSION AS OF, until the snapshots naming them expire. So when a person was
erased, every older snapshot goes at once; otherwise a week of history stays to
look back at or roll back to. That a table owes this is written on the table
itself (ERASING): the run that deleted may die before it gets there.
"""

import time
import uuid
from datetime import datetime, timedelta, timezone

from pyspark.errors import PySparkException

from lake import ERASED, RETENTION, clickhouse, session

HISTORY = timedelta(days=7)
# Files no snapshot names. Not younger ones: a running job's next commit may.
ORPHAN_AGE = timedelta(days=3)
ATTEMPTS = 6
ERASING = "tropis.erasing"
# What a Flink job writes on its snapshots, to know what it committed last.
FLINKS_PLACE = ("flink.job-id", "flink.operator-id", "flink.max-committed-checkpoint-id")

# What user_behavior_v2 takes for an id, and rebuild_clickhouse.py puts there.
UUID = "t.event_id RLIKE '^[0-9a-fA-F-]{36}$'"
# The rows rebuild_clickhouse.py may have put back into ClickHouse, by the name
# they have there. They came back without a user, so the application's own
# erasure does not find them.
PUT_BACK = {
    "lake.silver.tracking_events": ("logs.user_behavior_v2", "t.event_id", UUID),
    "lake.silver.domain_events": (
        "logs.analytics_events_v2",
        "get_json_object(t.data, '$.eventId')",
        "t.event_type = 'analytics.event.recorded'",
    ),
}


def tables(spark) -> dict[str, tuple[str, str]]:
    """Those that are there: silver begins with dbt's first run."""
    return {table: rule for table, rule in RETENTION.items() if spark.catalog.tableExists(table)}


def erase(spark) -> dict[str, int]:
    """Deletes the rows of erased people; returns how many per table.

    The event that says a person was erased stays, as a pseudonym and a date:
    rows of theirs that arrive later are found by it.
    """
    spark.sql(f"""
        SELECT DISTINCT tenant_id, person FROM lake.bronze.domain_events
        WHERE event_type = '{ERASED}' AND person IS NOT NULL
    """).createOrReplaceTempView("erased")
    # The browser's id is dropped at sign-out, so what it did signed out just
    # before was the same person (as in ClickHouse, TrackingRepository).
    kept = tables(spark)
    everywhere = " UNION ALL ".join(
        f"SELECT tenant_id, person, anonymous_id FROM {t}" for t in kept if t.endswith("tracking_events")
    )
    spark.sql(f"""
        SELECT DISTINCT t.tenant_id, t.anonymous_id FROM ({everywhere}) t
        JOIN erased e ON e.tenant_id = t.tenant_id AND e.person = t.person
        WHERE t.anonymous_id <> ''
    """).localCheckpoint().createOrReplaceTempView("erased_devices")

    deleted = {}
    for table in kept:
        theirs = "EXISTS (SELECT 1 FROM erased e WHERE e.tenant_id = t.tenant_id AND e.person = t.person)"
        if table.endswith("tracking_events"):
            theirs += """ OR (t.person IS NULL AND EXISTS (SELECT 1 FROM erased_devices d
                          WHERE d.tenant_id = t.tenant_id AND d.anonymous_id = t.anonymous_id))"""
        else:
            theirs = f"t.event_type <> '{ERASED}' AND {theirs}"
        # There first: once the lake has forgotten the rows, nobody knows their ids.
        if table in PUT_BACK:
            erase_from_clickhouse(spark, table, theirs)
        deleted[table] = delete(spark, table, theirs, erasing=True)
        if table.endswith("domain_events"):
            # Whom they invited stays; that it was them does not.
            invited = """get_json_object(t.data, '$.invitedBy') IN (SELECT person FROM erased)"""
            found = spark.sql(f"SELECT count(*) FROM {table} t WHERE {invited}").first()[0]
            if found:
                owe_history(spark, table)
                commit(spark, f"""
                    UPDATE {table} t
                    SET data = replace(data, get_json_object(data, '$.invitedBy'), 'erased') WHERE {invited}""")
            deleted[table] += found
    return deleted


def erase_from_clickhouse(spark, table: str, theirs: str) -> None:
    there, event_id, which = PUT_BACK[table]
    rows = spark.sql(f"""
        SELECT t.tenant_id, collect_list({event_id}) AS ids FROM {table} t
        WHERE ({theirs}) AND {which} GROUP BY t.tenant_id""").collect()
    for tenant, ids in rows:
        for start in range(0, len(ids), 2000):  # ClickHouse reads a statement of up to 256 KB
            listed = ",".join(quoted(i) for i in ids[start : start + 2000])
            clickhouse(spark, "SELECT 1 AS done", first=f"""
                ALTER TABLE {there} DELETE WHERE tenant_id = {quoted(tenant)} AND event_id IN ({listed})
                SETTINGS mutations_sync = 2""").collect()


def quoted(text: str) -> str:
    """As ClickHouse reads it: both the tenant and an event's id came from outside."""
    return "'" + text.replace("\\", "\\\\").replace("'", "\\'") + "'"


def owe_history(spark, table: str) -> None:
    spark.sql(f"ALTER TABLE {table} SET TBLPROPERTIES ('{ERASING}' = '{uuid.uuid4()}')")


def owed_history(spark, table: str) -> str | None:
    return {p.key: p.value for p in spark.sql(f"SHOW TBLPROPERTIES {table}").collect()}.get(ERASING)


def keep_flinks_place(spark, table: str, before: str) -> None:
    """Passes on what a Flink job reads from its last snapshot, before that expires.

    A job that starts again looks there for the last checkpoint it committed.
    Finding none, it commits that checkpoint once more, from files it deleted
    after the first time, and never gets past it. So a snapshot without rows
    takes the answer over.
    """
    flinks = f"""
        SELECT snapshot_id, committed_at < TIMESTAMP '{before}' AS expires, summary FROM {table}.snapshots
        WHERE summary['{FLINKS_PLACE[-1]}'] IS NOT NULL ORDER BY committed_at DESC LIMIT 2"""
    last = spark.sql(flinks).first()
    while last and last.expires:
        conf = {f"spark.sql.iceberg.snapshot-property.{key}": last.summary[key] for key in FLINKS_PLACE}
        for key, value in conf.items():
            spark.conf.set(key, value)
        spark.sql(f"INSERT INTO {table} SELECT * FROM {table} WHERE false")
        for key in conf:
            spark.conf.unset(key)
        # Flink may have committed in between, and the older answer lies on top.
        ours, *below = spark.sql(flinks).collect()
        passed = ours.summary.get("engine-name") != "spark" or not below or below[0].snapshot_id == last.snapshot_id
        last = None if passed else below[0]


def commit(spark, statement: str):
    """Runs a statement, again when another writer changed its table meanwhile:
    Flink commits every minute, dbt each hour. Iceberg then refuses the commit
    and changes nothing.
    """
    for attempt in range(1, ATTEMPTS + 1):
        try:
            return spark.sql(statement)
        except PySparkException as e:
            conflict = "ValidationException" in str(e) or "CommitFailedException" in str(e)
            if not conflict or attempt == ATTEMPTS:
                raise
            print(f"event=lake.commit-conflict attempt={attempt} statement={' '.join(statement.split())[:60]!r}")
            time.sleep(attempt * 2)


def delete(spark, table: str, condition: str, erasing: bool = False) -> int:
    # Counted first: a delete that finds nothing would still commit a snapshot.
    found = spark.sql(f"SELECT count(*) FROM {table} t WHERE {condition}").first()[0]
    if found:
        if erasing:
            owe_history(spark, table)
        commit(spark, f"DELETE FROM {table} t WHERE {condition}")
    return found


def newest(spark, table: str) -> datetime:
    millis = spark.sql(f"SELECT unix_millis(max(committed_at)) FROM {table}.snapshots").first()[0]
    return datetime.fromtimestamp(millis / 1000, timezone.utc)


def main() -> None:
    spark = session("lake-maintain")
    now = datetime.now(timezone.utc)
    for table in tables(spark):
        # Rows that arrive during a delete are none of its business; by default
        # each one would make it fail. The next night sees them.
        spark.sql(f"""ALTER TABLE {table} SET TBLPROPERTIES (
            'write.delete.isolation-level' = 'snapshot', 'write.update.isolation-level' = 'snapshot')""")
    erased = erase(spark)
    for table, (column, keep) in tables(spark).items():
        expired = delete(spark, table, f"t.{column} < current_timestamp() - INTERVAL {keep}")
        name = table.removeprefix("lake.")
        # Deletes rewrote whole files (copy-on-write); this joins the rest.
        files = commit(spark, f"CALL lake.system.rewrite_data_files(table => '{name}')").first()
        owed = owed_history(spark, table)
        if owed:
            # The manifest that says a file was deleted still holds the file's
            # lowest and highest `person`; a new one lists only what is there.
            commit(spark, f"CALL lake.system.rewrite_manifests(table => '{name}')")
        # What others commit from here on names nobody who was erased.
        before = f"{newest(spark, table) if owed else now - HISTORY:%Y-%m-%d %H:%M:%S.%f} UTC"
        keep_flinks_place(spark, table, before)
        commit(spark, f"""
            CALL lake.system.expire_snapshots(
                table => '{name}', older_than => TIMESTAMP '{before}', retain_last => 1)""")
        # Another erasure may have begun meanwhile (rebuild_clickhouse.py): still owed.
        if owed and owed_history(spark, table) == owed:
            spark.sql(f"ALTER TABLE {table} UNSET TBLPROPERTIES ('{ERASING}')")
        spark.sql(f"""
            CALL lake.system.remove_orphan_files(
                table => '{name}', older_than => TIMESTAMP '{now - ORPHAN_AGE:%Y-%m-%d %H:%M:%S} UTC',
                prefix_listing => true)""")  # through Iceberg's own S3 client; there is no Hadoop one here
        print(
            f"event=lake.maintained table={name} erased_rows={erased[table]} expired_rows={expired}"
            f" files_joined={files['rewritten_data_files_count']} into={files['added_data_files_count']}"
        )


if __name__ == "__main__":
    main()
