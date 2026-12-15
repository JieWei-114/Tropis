package system.authz

import rego.v1

# Decides every OPA API request under --authorization=basic. The token is
# read from OPA's own OPA_TOKEN environment variable, never from a file.

default allow := false

configured_token := object.get(opa.runtime(), ["env", "OPA_TOKEN"], "")

# Probes and the Prometheus scrape need no token. Neither reveals a policy
# or a decision, and the k8s manifests reach them on the diagnostic listener
# (--diagnostic-addr :8282), which serves nothing else.
allow if {
	input.method == "GET"
	input.path in {["health"], ["metrics"]}
	not input.identity
}

allow if {
	configured_token != ""
	input.identity == configured_token
}
