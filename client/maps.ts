import type { SavedFile } from "../shared/map-file";
import { BUILT_IN, BUILT_IN_IDS, isBuiltIn, SANDBOX_ID, sandboxMap } from "../shared/maps";
import type { MapInfo, SavedMap } from "../shared/protocol";
import { ApiError, call } from "./api";
import { listLevels } from "./local-files";

/** Keys for maps this browser saved without an account. */
const KEYS = "mapKeys";
const keys = (): Record<string, string> => JSON.parse(localStorage.getItem(KEYS) ?? "{}") as Record<string, string>;

/** Public maps and our own, whether they belong to our account or to this browser. */
export async function listMaps(): Promise<MapInfo[]> {
  const held = keys();
  const maps = await call<MapInfo[]>(`/maps?${new URLSearchParams({ ids: Object.keys(held).join(",") })}`);
  return maps.map((m) => ({ ...m, mine: m.mine || (!m.owned && Object.hasOwn(held, m.id)) }));
}

export const fetchMap = async (id: string): Promise<SavedFile> =>
  id === SANDBOX_ID ? sandboxMap() : isBuiltIn(id) ? BUILT_IN[id]() : call<SavedFile>(`/maps/${id}`);

/** Save a new map, or a new version of `id`. */
export async function saveMap(file: SavedFile, id: string | null): Promise<SavedMap> {
  const send = (method: string, path: string, key: string) =>
    call<SavedMap>(`/maps${path}`, {
      method,
      headers: { "Content-Type": "application/json", "X-Map-Key": key },
      body: JSON.stringify(file),
    });
  const saved = await (id === null
    ? send("POST", "", "")
    : send("PUT", `/${id}`, keys()[id] ?? "").catch((error: unknown) => {
        // It was deleted elsewhere, so keep the work as a new map.
        if (error instanceof ApiError && error.status === 404) return send("POST", "", "");
        throw error;
      }));
  localStorage.setItem(KEYS, JSON.stringify({ ...keys(), [saved.id]: saved.key }));
  return saved;
}

export async function deleteMap(id: string): Promise<void> {
  await call(`/maps/${id}`, { method: "DELETE", headers: { "X-Map-Key": keys()[id] ?? "" } });
  const { [id]: _gone, ...rest } = keys();
  localStorage.setItem(KEYS, JSON.stringify(rest));
}

export const reportMap = (id: string) => call(`/maps/${id}`, { method: "POST" });

/** Fill a menu with built-in and saved maps. Built-in ones appear at once. Returns the saved ones. */
export async function fillMapMenu(select: HTMLSelectElement, chosen: string | null): Promise<MapInfo[]> {
  const group = (label: string, maps: { id: string; name: string }[]) => {
    const g = document.createElement("optgroup");
    g.label = label;
    g.append(...maps.map(({ id, name }) => new Option(name, id)));
    return g;
  };
  const builtIn = group("Built in", BUILT_IN_IDS.map((id) => ({ id, name: BUILT_IN[id]().name })));
  const testing = group("Testing", [{ id: SANDBOX_ID, name: sandboxMap().name }]);
  select.replaceChildren(builtIn, testing);
  if (chosen !== null) select.value = chosen;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
  const [saved, levels] = await Promise.all([listMaps(), listLevels()]);
  const current = select.value;
  const games = [...Map.groupBy(levels, (l) => l.game ?? "Ghost Recon")].map(([game, list]) => group(game, list));
  const groups = [testing, ...games, group("My maps", saved.filter((m) => m.mine)), group("Player maps", saved.filter((m) => !m.mine))];
  select.replaceChildren(builtIn, ...groups.filter((g) => g.children.length > 0));
  select.value = chosen ?? current;
  // A linked map may be unlisted, or older than the ones listed.
  if (select.selectedIndex < 0 && chosen !== null) {
    select.append(new Option("Linked map", chosen));
    select.value = chosen;
  }
  return saved;
}
