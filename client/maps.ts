import type { MapFile } from "../shared/map-file";
import { BUILT_IN, BUILT_IN_IDS, isBuiltIn } from "../shared/maps";
import type { MapInfo, SavedMap } from "../shared/protocol";

/** A request the server answered with reasons for its author. */
export class MapError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join(". "));
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/maps${path}`, init);
  if (response.ok) return (await response.json()) as T;
  const body = (await response.json().catch(() => null)) as { problems?: string[] } | null;
  throw new MapError(body?.problems ?? [`The server answered with an error (${response.status})`]);
}

export const listMaps = () => call<MapInfo[]>("");
export const fetchMap = async (id: string): Promise<MapFile> => (isBuiltIn(id) ? BUILT_IN[id]() : call<MapFile>(`/${id}`));

/** Keys that let this browser change the maps it saved. */
const KEYS = "mapKeys";
const keys = (): Record<string, string> => JSON.parse(localStorage.getItem(KEYS) ?? "{}") as Record<string, string>;
export const isMine = (id: string) => Object.hasOwn(keys(), id);

/** Save a new map, or a new version of one this browser made. Returns its id. */
export async function saveMap(file: MapFile, id: string | null): Promise<string> {
  const key = id === null ? undefined : keys()[id];
  const headers = { "Content-Type": "application/json", ...(key && { "X-Map-Key": key }) };
  const saved = await call<SavedMap>(key ? `/${id}` : "", { method: key ? "PUT" : "POST", headers, body: JSON.stringify(file) });
  localStorage.setItem(KEYS, JSON.stringify({ ...keys(), [saved.id]: saved.key }));
  return saved.id;
}

export async function deleteMap(id: string): Promise<void> {
  await call(`/${id}`, { method: "DELETE", headers: { "X-Map-Key": keys()[id] ?? "" } });
  const { [id]: _gone, ...rest } = keys();
  localStorage.setItem(KEYS, JSON.stringify(rest));
}

/** Fill a menu with built-in and saved maps. Built-in ones appear at once. */
export async function fillMapMenu(select: HTMLSelectElement, chosen: string | null): Promise<void> {
  const group = (label: string, maps: { id: string; name: string }[]) => {
    const g = document.createElement("optgroup");
    g.label = label;
    g.append(...maps.map(({ id, name }) => new Option(name, id)));
    return g;
  };
  const builtIn = group("Built in", BUILT_IN_IDS.map((id) => ({ id, name: BUILT_IN[id]().name })));
  select.replaceChildren(builtIn);
  if (chosen !== null) select.value = chosen;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
  const saved = await listMaps();
  if (saved.length === 0) return;
  const current = select.value;
  select.replaceChildren(
    builtIn,
    ...[group("My maps", saved.filter((m) => isMine(m.id))), group("Player maps", saved.filter((m) => !isMine(m.id)))].filter(
      (g) => g.children.length > 0,
    ),
  );
  select.value = chosen ?? current;
  // A linked map may be older than the ones listed.
  if (select.selectedIndex >= 0 || chosen === null) return;
  select.append(new Option("Linked map", chosen));
  select.value = chosen;
}
