import { describe, expect, it, vi } from "vitest";
import { authorizeUrl, identify, providers } from "../worker/providers";
import { safeReturn } from "../worker/return";

const settings = { DISCORD_CLIENT_ID: "id", DISCORD_CLIENT_SECRET: "secret", GOOGLE_CLIENT_ID: "only half set" };
const callback = "https://game.example/auth/discord/callback";

describe("sign-in", () => {
  it("offers only providers that are fully set up", () => {
    expect(providers(settings).map((p) => p.id)).toEqual(["discord"]);
    expect(providers({})).toEqual([]);
  });

  it("asks for the least access, and never puts the secret in the address", () => {
    const url = new URL(authorizeUrl(providers(settings)[0], callback, "state", "challenge"));
    expect(url.origin).toBe("https://discord.com");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code", client_id: "id", redirect_uri: callback, scope: "identify",
      state: "state", code_challenge: "challenge", code_challenge_method: "S256",
    });
  });

  it("trades the code for the person's id and name", async () => {
    const send = vi.fn(async (url: string | URL | Request, _init?: RequestInit) =>
      String(url).endsWith("/token")
        ? Response.json({ access_token: "abc" })
        : Response.json({ id: "42", username: "pete", global_name: "Pete" }),
    );
    expect(await identify(providers(settings)[0], callback, "code", "verifier", send)).toEqual({ subject: "42", name: "Pete" });
    const body = send.mock.calls[0][1]!.body as URLSearchParams;
    expect(Object.fromEntries(body)).toMatchObject({ code: "code", code_verifier: "verifier", client_secret: "secret" });
    expect(send.mock.calls[1][1]!.headers).toMatchObject({ Authorization: "Bearer abc" });
  });

  it("fails when the provider refuses or sends no id", async () => {
    const [discord] = providers(settings);
    const refuse = async () => new Response("no", { status: 400 });
    await expect(identify(discord, callback, "c", "v", refuse)).rejects.toThrow("400");
    const blank = async () => Response.json({ access_token: "abc" });
    await expect(identify(discord, callback, "c", "v", blank)).rejects.toThrow("no user id");
  });

  it("only sends people back to this site", () => {
    const url = new URL("https://game.example/auth/discord/start");
    expect(safeReturn("/?room=ABCD&invite=x", url)).toBe("/?room=ABCD&invite=x");
    for (const bad of [null, "https://evil.example/", "//evil.example", "/\\evil.example", "/.//evil.example", "javascript:alert(1)"]) {
      expect(safeReturn(bad, url), String(bad)).toBe("/");
    }
  });
});
