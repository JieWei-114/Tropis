# Who may do what. The one place authorization rules live: a handler names
# its permission with @Authorize(resource, action) and holds no rule itself.
#
# Compiled to WebAssembly (make policy) and evaluated inside the backend
# process (src/infrastructure/policy), so a decision costs no network call and
# the policy ships in the same image as the code that asks it.
#
#   input.subject  — {id, tenant, roles}: the verified caller, roles read now
#   input.action   — what is being done, e.g. "delete"
#   input.resource — {type, owner?}: what to, e.g. "user"; `owner` is the id of
#                    the user the record belongs to, where that matters
package authz

import rego.v1

# ── Roles ──────────────────────────────────────────────────────────────────
# operator → runs the platform: every tenant, and the queues behind them. Not
#            above admin: it holds nothing inside a tenant's own data. Granted
#            only by a script with database access (make promote-operator);
#            `user`/`manage_operator` is asked before an admin changes such an
#            account, and deliberately held by no role.
# admin    → everything within its tenant
# editor   → reads and writes analytics
# viewer   → reads analytics
# member   → its own account only; the role every self-registered user gets,
#            so it holds nothing tenant-wide
#
# `account` is the caller's own user record; `user` is any user of the tenant.
# Two resources rather than one with exceptions: no rule can then grant the
# second by forgetting to ask whose record it is.
#
# `avatar` is a picture on the public HTTP upload route (multipart, which RPC
# cannot carry), shared by both: one's own, or anyone's for an admin.
own_account := {
  "account":  {"read", "update"},
  "avatar":   {"read", "update"},
  "realtime": {"subscribe"},
}

# Resources that belong to one user, and the roles that may act on anyone's.
owned := {
  "account": set(),
  "avatar":  {"admin"},
}

role_permissions := {
  "operator": object.union(own_account, {
    "tenant": {"list", "read", "create", "update"},
    "ops":    {"list", "redrive", "skip", "rebuild"},
    "stack":  {"read"},
  }),
  "admin": object.union(own_account, {
    "user":       {"list", "read", "create", "update", "delete", "purge", "manage_roles"},
    "api_key":    {"list", "create", "rotate", "revoke"},
    "analytics":  {"read", "write", "export"},
    "membership": {"read"},
    "points":     {"read", "write"},
    "stack":      {"read"},
    "presence":   {"list"},
    "audit":      {"list"},
  }),
  "editor": object.union(own_account, {"analytics": {"read", "write"}}),
  "viewer": object.union(own_account, {"analytics": {"read"}}),
  "member": own_account,
}

# ── Decision ───────────────────────────────────────────────────────────────
# What the backend asks for: allow, and why not (logged, never sent to the
# caller). Anything no rule grants is denied.
decision := {"allow": allow, "reason": reason}

default allow := false

allow if {
  granted
  not someone_elses
}

granted if {
  some role in input.subject.roles
  input.action in role_permissions[role][input.resource.type]
}

# True as well when the owner is missing: a handler that forgot to name it is
# refused, not trusted.
someone_elses if {
  exempt := owned[input.resource.type]
  not own
  not any_role_in(exempt)
}

own if input.resource.owner == input.subject.id

any_role_in(roles) if {
  some role in input.subject.roles
  role in roles
}

reason := "allowed" if allow

reason := "not_the_owner" if {
  granted
  someone_elses
}

reason := "no_role_grants_it" if not granted

# ── What a caller may ask for at all ───────────────────────────────────────
# Every `resource:action` the roles grant, for a client that decides what to
# show (AuthService.GetCurrentUser). A list, not a decision: a resource one
# user owns is in it although the owner is still checked on each call.
permissions contains concat(":", [resource, action]) if {
  some role in input.subject.roles
  some resource, actions in role_permissions[role]
  some action in actions
}
