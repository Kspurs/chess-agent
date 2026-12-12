#!/usr/bin/env bash
# Run from a checkout on the target ECS host. Keep .env.cloud on that host.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
mode=${1:-deploy}
[[ "$mode" == deploy || "$mode" == --prepare ]] || { echo 'Usage: deploy-ecs.sh [--prepare]' >&2; exit 2; }
envfile=.env.cloud
command -v openssl >/dev/null
docker compose version >/dev/null
exec 9>.deploy.lock
flock -n 9 || { echo 'A deployment is already running.' >&2; exit 1; }

if [[ ! -f $envfile ]]; then
  domain=${API_DOMAIN:?Set API_DOMAIN to the DNS name of this ECS instance}
  [[ "$domain" =~ ^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$ ]] || { echo 'Invalid hostname.' >&2; exit 1; }
  # Refuse to silently generate a replacement key for a previous installation.
  for volume in api-data postgres-data; do
    if docker volume inspect "${COMPOSE_PROJECT_NAME:-infrastructure}_$volume" >/dev/null 2>&1; then
      echo "Existing $volume volume. Restore .env.cloud from backup first." >&2
      exit 1
    fi
  done
  {
    printf 'API_DOMAIN=%s\nAPP_USER_ID=ecs-admin\n' "$domain"
    printf 'APP_TOKEN=%s\n' "$(openssl rand -hex 32)"
    printf 'CREDENTIAL_ENCRYPTION_KEY_BASE64=%s\n' "$(openssl rand -base64 32)"
    printf 'LICHESS_CLIENT_ID=%s/chess-agent\n' "$domain"
    printf 'LICHESS_REDIRECT_URI=https://%s/v1/oauth/lichess/callback\n' "$domain"
    printf 'MODEL_PROVIDER=ollama\nMODEL_NAME=qwen3:4b\nMODEL_BASE_URL=http://host.docker.internal:11434\n'
  } > "$envfile"
fi
chmod 600 "$envfile"
if grep -Eq '^[[:space:]]*[^#=]+=replace-with-' "$envfile"; then
  echo "Replace example secrets in $envfile." >&2
  exit 1
fi
for key in APP_TOKEN APP_USER_ID CREDENTIAL_ENCRYPTION_KEY_BASE64 LICHESS_REDIRECT_URI LICHESS_CLIENT_ID API_DOMAIN; do
  grep -Eq "^$key=.+" "$envfile" || { echo "Missing $key in $envfile." >&2; exit 1; }
done
for key in POSTGRES_PASSWORD REDIS_PASSWORD MONITOR_TOKEN; do
  if ! grep -q "^$key=" "$envfile"; then
    printf '\n%s=%s\n' "$key" "$(openssl rand -hex 32)" >> "$envfile"
  fi
  grep -Eq "^$key=[A-Za-z0-9_-]{32,}$" "$envfile" || {
    echo "$key needs at least 32 URL-safe characters in $envfile." >&2; exit 1;
  }
done
# Use the saved credentials even if the login shell exports variables with the same names.
unset POSTGRES_PASSWORD REDIS_PASSWORD MONITOR_TOKEN API_DOMAIN CHESS_ENV_FILE
compose=(docker compose --env-file "$envfile" -f compose.cloud.yaml)
"${compose[@]}" config --quiet
if [[ "$mode" == --prepare ]]; then
  echo "Validated $envfile. Back it up securely before deploying."
  exit 0
fi

"${compose[@]}" build api
"${compose[@]}" up -d --no-build --wait --wait-timeout 150
"${compose[@]}" ps
domain=$(sed -n 's/^API_DOMAIN=//p' "$envfile")
curl --retry 10 --retry-delay 5 --retry-all-errors --connect-timeout 5 --max-time 10 -fsS "https://$domain/health" >/dev/null
curl --connect-timeout 5 --max-time 10 -fsS "https://$domain/status" >/dev/null
echo "Gateway ready. Open https://$domain/status with the MONITOR_TOKEN from $envfile."
