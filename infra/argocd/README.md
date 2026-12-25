# Argo CD

Install and UI access for Argo CD. Applying these manifests, what each
Application tracks, the token CI asks with and rollback are in
[docs/deployment.md](../../docs/deployment.md#gitops-with-argo-cd).

## Install

Official install manifest into the `argocd` namespace. `--server-side`, because
its ApplicationSet CRD is too large for the annotation a client-side apply
writes; `--force-conflicts` takes over the fields of an earlier install:

```bash
kubectl create namespace argocd
kubectl apply -n argocd --server-side --force-conflicts \
  -f https://raw.githubusercontent.com/argoproj/argo-cd/v3.6.7/manifests/install.yaml
```

Or via Helm:

```bash
helm repo add argo https://argoproj.github.io/argo-helm
helm install argocd argo/argo-cd --version 10.20.14 -n argocd --create-namespace   # v3.6.7
```

## Access the UI

```bash
kubectl port-forward svc/argocd-server -n argocd 8080:443
# → https://localhost:8080  (self-signed cert — accept the warning)

# Initial admin password (username: admin)
kubectl -n argocd get secret argocd-initial-admin-secret \
  -o jsonpath='{.data.password}' | base64 -d; echo
```

Change the password and delete `argocd-initial-admin-secret` afterwards.
