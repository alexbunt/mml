{ config, lib, pkgs, ... }:
let
  port = if config.devenv.isTesting then config.processes.web.ports.http.value else 5173;
  origin = "http://localhost:${toString port}";
in
{
  packages = with pkgs; [ bun nodejs_22 openssl ];

  services.postgres = {
    enable = true;
    package = pkgs.postgresql_19;
    initialDatabases = [{ name = "mml"; }];
    listen_addresses = "";
  };
  env.PGDATABASE = "mml";

  scripts.reset-dev-db = {
    description = "Stop devenv processes and delete the local PostgreSQL data";
    exec = ''
      set -eu
      output=$(devenv processes down 2>&1) || {
        case "$output" in
          *"No process manager is running"*) ;;
          *) printf '%s\n' "$output" >&2; exit 1 ;;
        esac
      }
      rm -rf -- "$DEVENV_STATE/postgres"
      echo "Development database deleted. Run devenv up to recreate it."
    '';
  };

  processes.web = {
    after = [ "devenv:processes:postgres" ];
    ports.http = lib.mkIf config.devenv.isTesting { allocate = 25173; };
    ready.http.get = { host = "localhost"; inherit port; path = "/"; };
    exec = ''
      set -eu
      bun install --frozen-lockfile
      secret="$DEVENV_STATE/auth-secret"
      if [ ! -s "$secret" ]; then
        (umask 077; openssl rand -hex 32 > "$secret")
      fi
      export BETTER_AUTH_SECRET="$(cat "$secret")"
      export BETTER_AUTH_URL=${origin}
      # Never migrate an external DATABASE_URL inherited from the shell or .env.
      export DATABASE_URL=""
      bun run db:migrate
      exec bun run dev --port ${toString port} --strictPort
    '';
  };

  enterTest = ''
    set -eu
    export DATABASE_URL=""
    export MML_TEST_ORIGIN=${origin}
    bun install --frozen-lockfile
    bun run format:check
    bun run lint
    bun run check
    bun run test:vitest
    MML_INTEGRATION=true bun test
  '';
}
