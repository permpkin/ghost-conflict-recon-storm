import { cleanName, type Me } from "../shared/protocol";
import { fail, hash, json, newKey, sha256 } from "./http";
import type { Env } from "./index";
import { authorizeUrl, identify, providers } from "./providers";
import { safeReturn } from "./return";

export interface Account {
  id: string;
  name: string;
  banned: boolean;
}

const LOGIN_SECONDS = 30 * 24 * 3600;
/** Time to finish signing in on the provider's page. */
const ATTEMPT_SECONDS = 600;

// -- Cookies -----------------------------------------------------------------

/** The __Host- prefix stops other subdomains from planting a cookie. It needs HTTPS, which local play lacks. */
const cookieName = (url: URL, name: string) => (url.protocol === "https:" ? `__Host-${name}` : name);

function readCookie(request: Request, url: URL, name: string): string | null {
  const wanted = `${cookieName(url, name)}=`;
  const found = (request.headers.get("Cookie") ?? "").split(/;\s*/).find((c) => c.startsWith(wanted));
  return found ? found.slice(wanted.length) : null;
}

function setCookie(headers: Headers, url: URL, name: string, value: string, seconds: number): void {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  headers.append(
    "Set-Cookie",
    `${cookieName(url, name)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${secure}`,
  );
}

// -- Accounts ----------------------------------------------------------------

export async function accountOf(request: Request, env: Env): Promise<Account | null> {
  const token = readCookie(request, new URL(request.url), "login");
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT accounts.id, accounts.name, accounts.banned_at FROM logins JOIN accounts ON accounts.id = logins.account
     WHERE logins.token_hash = ? AND logins.expires_at > ?`,
  )
    .bind(await hash(token), Date.now())
    .first<{ id: string; name: string; banned_at: number | null }>();
  return row && { id: row.id, name: row.name, banned: row.banned_at !== null };
}

/** Find or create the account, then sign this browser in to it. */
async function signIn(env: Env, headers: Headers, url: URL, provider: string, subject: string, name: string | null) {
  const now = Date.now();
  const account = await env.DB.prepare(
    `INSERT INTO accounts (id, provider, subject, name, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (provider, subject) DO UPDATE SET name = ?4 RETURNING id`,
  )
    .bind(crypto.randomUUID(), provider, subject, cleanName(name), now)
    .first<{ id: string }>();
  if (!account) throw new Error("Account wasn't saved");
  const token = newKey();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM logins WHERE expires_at <= ?").bind(now),
    env.DB.prepare("INSERT INTO logins (token_hash, account, expires_at) VALUES (?, ?, ?)").bind(
      await hash(token),
      account.id,
      now + LOGIN_SECONDS * 1000,
    ),
  ]);
  setCookie(headers, url, "login", token, LOGIN_SECONDS);
}

// -- Requests ----------------------------------------------------------------

/** Test accounts on a developer's own machine. The setting is never deployed, and the address can't be faked there. */
const allowsTestAccounts = (env: Env, url: URL) =>
  env.TEST_ACCOUNTS === "true" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");

export async function handleMe(request: Request, env: Env, url: URL): Promise<Response> {
  const account = await accountOf(request, env);
  const ways = providers(env).map(({ id, label }) => ({ id, label }));
  if (allowsTestAccounts(env, url)) ways.push({ id: "test", label: "a test account" });
  return json({ account: account && { name: account.name }, providers: ways } satisfies Me);
}

export async function handleSignOut(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== "POST") return fail(405, "Method not allowed");
  const token = readCookie(request, url, "login");
  if (token) await env.DB.prepare("DELETE FROM logins WHERE token_hash = ?").bind(await hash(token)).run();
  const response = json({});
  setCookie(response.headers, url, "login", "", 0);
  return response;
}

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function redirect(to: string): Response {
  return new Response(null, { status: 302, headers: { Location: to, "Cache-Control": "no-store" } });
}

/** `/auth/:provider/start` and `/auth/:provider/callback`. */
export async function handleAuth(request: Request, env: Env, url: URL, id: string, step: string): Promise<Response> {
  if (request.method !== "GET") return fail(405, "Method not allowed");
  const next = safeReturn(url.searchParams.get("next"), url);
  if (id === "test" && step === "start" && allowsTestAccounts(env, url)) {
    const response = redirect(next);
    const name = cleanName(url.searchParams.get("as") ?? "Tester");
    await signIn(env, response.headers, url, "test", name, name);
    return response;
  }
  const provider = providers(env).find((p) => p.id === id);
  if (!provider) return fail(404, "This way to sign in isn't set up");
  const callback = `${url.origin}/auth/${id}/callback`;

  if (step === "start") {
    const [state, verifier] = [newKey(16), newKey()];
    const response = redirect(authorizeUrl(provider, callback, state, base64url(await sha256(verifier))));
    // The cookie ties the answer to the browser that asked.
    setCookie(response.headers, url, "attempt", [state, verifier, encodeURIComponent(next)].join(":"), ATTEMPT_SECONDS);
    return response;
  }

  const [state, verifier, back = ""] = (readCookie(request, url, "attempt") ?? "").split(":");
  const code = url.searchParams.get("code");
  const done = safeReturn(decodeURIComponent(back), url);
  const failed = (why: string) => {
    const to = new URL(done, url.origin);
    to.searchParams.set("signin", why);
    const response = redirect(to.pathname + to.search);
    setCookie(response.headers, url, "attempt", "", 0);
    return response;
  };
  if (!state || !verifier || url.searchParams.get("state") !== state) return failed("expired");
  if (!code) return failed("cancelled");
  try {
    const { subject, name } = await identify(provider, callback, code, verifier);
    const response = redirect(done);
    setCookie(response.headers, url, "attempt", "", 0);
    await signIn(env, response.headers, url, id, subject, name);
    return response;
  } catch (error) {
    console.error("Sign-in failed", error);
    return failed("failed");
  }
}
