# Supabase self-hosted — Coolify stack

Docker Compose stack for BeForBuild's self-hosted Supabase services, prepared for
Coolify (single shared `supabase-config` volume populated by `config-init` from
this repository's `main` branch, so every service reads the same configuration
files).

## Versions

Aligned with the upstream Supabase self-hosted release **0.8.7 (2026-12-21)**:

- Studio `2026.12.21-sha-0ceff90`, Envoy gateway `v1.39.6`
- Auth (GoTrue) `v2.200.0`, PostgREST `v14.18`, Realtime `v2.190.20`
- Storage API `v1.112.8`, imgproxy `v4.0.25`
- postgres-meta `v1.1.1`, Edge Runtime `v1.82.0`, Supavisor `2.10.6`
- PostgreSQL `17.6.1.136` (upstream 0.8.7 pin)
- Optional services: Logflare `1.56.0`, Vector `0.62.0-alpine`, MinIO-compatible
  `pgsty/silo:RELEASE.2026-12-16T00-00-00Z` (S3 backend default; production uses R2).

BeForBuild-specific additions kept on top of upstream:

- `ai-proxy` (Studio AI routing) and `smtp-relay` (Cloudflare Email Sending relay);
- `config-init` clones this repository and exposes the config files through the
  `supabase-config` named volume (`/supabase-config`);
- database entrypoint copies the upstream init SQL (including `privileges.sql`)
  and installs `pgbackrest` on start (persistent PITR config in the
  `supabase-db-config` volume);
- Coolify `exclude_from_hc` and shared-volume mounts;
- `volumes/logs/vector.yml` restricted to the current Coolify project
  (`COOLIFY_RESOURCE_UUID`) and aware of Coolify container-name suffixes.

## Deployment notes (Coolify)

- The Coolify service stores its own `docker_compose_raw`; `config-init` pulls
  the configuration files (`volumes/`, `entrypoint.sh`) from `main` on every
  deploy.
- Keep `supabase-db-data`, `supabase-db-config`, `supabase-storage-data`,
  `supabase-config`, `supabase-functions`, `supabase-snippets` and `deno-cache`
  volumes across upgrades.
- For production storage on Cloudflare R2, override the `supabase-storage`
  environment with `STORAGE_BACKEND=s3`, `GLOBAL_S3_BUCKET`,
  `GLOBAL_S3_ENDPOINT`, `GLOBAL_S3_FORCE_PATH_STYLE=true`,
  `STORAGE_S3_REGION=auto`, `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` from R2.
- Traefik routing to Envoy needs an explicit backend port: the Envoy image only
  exposes `10000/tcp`, while Envoy listens on `8000`. In Coolify, the service
  application `supabase-envoy` domain must declare port `8000` (stored as a
  domain port override; the API exposes it as `url: https://<host>:8000`) so
  Coolify generates the per-resource Traefik router/service labels. Both
  production and staging use the exact same `docker-compose.yaml` from this
  repository; only the Coolify environment values (domains, secrets, R2 vs
  local MinIO storage) differ.
- Before upgrading an existing instance, take a `pg_dump -Fc` backup and keep the
  previous Coolify compose raw and `.env` for rollback. After deploy, verify
  `/auth/v1/health`, PostgREST readiness, Storage, Realtime and Studio.
