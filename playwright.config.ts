import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.PLAYWRIGHT_PORT || 4173);
const baseURL = process.env.PLAYWRIGHT_BASE_URL || `http://127.0.0.1:${port}`;
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
const allBrowsers = Boolean(process.env.CI || process.env.PLAYWRIGHT_ALL_BROWSERS);
const tmdbControlPort = Number(process.env.PLAYWRIGHT_TMDB_CONTROL_PORT || port + 1000);

const serverEnv: Record<string, string> = {
  HOST: '127.0.0.1',
  PORT: String(port),
  ORIGIN: baseURL,
  BETTER_AUTH_URL: baseURL,
  TMDB_TOKEN: process.env.TMDB_TOKEN || 'playwright-fixture-token',
  PLAYWRIGHT_TMDB_CONTROL_PORT: String(tmdbControlPort),
  BETTER_AUTH_SECRET:
    process.env.BETTER_AUTH_SECRET ||
    'playwright-test-secret-0123456789abcdef0123456789abcdef01234567'
};

if (process.env.DATABASE_URL) serverEnv.DATABASE_URL = process.env.DATABASE_URL;
if (process.env.PGHOST) serverEnv.PGHOST = process.env.PGHOST;
if (process.env.PGPORT) serverEnv.PGPORT = process.env.PGPORT;
if (process.env.PGDATABASE) serverEnv.PGDATABASE = process.env.PGDATABASE;
if (process.env.PGUSER) serverEnv.PGUSER = process.env.PGUSER;
if (process.env.PGPASSWORD) serverEnv.PGPASSWORD = process.env.PGPASSWORD;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  workers: Number(process.env.PLAYWRIGHT_WORKERS) || (process.env.CI ? 4 : undefined),
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: process.env.CI ? [['list'], ['blob']] : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure'
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        ...(executablePath ? { launchOptions: { executablePath } } : {})
      }
    },
    ...(allBrowsers
      ? [
          {
            name: 'firefox',
            use: { ...devices['Desktop Firefox'] }
          },
          {
            name: 'webkit',
            use: { ...devices['Desktop Safari'] }
          }
        ]
      : [])
  ],
  webServer: {
    command: 'bun run db:migrate && bun --preload ./e2e/tmdb-fixture.ts ./build',
    url: `${baseURL}/api/session`,
    reuseExistingServer: !process.env.CI && !!process.env.PLAYWRIGHT_REUSE_SERVER,
    timeout: 60_000,
    env: serverEnv
  }
});
