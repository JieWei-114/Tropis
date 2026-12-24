"""Nightly upkeep of the lake: forget who asked to be forgotten, drop what is
past its retention, and join the small files streaming leaves behind.

A delete in Iceberg writes a new snapshot; the old files stay, readable with
FOR VERSION AS OF, until the snapshots naming them expire. So when a person was
erased, every older snapshot goes at once; otherwise a week of history stays to
look back at or roll back to.
"""

import time
from datetime import datetime, timedelta, timezone

from pyspark.errors import PySparkException

from lake import ERASED, RETENTION, session

HISTORY = timedelta(days=7)
# Files no snapshot names. Not younger ones: a running job's next commit may.
ORPHAN_AGE = timedelta(days=3)
ATTEMPTS = 6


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
        deleted[table] = delete(spark, table, theirs)
        if table.endswith("domain_events"):
            # Whom they invited stays; that it was them does not.
            invited = """get_json_object(t.data, '$.invitedBy') IN (SELECT person FROM erased)"""
            found = spark.sql(f"SELECT count(*) FROM {table} t WHERE {invited}").first()[0]
            if found:
                commit(spark, f"""
                    UPDATE {table} t
                    SET data = replace(data, get_json_object(data, '$.invitedBy'), 'erased') WHERE {invited}""")
            deleted[table] += found
    return deleted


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


def delete(spark, table: str, condition: str) -> int:
    # Counted first: a delete that finds nothing would still commit a snapshot.
    found = spark.sql(f"SELECT count(*) FROM {table} t WHERE {condition}").first()[0]
    if found:
        commit(spark, f"DELETE FROM {table} t WHERE {condition}")
    return found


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
        if erased[table]:
            # The manifest that says a file was deleted still holds the file's
            # lowest and highest `person`; a new one lists only what is there.
            commit(spark, f"CALL lake.system.rewrite_manifests(table => '{name}')")
        before = now + timedelta(days=1) if erased[table] else now - HISTORY
        commit(spark, f"""
            CALL lake.system.expire_snapshots(
                table => '{name}', older_than => TIMESTAMP '{before:%Y-%m-%d %H:%M:%S} UTC', retain_last => 1)""")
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
