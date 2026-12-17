import { createAuthClient } from 'better-auth/svelte';

export const authClient = createAuthClient();
export type Session = {
  user: (NonNullable<App.Locals['user']> & { admin?: boolean }) | null;
  providers: { id: string; name: string }[];
  password: boolean;
  registration: boolean;
  linked: string[];
};

export async function loginProvider(provider: string, link = false) {
  const params = { provider, callbackURL: '/', errorCallbackURL: '/?error=provider' };
  const result = link
    ? await authClient.linkSocial(params)
    : await authClient.signIn.social(params);
  if (result.error) throw new Error(result.error.message ?? 'Could not connect to provider.');
}
