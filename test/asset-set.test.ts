import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ASSET_SETS, chooseSet, chosenSet } from "../client/asset-set";
import { fetchAsset, fetchLevelFile } from "../client/local-files";

const asked: string[] = [];
beforeEach(() => {
  asked.length = 0;
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) });
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return new Response("GRSN and more");
  });
});
afterEach(() => vi.unstubAllGlobals());

test("Ghost Recon is used until another set is chosen, or when the saved one is gone", () => {
  expect(chosenSet().id).toBe("ghost-recon");
  for (const { id } of ASSET_SETS) {
    chooseSet(id);
    expect(chosenSet().id).toBe(id);
  }
  chooseSet("removed");
  expect(chosenSet().id).toBe("ghost-recon");
});

test("the default set loads nothing, but levels still open", async () => {
  expect(await fetchAsset("sounds.bin", "GRSN")).not.toBeNull();
  chooseSet("default");
  expect(await fetchAsset("sounds.bin", "GRSN")).toBeNull();
  expect(await fetchLevelFile("M01.bin", "GRSN")).not.toBeNull();
  expect(asked).toEqual(["/local/ghost-recon/sounds.bin", "/local/ghost-recon/levels/M01.bin"]);
});
