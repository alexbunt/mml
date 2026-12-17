import { building } from '$app/env';
import { betterAuth } from 'better-auth';
import { genericOAuth } from 'better-auth/plugins';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { db } from './db';
import * as schema from './auth-schema';

const env = process.env;
function flag(name: string, fallback: boolean) {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on') return true;
  if (raw === 'false' || raw === '0' || raw === 'no' || raw === 'off') return false;
  if (!building) throw new Error(`Invalid boolean value for ${name}: ${env[name]}`);
  return fallback;
}
const password = flag('AUTH_PASSWORD_ENABLED', true);
const registration = flag('AUTH_REGISTRATION_ENABLED', true);
const github = { clientId: env.GITHUB_CLIENT_ID!, clientSecret: env.GITHUB_CLIENT_SECRET! };
const oidc = {
  clientId: env.OIDC_CLIENT_ID!,
  clientSecret: env.OIDC_CLIENT_SECRET!,
  issuer: env.OIDC_ISSUER!
};
function configured(name: string, config: Record<string, string>) {
  const values = Object.values(config);
  if (!building && values.some(Boolean) && !values.every(Boolean))
    throw new Error('Incomplete ' + name + ' configuration');
  return values.every(Boolean);
}
const useGithub = configured('GitHub', github);
const useOidc = configured('OIDC', oidc);
export const options = {
  password,
  registration,
  providers: [
    ...(useGithub ? [{ id: 'github', name: 'GitHub' }] : []),
    ...(useOidc ? [{ id: 'oidc', name: 'OpenID Connect' }] : [])
  ]
};
if (!building) {
  if (!env.BETTER_AUTH_URL || (env.BETTER_AUTH_SECRET?.trim().length ?? 0) < 32)
    throw new Error(
      'Set BETTER_AUTH_URL and a random BETTER_AUTH_SECRET of at least 32 characters.'
    );
  if (!password && !options.providers.length)
    throw new Error('Enable at least one sign-in method.');
}

export const auth = betterAuth({
  appName: 'My Media List',
  baseURL: env.BETTER_AUTH_URL,
  secret: building ? crypto.randomUUID() : env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, { provider: 'pg', schema, transaction: true }),
  emailAndPassword: { enabled: password, disableSignUp: !registration },
  account: {
    accountLinking: { enabled: true, disableImplicitLinking: true },
    encryptOAuthTokens: true
  },
  socialProviders: useGithub ? { github: { ...github, disableSignUp: !registration } } : {},
  plugins: useOidc
    ? [
        genericOAuth({
          config: [
            {
              providerId: 'oidc',
              ...oidc,
              discoveryUrl: oidc.issuer.replace(/\/$/, '') + '/.well-known/openid-configuration',
              requireIdTokenVerification: true,
              scopes: ['openid', 'email', 'profile'],
              disableProviderLogout: true,
              disableSignUp: !registration
            }
          ]
        })
      ]
    : []
});
