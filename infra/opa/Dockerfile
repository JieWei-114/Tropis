FROM openpolicyagent/opa:1.20.1
COPY --chown=1000:1000 infra/opa/authz.rego infra/opa/system_authz.rego /policies/
USER 1000:1000
# 8181: the API (token-protected). 8282: diagnostic listener, /health and
# /metrics only (probes and the Prometheus scrape).
EXPOSE 8181 8282
ENTRYPOINT ["/opa"]
CMD ["run", "--server", "--addr", "0.0.0.0:8181", "--diagnostic-addr", "0.0.0.0:8282", "--authentication=token", "--authorization=basic", "--log-format=json", "--log-level=info", "/policies"]
