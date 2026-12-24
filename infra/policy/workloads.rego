# What every rendered manifest of staging and prod must have (conftest, CI).
# Pod Security (`restricted`, base/namespace.yaml) refuses some of this in the
# cluster, but a Deployment is accepted there and only its pods fail; here it
# fails the pull request.
package main

import rego.v1

pod := input.spec.template.spec if input.kind == "Deployment"

pod := input.spec.template.spec if input.kind == "StatefulSet"

pod := input.spec.template.spec if input.kind == "Job"

pod := input.spec.jobTemplate.spec.template.spec if input.kind == "CronJob"

# Init containers too: they run in the same pod, and a backup's dumps are some.
containers := array.concat(object.get(pod, "containers", []), object.get(pod, "initContainers", []))

name := sprintf("%s/%s", [input.kind, input.metadata.name])

deny contains sprintf("%s: runs as root", [name]) if not pod_non_root

pod_non_root if not pod

pod_non_root if pod.securityContext.runAsNonRoot == true

deny contains sprintf("%s: mounts a Kubernetes API token nothing uses", [name]) if {
	pod
	not pod.automountServiceAccountToken == false
}

deny contains sprintf("%s: container %s has a writable root filesystem", [name, c.name]) if {
	some c in containers
	not c.securityContext.readOnlyRootFilesystem == true
}

deny contains sprintf("%s: container %s keeps Linux capabilities", [name, c.name]) if {
	some c in containers
	not "ALL" in c.securityContext.capabilities.drop
}

deny contains sprintf("%s: container %s sets no %s", [name, c.name, what]) if {
	some c in containers
	some path, what in {
		"requests/cpu": "CPU request",
		"requests/memory": "memory request",
		"limits/memory": "memory limit",
	}
	object.get(c, array.concat(["resources"], split(path, "/")), "") == ""
}

deny contains sprintf("%s: container %s has no %s", [name, c.name, probe]) if {
	input.kind in {"Deployment", "StatefulSet"}
	some c in pod.containers
	some probe in ["readinessProbe", "livenessProbe"]
	not c[probe]
	not sidecar_without_port(c, probe)
}

# A tag that moves: what runs then depends on when the node pulled it.
deny contains sprintf("%s: container %s runs %s; name a version", [name, c.name, c.image]) if {
	some c in containers
	moving(c.image)
}

moving(image) if endswith(image, ":latest")

moving(image) if not contains(regex.replace(image, `^.*/`, ""), ":")

deny contains sprintf("%s: secrets come from Vault, never from git", [name]) if input.kind == "Secret"

deny contains sprintf("%s: allows the development secrets", [name]) if {
	input.kind == "ConfigMap"
	input.data.ALLOW_DEV_SECRETS == "true"
}

# Readiness says when traffic may come. A process beside another one, with no
# port of its own, gets none (Airflow's scheduler beside its API).
sidecar_without_port(c, probe) if {
	probe == "readinessProbe"
	count(pod.containers) > 1
	count(object.get(c, "ports", [])) == 0
}
