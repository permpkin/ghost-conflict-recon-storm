import type { MadeEntry } from "../shared/level-source";
import { call } from "./api";

/** Levels from the 3D level editor, which only a game started at home keeps. */
export const listMade = () => call<MadeEntry[]>("/levels");

export async function fetchMade(id: string): Promise<ArrayBuffer> {
  const response = await fetch(`/api/levels/${id}`);
  if (!response.ok) throw new Error(response.status === 404 ? "That level no longer exists" : "The level couldn't be loaded");
  return response.arrayBuffer();
}

export async function saveMade(id: string, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
  await call(`/levels/${id}`, { method: "PUT", headers: { "Content-Type": "application/octet-stream" }, body: bytes });
}

export const deleteMade = (id: string) => call(`/levels/${id}`, { method: "DELETE" });

