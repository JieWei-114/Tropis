"""Looks at what arrived in bronze.

dbt's tests ask whether a model is right; these ask whether what came in is
plausible: a tenant that went silent, a clock that is off, and, above all,
nothing that says who a person is.

    bronze_checks.py plausible   volume and clocks, each hour
    bronze_checks.py private     no personal data, each night and in every row:
                                 one that is found stays found until it is gone

The models wait for neither: what one client sends must not hold back
everybody's numbers. The Flink jobs take people and email addresses out before
they write, so a row that fails `private` is a fault of ours, not of a client.

Exits 1 when an expectation fails.
"""

import os
import sys

import great_expectations as gx
import great_expectations.expectations as gxe

HOURS = int(os.environ.get("BRONZE_CHECK_HOURS", "48"))
TRINO = f"trino://quality@{os.environ.get('TRINO_HOST', 'localhost')}:{os.environ.get('TRINO_PORT', '8090')}/lake/bronze"

# The same as Emails in services/flink, which masks them.
EMAIL = r"[A-Za-z0-9._%+-]{1,64}(?:@|%40)(?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,}"
PSEUDONYM = r"^[0-9a-f]{64}$"

RECENT = "SELECT * FROM {table} WHERE {time} > current_timestamp - INTERVAL '{hours}' HOUR"

# These two are SQL that finds what is wrong: GX cannot ask about a number that
# a query computed on Trino (it takes the query for a table's name).
SILENT_TENANTS = gxe.UnexpectedRowsExpectation(
    description="no tenant that was busy last week is silent for a day",
    unexpected_rows_query="""
        SELECT tenant_id
        FROM {batch}
        GROUP BY tenant_id
        HAVING count_if(received_at <= current_timestamp - INTERVAL '1' DAY) >= 700
           AND count_if(received_at > current_timestamp - INTERVAL '1' DAY) = 0
    """,
)
# One browser's clock may be wrong; when many are, our code is.
WRONG_CLOCKS = gxe.UnexpectedRowsExpectation(
    description="at most 5% of events are a day off the server's clock",
    unexpected_rows_query="""
        SELECT share_off
        FROM (
            SELECT avg(if(abs(date_diff('hour', event_time, received_at)) > 24, 1.0, 0.0)) AS share_off
            FROM {batch}
        ) clocks
        WHERE share_off > 0.05
    """,
)

TRACKING = RECENT.format(table="tracking_events", time="received_at", hours=HOURS)
WEEK = RECENT.format(table="tracking_events", time="received_at", hours=8 * 24)


def no_email(column: str) -> gxe.Expectation:
    return gxe.ExpectColumnValuesToNotMatchRegex(
        column=column, regex=EMAIL, description=f"no email address in `{column}`"
    )


def pseudonym(column: str) -> gxe.Expectation:
    return gxe.ExpectColumnValuesToMatchRegex(
        column=column, regex=PSEUDONYM, description=f"`{column}` is a pseudonym, never a user id"
    )


CHECKS = {
    "private": {
        "tracking_events": (
            "SELECT * FROM tracking_events",
            [pseudonym("person"), *map(no_email, ("props", "page", "referrer", "user_agent", "screen"))],
        ),
        "domain_events": ("SELECT * FROM domain_events", [pseudonym("person"), no_email("data")]),
    },
    "plausible": {
        "tracking_events": (TRACKING, [WRONG_CLOCKS]),
        "tracking_events, 8 days": (WEEK, [SILENT_TENANTS]),
    },
}


def exceptions(info: dict) -> list[dict]:
    """What was raised, whether for the whole expectation or per metric."""
    per_metric = [info] if "raised_exception" in info else info.values()
    return [e for e in per_metric if e["raised_exception"]]


def main(checks: dict) -> int:
    context = gx.get_context(mode="ephemeral")
    context.variables.progress_bars = {"globally": False}
    trino = context.data_sources.add_sql(name="lake", connection_string=TRINO)
    failed = 0
    for name, (query, expectations) in checks.items():
        batch = trino.add_query_asset(name=name, query=query).add_batch_definition_whole_table("all").get_batch()
        for expectation in expectations:
            result = batch.validate(expectation)
            found = result.result
            label = f"{name}: {expectation.description}"
            errors = [e["exception_message"] for e in exceptions(result.exception_info)]
            if errors:
                print(f"ERROR  {label} could not run: {errors[0]}")
            else:
                # The count, never the values: they may be what must not be seen.
                unexpected = found.get("unexpected_count", found.get("observed_value"))
                print(f"{'ok    ' if result.success else 'FAILED'} {label} unexpected={unexpected}")
            failed += not result.success
    return 1 if failed else 0


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in CHECKS:
        sys.exit(f"usage: bronze_checks.py {'|'.join(CHECKS)}")
    sys.exit(main(CHECKS[sys.argv[1]]))
