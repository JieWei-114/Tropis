# The OPA release that checks, tests and compiles the policy: the one place
# its version is written (policy/build.sh and CI read this line; Dependabot
# updates it). Not an image we ship: the backend runs the compiled policy
# itself. After a version change, run `make policy`.
FROM openpolicyagent/opa:1.23.3
