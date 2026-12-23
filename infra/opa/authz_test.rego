package authz_test

import rego.v1

import data.authz

test_member_has_no_analytics if {
  not authz.allow with input as {"roles": ["member"], "resource": "analytics", "action": "read"}
  not authz.allow with input as {"roles": ["member"], "resource": "analytics", "action": "write"}
}

test_member_cannot_enumerate_users if {
  not authz.allow with input as {"roles": ["member"], "resource": "user", "action": "list"}
  not authz.allow with input as {"roles": ["member"], "resource": "user", "action": "create"}
}

test_member_manages_own_record if {
  authz.allow with input as {"roles": ["member"], "resource": "user", "action": "read"}
  authz.allow with input as {"roles": ["member"], "resource": "user", "action": "update"}
}

test_editor_keeps_analytics if {
  authz.allow with input as {"roles": ["editor"], "resource": "analytics", "action": "write"}
}

test_only_admin_manages_roles if {
  authz.allow with input as {"roles": ["admin"], "resource": "user", "action": "manage_roles"}
  not authz.allow with input as {"roles": ["editor"], "resource": "user", "action": "manage_roles"}
}

test_only_admin_creates_users if {
  authz.allow with input as {"roles": ["admin"], "resource": "user", "action": "create"}
  not authz.allow with input as {"roles": ["editor"], "resource": "user", "action": "create"}
  not authz.allow with input as {"roles": ["viewer"], "resource": "user", "action": "create"}
}

# A partner key acts for the whole tenant, so only its admins handle them.
test_only_admin_handles_api_keys if {
  every action in ["list", "create", "rotate", "revoke"] {
    authz.allow with input as {"roles": ["admin"], "resource": "api_key", "action": action}
    not authz.allow with input as {"roles": ["editor", "viewer", "member"], "resource": "api_key", "action": action}
  }
}

# Every role may hold a realtime connection (the WebSocket handshake asks
# for realtime/subscribe); a token with no known role may not.
test_every_role_subscribes_to_realtime if {
  every role in ["admin", "editor", "viewer", "member"] {
    authz.allow with input as {"roles": [role], "resource": "realtime", "action": "subscribe"}
  }
}

test_no_role_no_realtime if {
  not authz.allow with input as {"roles": [], "resource": "realtime", "action": "subscribe"}
  not authz.allow with input as {"roles": ["member"], "resource": "realtime", "action": "publish"}
}
