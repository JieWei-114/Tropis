"""Keeps the tenants apart in Superset. Runs at each start (start.sh), after
the dashboards are loaded.

Staff (the roles Admin and Alpha) see every row. Everybody else sees nothing
until they have the role of their tenant, `Tenant <id>`, one for each id in
SUPERSET_TENANTS (`acme,globex`). That role opens the shipped dashboards and
puts the tenant's rows into every query on their tables, whatever the chart
asks. It cannot use SQL Lab, the one place these rules do not reach.

A rule for each tenant with its id written in, not one that asks who is
signed in: the rule is part of the key an answer is cached under, so nobody is
served what was computed for another tenant.
"""

import os
import re
import sys

from superset.app import create_app

STAFF = ("Admin", "Alpha")
# What a reader of dashboards needs besides the data. The name of the page or the
# API behind each colon.
READER = """
    can_csv:Superset can_dashboard:Superset can_dashboard_permalink:Superset can_log:Superset
    can_language_pack:Superset can_recent_activity:Log can_time_range:Api can_get:MenuApi
    can_read:Dashboard can_read:Chart can_read:CurrentUserRestApi can_read:Theme can_read:CssTemplate
    can_read:DashboardFilterStateRestApi can_write:DashboardFilterStateRestApi
    can_read:DashboardPermalinkRestApi can_write:DashboardPermalinkRestApi can_read:SecurityRestApi
    can_view_chart_as_table:Dashboard can_userinfo:UserDBModelView
    can_this_form_get:ResetMyPasswordView can_this_form_post:ResetMyPasswordView
    resetmypassword:UserDBModelView
    menu_access:Home menu_access:Dashboards
""".split()


def main() -> None:
    app = create_app()
    with app.app_context():
        from superset import db, security_manager as security
        from superset.connectors.sqla.models import RowLevelSecurityFilter, SqlaTable
        from superset.utils.core import RowLevelSecurityFilterType

        tenants = [t for t in (t.strip() for t in os.environ.get("SUPERSET_TENANTS", "").split(",")) if t]
        for tenant in tenants:
            # As the backend spells one (kernel/keyspace), so it needs no quoting in SQL.
            if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", tenant):
                sys.exit(f"SUPERSET_TENANTS: {tenant!r} is no tenant id")

        everything = db.session.query(SqlaTable).all()
        # A dataset without the column cannot be cut by tenant: it stays with staff.
        tables = [t for t in everything if "tenant_id" in {column.column_name for column in t.columns}]

        def rule(name, kind, clause, roles, tables=tables):
            found = db.session.query(RowLevelSecurityFilter).filter_by(name=name).one_or_none()
            found = found or RowLevelSecurityFilter(name=name)
            found.filter_type, found.clause, found.roles, found.tables = kind, clause, roles, tables
            found.description = "Made at each start by tenants.py: a change here does not last."
            db.session.add(found)

        reader = [security.find_permission_view_menu(*name.split(":", 1)) for name in READER]
        if None in reader:  # an upgrade of Superset renamed one
            sys.exit(f"no such permission: {READER[reader.index(None)]}")
        opens = [security.add_permission_view_menu("datasource_access", table.perm) for table in tables]
        roles = []
        for tenant in tenants:
            role = security.find_role(f"Tenant {tenant}") or security.add_role(f"Tenant {tenant}")
            role.permissions = reader + opens
            roles.append(role)
            rule(f"tenant {tenant}", RowLevelSecurityFilterType.REGULAR, f"tenant_id = '{tenant}'", [role])

        # A tenant that is no longer listed sees nothing, like whoever has no role.
        gone = [r for r in security.get_all_roles() if r.name.startswith("Tenant ") and r not in roles]
        for role in gone:
            role.permissions = []
        for old in db.session.query(RowLevelSecurityFilter).filter(RowLevelSecurityFilter.name.like("tenant %")):
            if old.name not in {f"tenant {t}" for t in tenants}:
                db.session.delete(old)
        # A base rule holds for every role but the ones it names.
        rule("nobody without a tenant", RowLevelSecurityFilterType.BASE, "1 = 0",
             [security.find_role(name) for name in STAFF] + roles, everything)
        db.session.commit()
        print(f"event=superset.tenants-apart tenants={len(tenants)} tables={len(tables)} staff_only={len(everything) - len(tables)}")


main()
