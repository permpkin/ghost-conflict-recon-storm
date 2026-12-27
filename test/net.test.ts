import { afterEach, describe, expect, it, vi } from "vitest";
import { Connection, type NetHandlers } from "../client/net";
import { AS_MADE } from "../shared/conditions";
import { STANDARD } from "../shared/loadout";
import { buildMap } from "../shared/map-build";
import { BUILT_IN } from "../shared/maps";
import { Scenery } from "../shared/scenery";

afterEach(() => vi.unstubAllGlobals());

describe("joining a match", () => {
  it("puts snapshots together that came while the map was still opening", async () => {
    const socket = new EventTarget();
    vi.stubGlobal("location", { href: "http://localhost/", protocol: "http:" });
    vi.stubGlobal("WebSocket", class { constructor() { return Object.assign(socket, { close() {}, send() {} }); } });
    const file = BUILT_IN.desert();
    let open = () => {};
    const events: string[] = [];
    const ignore = () => {};
    const handlers: NetHandlers = {
      map: () => new Promise((done) => (open = () => done(new Scenery(buildMap(file))))),
      roster: ignore, recruits: ignore, own: ignore, welcome: ignore, result: ignore, notice: ignore, props: ignore, closed: ignore, recorded: ignore,
      events: (list) => events.push(...list.map((e) => e.k)),
    };
    const net = new Connection({ room: "r", mode: "coop", name: "T", map: "desert", visit: "v" as never, invite: "", size: null, roles: [], conditions: AS_MADE, wind: { speed: null, toward: null }, squads: 1, difficulty: "normal", team: null, ownSquad: false, commanders: true, command: false, outfits: STANDARD }, handlers);
    const say = (m: object) => socket.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(m) }));
    say({ t: "welcome", you: 2, room: "r", mode: "coop", size: 4, difficulty: "normal", open: false, invite: "", map: file });
    say({ t: "roster", round: 1, soldiers: [] });
    say({ t: "snap", tick: 1, s: [], v: [], g: [], hosts: [1, 1], phase: "playing", e: [{ k: "boom" }, { k: "dig", rows: [] }] });
    say({ t: "snap", tick: 2, s: [], v: [] });
    say({ t: "snap", tick: 3, s: [], v: [], g: [], e: [{ k: "boom" }] });
    open();
    await vi.waitFor(() => expect(net.latest?.tick).toBe(3));
    expect(net.latest?.hosts).toEqual([1, 1]);
    expect(events).toEqual(["dig", "boom"]);
    socket.dispatchEvent(Object.assign(new Event("close"), { reason: "" }));
  });
});
