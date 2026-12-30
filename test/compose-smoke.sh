#!/usr/bin/env bash
set -euo pipefail
umask 077

root=$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
base=mml-smoke-$(openssl rand -hex 6)
project=$base
scratch=$(mktemp -d "${TMPDIR:-/tmp}/mml-smoke.XXXXXXXX")
checkout=$scratch/checkout
origin=http://localhost:3000
cookie=$scratch/cookies
unset POSTGRES_PASSWORD BETTER_AUTH_URL

compose() {
  docker compose -f "$checkout/compose.yaml" --env-file "$checkout/.env" -p "$project" "$@"
}

cleanup() {
  local status=$?
  if [[ -f $checkout/.env ]]; then
    if ((status)); then
      if [[ -n ${COMPOSE_SMOKE_LOG_FILE:-} ]]; then
        compose logs --no-color web db > "$COMPOSE_SMOKE_LOG_FILE" 2>&1 || true
      fi
      compose logs --tail 30 web db >&2 || true
    fi
    for project in "$base" "$base-restore"; do
      compose down --volumes --rmi local >/dev/null || true
    done
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

request() {
  curl -q --noproxy '*' -fsS --max-time 5 "$@"
}

wait_for_app() {
  local deadline=$((SECONDS + 30))
  until request "$origin/api/session" >/dev/null 2>&1; do
    ((SECONDS < deadline)) || return 1
    sleep 1
  done
}

authenticate() {
  request --cookie-jar "$cookie" --header "Origin: $origin" --json "$credentials" \
    "$origin/api/auth/$1/email" >/dev/null
  request --cookie "$cookie" "$origin/api/session" | jq -er '.user | select(.admin == true) | .id'
}

verify_library() {
  [[ $(authenticate sign-in) == "$user_id" ]]
  request --cookie "$cookie" --header "X-MML-User: $user_id" \
    "$origin/api/admin/users" >/dev/null
  request --cookie "$cookie" --header "X-MML-User: $user_id" "$origin/api/tracking" |
    jq -e --arg id "$entry_id" 'length == 1 and .[0].entry.id == $id and
      .[0].entry.title == "Compose backup smoke" and .[0].tracking.deleted == false' >/dev/null
}

git clone --quiet --no-local -- "$root" "$checkout"
cp "$root/Dockerfile" "$root/compose.yaml" "$checkout/"
cp "$checkout/.env.example" "$checkout/.env"
printf '\nBETTER_AUTH_URL=%s\nBETTER_AUTH_SECRET=%s\nPOSTGRES_PASSWORD=%s\n' \
  "$origin" "$(openssl rand -hex 32)" "$(openssl rand -hex 24)" >> "$checkout/.env"
credentials=$(jq -nc --arg password "$(openssl rand -hex 16)" \
  '{name:"Compose Smoke",email:"compose-smoke@example.test",$password}')

compose up -d --build
wait_for_app
user_id=$(authenticate sign-up)
read -r entry_id idempotency_key < <(compose exec -T web bun -e 'console.log(crypto.randomUUID(), crypto.randomUUID())')
entry=$(jq -nc --arg id "$entry_id" '{track:true,entry:{$id,format:"movie",title:"Compose backup smoke",
  year:null,poster:null,overview:"",classifications:[],references:[],metadata:{runtime:null}}}')
request --cookie "$cookie" --header "X-MML-User: $user_id" --header "Idempotency-Key: $idempotency_key" \
  --json "$entry" "$origin/api/catalog" >/dev/null
compose exec -T db pg_dump -U mml -d mml --format=custom > "$scratch/mml.dump"

compose down
compose up -d
wait_for_app
verify_library
printf 'Administrator and Library survived Compose down/up.\n'

compose down
project=$base-restore
compose up -d --wait db
compose exec -T db pg_restore -U mml -d mml --single-transaction < "$scratch/mml.dump"
compose up -d --build
wait_for_app
verify_library
printf 'Administrator and Library restored into a separate empty volume.\n'
