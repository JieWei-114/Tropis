package authz_test

import rego.v1

import data.authz

roles := {"operator", "admin", "editor", "viewer", "member"}

can(role, type, action) if {
  authz.allow with input as {
    "subject": {"id": "u1", "tenant": "acme", "roles": [role]},
    "action": action,
    "resource": {"type": type},
  }
}

on_account(role, action, owner) := owned("account", role, action, owner)

owned(type, role, action, owner) := d if {
  d := authz.decision with input as {
    "subject": {"id": "u1", "tenant": "acme", "roles": [role]},
    "action": action,
    "resource": {"type": type, "owner": owner},
  }
}

# Exactly these roles, and no other.
only(granted, type, action) if {
  granted == {role | some role in roles; can(role, type, action)}
}

test_everyone_manages_their_own_account if {
  every role in roles {
    every action in ["read", "update"] {
      on_account(role, action, "u1") == {"allow": true, "reason": "allowed"}
    }
  }
}

# An admin too: other people's records are `user`, on the admin tier.
test_nobody_manages_another_account if {
  every role in roles {
    on_account(role, "update", "u2") == {"allow": false, "reason": "not_the_owner"}
  }
}

test_an_account_without_a_named_owner_is_refused if {
  every role in roles { not can(role, "account", "update") }
}

test_an_avatar_is_its_owners_or_an_admins if {
  every role in roles { owned("avatar", role, "update", "u1").allow }
  {"admin"} == {role | some role in roles; owned("avatar", role, "update", "u2").allow}
}

# Lifting one's own suspension; an admin does it through user/update.
test_nobody_sets_their_own_status if {
  every role in roles {
    on_account(role, "set_status", "u1") == {"allow": false, "reason": "no_role_grants_it"}
  }
}

# Changing an operator's account from a tenant's admin console: a takeover.
test_nobody_manages_an_operator if only(set(), "user", "manage_operator")

test_only_admin_manages_users if {
  every action in ["list", "read", "create", "update", "delete", "purge", "manage_roles"] {
    only({"admin"}, "user", action)
  }
}

# A partner key acts for the whole tenant, so only its admins handle them.
test_only_admin_handles_api_keys if {
  every action in ["list", "create", "rotate", "revoke"] {
    only({"admin"}, "api_key", action)
  }
}

# Points are worth something: an entry can be made only by an admin.
test_only_admin_handles_points if {
  every action in ["read", "write"] {
    only({"admin"}, "points", action)
  }
}

test_analytics if {
  only({"admin", "editor", "viewer"}, "analytics", "read")
  only({"admin", "editor"}, "analytics", "write")
  # A file leaves the console, and costs a query on the lake.
  only({"admin"}, "analytics", "export")
}

# Across tenants: a tenant's admin must never reach them.
test_only_operator_runs_the_platform if {
  every action in ["list", "read", "create", "update"] {
    only({"operator"}, "tenant", action)
  }
  every action in ["list", "redrive", "skip", "rebuild"] {
    only({"operator"}, "ops", action)
  }
}

test_who_sees_the_stack if only({"operator", "admin"}, "stack", "read")

test_every_role_subscribes_to_realtime if only(roles, "realtime", "subscribe")

# Names everybody in the tenant, as the list of users does.
test_only_admins_see_who_invited_whom if only({"admin"}, "membership", "read")

test_only_admins_see_who_is_online if only({"admin"}, "presence", "list")

# It names people and what they did, inside one tenant.
test_only_admins_read_the_audit_log if only({"admin"}, "audit", "list")

test_unknowns_are_denied if {
  not can("root", "user", "read")
  not can("admin", "no-such-resource", "read")
  not can("admin", "user", "no-such-action")
  not authz.allow with input as {}
  authz.decision == {"allow": false, "reason": "no_role_grants_it"} with input as {}
}

# ── The list a client shows by ─────────────────────────────────────────────

granted_to(some_roles) := granted if {
  granted := authz.permissions with input as {"subject": {"id": "u1", "tenant": "acme", "roles": some_roles}}
}

test_permissions_add_up_over_roles if {
  granted_to([]) == set()
  granted_to(["root"]) == set()
  granted_to(["member"]) == {
    "account:read", "account:update",
    "avatar:read", "avatar:update",
    "realtime:subscribe",
  }
  granted_to(["member", "viewer"]) == granted_to(["member"]) | {"analytics:read"}
}

# The list and the decision never disagree: listed is what is allowed on
# one's own records, and nothing else is.
test_permissions_match_the_decisions if {
  every role in roles {
    every resource, actions in authz.role_permissions[role] {
      every action in actions {
        sprintf("%s:%s", [resource, action]) in granted_to([role])
        authz.allow with input as {
          "subject": {"id": "u1", "tenant": "acme", "roles": [role]},
          "action": action,
          "resource": {"type": resource, "owner": "u1"},
        }
      }
    }
  }
}
