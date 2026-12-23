/** Settings for signing in. A provider is offered once both of its values are set. */
export interface SignInSettings {
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

interface Provider {
  label: string;
  authorize: string;
  token: string;
  profile: string;
  scope: string;
  credentials(s: SignInSettings): [string | undefined, string | undefined];
  /** The provider's permanent id for this person, and a name to start with. */
  person(profile: Record<string, unknown>): { subject: unknown; name: unknown };
}

/** To add a way to sign in, add it here and set its two values. Nothing else depends on the provider. */
const PROVIDERS: Record<string, Provider> = {
  discord: {
    label: "Discord",
    authorize: "https://discord.com/oauth2/authorize",
    token: "https://discord.com/api/oauth2/token",
    profile: "https://discord.com/api/users/@me",
    scope: "identify",
    credentials: (s) => [s.DISCORD_CLIENT_ID, s.DISCORD_CLIENT_SECRET],
    person: (p) => ({ subject: p.id, name: p.global_name ?? p.username }),
  },
  google: {
    label: "Google",
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    profile: "https://openidconnect.googleapis.com/v1/userinfo",
    // Without the profile scope Google shares no name, so nobody's real name ends up in a match.
    scope: "openid",
    credentials: (s) => [s.GOOGLE_CLIENT_ID, s.GOOGLE_CLIENT_SECRET],
    person: (p) => ({ subject: p.sub, name: null }),
  },
};

export interface ReadyProvider extends Provider {
  id: string;
  clientId: string;
  clientSecret: string;
}

export function providers(settings: SignInSettings): ReadyProvider[] {
  return Object.entries(PROVIDERS).flatMap(([id, p]) => {
    const [clientId, clientSecret] = p.credentials(settings);
    return clientId && clientSecret ? [{ ...p, id, clientId, clientSecret }] : [];
  });
}

export function authorizeUrl(p: ReadyProvider, redirect: string, state: string, challenge: string): string {
  const url = new URL(p.authorize);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: p.clientId,
    redirect_uri: redirect,
    scope: p.scope,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.href;
}

/** Trade the code from the provider for who signed in. The provider's token is used once and not kept. */
export async function identify(
  p: ReadyProvider,
  redirect: string,
  code: string,
  verifier: string,
  send: typeof fetch = fetch,
): Promise<{ subject: string; name: string | null }> {
  const agent = { Accept: "application/json", "User-Agent": "ghost-conflict-recon-storm" };
  const read = async (what: string, response: Response) => {
    if (!response.ok) throw new Error(`${p.id} ${what} failed with ${response.status}`);
    return (await response.json()) as Record<string, unknown>;
  };
  const { access_token: token } = await read(
    "token exchange",
    await send(p.token, {
      method: "POST",
      headers: agent,
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirect,
        client_id: p.clientId,
        client_secret: p.clientSecret,
        code_verifier: verifier,
      }),
    }),
  );
  if (typeof token !== "string") throw new Error(`${p.id} sent no access token`);
  const profile = await read(
    "profile request",
    await send(p.profile, { headers: { ...agent, Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) }),
  );
  const { subject, name } = p.person(profile);
  if (typeof subject !== "string" || subject === "") throw new Error(`${p.id} sent no user id`);
  return { subject, name: typeof name === "string" ? name : null };
}
