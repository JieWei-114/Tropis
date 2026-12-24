package main

import rego.v1

good := {
	"kind": "Deployment",
	"metadata": {"name": "app"},
	"spec": {"template": {"metadata": {"labels": {
		"cost-center": "tropis",
		"environment": "production",
		"app.kubernetes.io/part-of": "tropis",
	}}, "spec": {
		"automountServiceAccountToken": false,
		"securityContext": {"runAsNonRoot": true},
		"containers": [{
			"name": "app",
			"image": "ghcr.io/tropis/app:v1.2.3",
			"securityContext": {"readOnlyRootFilesystem": true, "capabilities": {"drop": ["ALL"]}},
			"resources": {"requests": {"cpu": "50m", "memory": "64Mi"}, "limits": {"memory": "128Mi"}},
			"readinessProbe": {},
			"livenessProbe": {},
		}],
	}}},
}

broken(path, value) := json.patch(good, [{"op": "replace", "path": path, "value": value}])

container := "/spec/template/spec/containers/0"

test_a_complete_deployment_passes if count(deny) == 0 with input as good

test_each_gap_is_named if {
	cases := {
		"Deployment/app: runs as root": broken("/spec/template/spec/securityContext", {}),
		"Deployment/app: mounts a Kubernetes API token nothing uses": broken("/spec/template/spec/automountServiceAccountToken", true),
		"Deployment/app: container app sets no memory limit": broken(concat("/", [container, "resources/limits"]), {}),
		"Deployment/app: container app runs ghcr.io/tropis/app:latest; name a version": broken(concat("/", [container, "image"]), "ghcr.io/tropis/app:latest"),
		"Deployment/app: container app runs localhost:5000/app; name a version": broken(concat("/", [container, "image"]), "localhost:5000/app"),
	}
	every message, object in cases {
		deny == {message} with input as object
	}
}

test_pods_nobody_pays_for_are_named if {
	object := json.remove(good, ["/spec/template/metadata/labels/cost-center"])
	deny == {"Deployment/app: its pods have no label cost-center, so nobody is billed for them"} with input as object
	count(deny) == 3 with input as {"kind": "FlinkDeployment", "metadata": {"name": "job"}, "spec": {"podTemplate": {}}}
}

test_a_missing_probe_is_named if {
	object := json.remove(good, [concat("/", [container, "livenessProbe"])])
	deny == {"Deployment/app: container app has no livenessProbe"} with input as object
}

test_a_stateful_set_is_held_to_the_same if {
	object := json.remove(json.patch(good, [{"op": "replace", "path": "/kind", "value": "StatefulSet"}]), [concat("/", [container, "readinessProbe"])])
	deny == {"StatefulSet/app: container app has no readinessProbe"} with input as object
}

test_an_init_container_is_held_to_the_same if {
	init := {"name": "dump", "image": "mongo:7", "securityContext": {"readOnlyRootFilesystem": true, "capabilities": {"drop": ["ALL"]}}}
	object := json.patch(good, [{"op": "add", "path": "/spec/template/spec/initContainers", "value": [init]}])
	"Deployment/app: container dump sets no memory limit" in deny with input as object
}

test_secrets_and_the_development_switch_are_refused if {
	count(deny) == 1 with input as {"kind": "Secret", "metadata": {"name": "s"}}
	count(deny) == 1 with input as {"kind": "ConfigMap", "metadata": {"name": "c"}, "data": {"ALLOW_DEV_SECRETS": "true"}}
}

test_only_a_sidecar_without_a_port_needs_no_readiness if {
	bare := object.remove(good.spec.template.spec.containers[0], ["readinessProbe"])
	side := broken("/spec/template/spec/containers", [good.spec.template.spec.containers[0], bare])
	count(deny) == 0 with input as side
	alone := broken("/spec/template/spec/containers", [bare])
	count(deny) == 1 with input as alone
	serving := broken("/spec/template/spec/containers", [good.spec.template.spec.containers[0], object.union(bare, {"ports": [{"containerPort": 1}]})])
	count(deny) == 1 with input as serving
}
