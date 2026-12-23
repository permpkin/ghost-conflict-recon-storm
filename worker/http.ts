export const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
export const fail = (status: number, ...problems: string[]) => json({ problems }, status);

/** Browsers always send Origin with sockets and writes, so this stops other sites from acting for a visitor. */
export function fromElsewhere(request: Request, url: URL): boolean {
  const origin = request.headers.get("Origin");
  return origin !== null && (!URL.canParse(origin) || new URL(origin).host !== url.host);
}

export const addressOf = (request: Request) => request.headers.get("CF-Connecting-IP") ?? "local";

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const newKey = (bytes = 32) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
export const sha256 = async (text: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
export const hash = async (text: string) => hex(await sha256(text));

/** Compares in constant time. Both sides are hashes of the same length. */
export function sameText(a: string, b: string): boolean {
  const [x, y] = [a, b].map((t) => new TextEncoder().encode(t));
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y);
}
