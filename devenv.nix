{ pkgs, ... }:
{
  packages = with pkgs; [ bun nodejs_22 openssl ];

  services.postgres = {
    enable = true;
    package = pkgs.postgresql_17;
    initialDatabases = [{ name = "mml"; }];
    listen_addresses = "";
  };
  env.PGDATABASE = "mml";

  processes.web = {
    after = [ "devenv:processes:postgres" ];
    ready.http.get = { host = "localhost"; port = 5173; path = "/"; };
    exec = ''
      set -eu
      bun install --frozen-lockfile
      secret="$DEVENV_STATE/auth-secret"
      if [ ! -s "$secret" ]; then
        (umask 077; openssl rand -hex 32 > "$secret")
      fi
      export BETTER_AUTH_SECRET="$(cat "$secret")"
      export BETTER_AUTH_URL=http://localhost:5173
      # Never migrate an external DATABASE_URL inherited from the shell or .env.
      export DATABASE_URL=""
      bun run db:migrate
      exec bun run dev
    '';
  };

  enterTest = ''
    bun install --frozen-lockfile
    bun run check
    MML_INTEGRATION=true bun test
  '';
}
