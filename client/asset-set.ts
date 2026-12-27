const SETTING = "assets";

export interface AssetSet {
  id: string;
  name: string;
  /** Where its models, motions, pictures and sounds are, named like those `npm run convert` writes. Null is the game's own look and sound. */
  folder: string | null;
}

export const GHOST_RECON = { id: "ghost-recon", name: "Ghost Recon", folder: "/local/ghost-recon" } as const satisfies AssetSet;

/** The ones to pick from under Settings, Game. Whatever a set lacks keeps the game's own look or sound. */
export const ASSET_SETS: readonly AssetSet[] = [{ id: "default", name: "Default", folder: null }, GHOST_RECON];

export const chosenSet = (): AssetSet => {
  const saved = localStorage.getItem(SETTING);
  return ASSET_SETS.find((s) => s.id === saved) ?? GHOST_RECON;
};
/** Only pages loaded after this show it. */
export const chooseSet = (id: string): void => localStorage.setItem(SETTING, id);
