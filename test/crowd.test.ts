import { describe, expect, it } from "vitest";
import { concerns, Feed, rateFor, type Subject, type Viewpoint } from "../shared/interest";
import { buildMap } from "../shared/map-build";
import { BUILT_IN, BUILT_IN_IDS } from "../shared/maps";
import { distance2d, seededRandom } from "../shared/math";
import { NavGrid } from "../shared/nav";
import { matchSize, type SoldierRow } from "../shared/protocol";
import { type Input, Life } from "../shared/soldier";
import { Timeline } from "../shared/timeline";
import { World } from "../shared/world";

const desert = buildMap(BUILT_IN.desert());
const still = (seq: number, more: Partial<Input> = {}): Input => ({ seq, mx: 0, mz: 0, yaw: 0, pitch: 0, buttons: 0, stance: 0, ...more });
const eye: Viewpoint = { x: 0, z: 0, yaw: 0, team: 0, aiming: false, hosting: false };

describe("updates by distance", () => {
  const foe = (x: number, z: number) => ({ x, z, team: 1 as const });

  it("come less often further away, and at full rate along the line of fire and for the AI host", () => {
    const rates = [10, 60, 120, 200].map((d) => rateFor(eye, foe(d, 0), 16));
    expect(rates).toEqual([2, 4, 8, 16]);
    expect(rateFor({ ...eye, aiming: true }, foe(10, -200), 16)).toBe(2);
    expect(rateFor({ ...eye, aiming: true }, foe(0, 200), 16)).toBe(16);
    expect(rateFor({ ...eye, hosting: true }, foe(200, 0), 16)).toBe(2);
    expect(rateFor(eye, { ...foe(30, 0), team: 0 }, 16)).toBe(4);
    // Someone on the edge of a ring keeps the rate they had.
    expect(rateFor(eye, foe(47, 0), 2)).toBe(2);
    expect(rateFor(eye, foe(47, 0), 4)).toBe(4);
  });

  /** Someone running past at 6 m/s, as one player gets to see them. */
  function follow(xAt: (tick: number) => number, eyeAt: (tick: number) => Viewpoint) {
    const feed = new Feed();
    const timeline = new Timeline();
    const errors: number[] = [];
    let sent = 0;
    for (let tick = 2; tick < 900; tick += 2) {
      const x = xAt(tick);
      const row = [0, x, 0, 0, 0, 0, 0, 0, 0, 100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0] as SoldierRow;
      const subject: Subject = { id: 0, team: 1, x, z: 0, text: JSON.stringify(row).slice(0, -1), urgent: "", blank: false };
      const s = JSON.parse(feed.due([subject], eyeAt(tick), tick)) as never[];
      sent += s.length;
      timeline.add({ t: "snap", tick, s, v: [], g: [] });
      // The view on screen, 3.5 ticks behind. The server then looks the target up where it was that long ago.
      const view = tick - 3.5;
      if (view < 10) continue;
      const { a, b, t } = timeline.soldiersAt(view)[0];
      errors.push(Math.abs(a[1] + (b[1] - a[1]) * t - xAt(view - feed.lagOf(0, view))));
    }
    return { worst: Math.max(...errors), sent };
  }

  it("draw everyone exactly where the server looks when a shot comes in, also while the rate changes", () => {
    const near = follow((t) => t * 0.2, () => ({ ...eye, x: 90 }));
    expect(near.worst).toBeLessThan(0.01);
    // Toggling aim keeps changing the rate.
    const aimed = follow((t) => 60 + t * 0.2, (t) => ({ ...eye, yaw: -Math.PI / 2, aiming: t % 100 < 40 }));
    expect(aimed.worst).toBeLessThan(0.01);
    const far = follow((t) => 200 + t * 0.2, () => eye);
    expect(far.worst).toBeLessThan(0.01);
    expect(far.sent).toBeLessThan(900 / 16 + 12);
  });

  it("cost nothing while nobody moves, and don't blur someone who sets off again", () => {
    const { worst, sent } = follow((t) => 100 + Math.max(0, t - 600) * 0.2, () => eye);
    expect(worst).toBeLessThan(0.01);
    expect(sent).toBeLessThan(60);
  });

  it("leave out distant shots, except the player's own and those that pass close by", () => {
    const shot = (id: number, x0: number, x1: number, z: number) =>
      ({ k: "shot" as const, id, from: [x0, 1, z] as [number, number, number], to: [x1, 1, z] as [number, number, number], hit: "none" });
    expect(concerns(shot(1, 300, 400, 0), eye, 2)).toBe(false);
    expect(concerns(shot(2, 300, 400, 0), eye, 2)).toBe(true);
    expect(concerns(shot(1, -200, 200, 5), eye, 2)).toBe(true);
    expect(concerns({ k: "down", id: 1, by: 3, dead: true, zone: "body" }, eye, 2)).toBe(true);
  });
});

describe("large matches", () => {
  const crowd = (mode: "coop" | "waves" | "versus", size: 8 | 64, map = desert) => new World(mode, seededRandom(4), map, false, size);

  it("takes only sizes that suit the mode", () => {
    expect([matchSize("versus", "64"), matchSize("versus", "4"), matchSize("coop", "32"), matchSize("coop", "1000"), matchSize("waves", null)]).toEqual([64, 8, 32, 4, 4]);
  });

  it("holds 64 players in versus, 32 a side, each with a soldier", () => {
    const w = crowd("versus", 64);
    for (let i = 1; i <= 64; i++) expect(w.addPlayer(i, `P${i}`)).toBe(true);
    expect(w.addPlayer(65, "late")).toBe(false);
    expect(w.playerList().filter((p) => p.team === 1)).toHaveLength(32);
    expect(new Set(w.soldiers.map((s) => s.controller)).size).toBe(64);
  });

  it.each(BUILT_IN_IDS)("starts every squad apart, on open ground with a way out, on %s", (id) => {
    const map = buildMap(BUILT_IN[id]());
    const w = crowd("versus", 64, map);
    const reachable = new NavGrid(w.map).reachable(map.spawns[0]);
    for (const s of w.soldiers) {
      expect(reachable(s.body, 1), `${s.name} at ${s.body.x}, ${s.body.z}`).toBe(true);
      expect(w.soldiers.some((o) => o !== s && distance2d(o.body, s.body) < 1)).toBe(false);
    }
    const spread = (team: number) => Math.max(...w.soldiers.filter((s) => s.team === team).map((s) => distance2d(s.body, map.spawns[team])));
    expect(Math.max(spread(0), spread(1))).toBeLessThan(45);
  });

  it("adds enemies for larger co-op squads and waves", () => {
    const enemies = (w: World) => w.soldiers.filter((s) => s.team === 1);
    expect(enemies(crowd("coop", 8)).length).toBeGreaterThan(enemies(new World("coop", seededRandom(4), desert)).length);
    expect(enemies(crowd("coop", 64)).length).toBeLessThanOrEqual(64);
    expect(enemies(crowd("coop", 64)).every((s) => s.zone)).toBe(true);
    expect(enemies(crowd("waves", 64))).toHaveLength(64);
  });

  it("keeps orders and markers inside the squad", () => {
    const w = crowd("versus", 8);
    const big = crowd("versus", 64);
    expect(w.soldiers.filter((s) => s.squad === 0)).toHaveLength(8);
    big.addPlayer(1, "A", 0);
    big.addPlayer(2, "B", 0);
    const stranger = big.soldiers.find((s) => s.team === 0 && s.squad === 3)!;
    big.setOrder(1, "hold", null);
    big.setOrder(1, "hold", stranger.id);
    expect(big.soldiers.filter((s) => s.order.kind === "hold").every((s) => s.team === 0 && s.squad === 0)).toBe(true);
    expect(stranger.order.kind).toBe("follow");
    big.placeMark(1, { x: 0, y: 0, z: 30 }, null);
    expect(big.marksFor(2)).toHaveLength(1);
    // Moving to another squad brings that one's orders and markers.
    expect(big.switchSoldier(2, stranger.id)).toBe(true);
    expect(big.marksFor(2)).toHaveLength(0);
    expect(big.orderRows(2).every(([id]) => big.soldiers[id].squad === 3)).toBe(true);
  });

  it("takes inputs that come three at a time and moves the player evenly", () => {
    const w = crowd("coop", 64);
    w.addPlayer(1, "A");
    const { body } = w.soldiers[w.players.get(1)!.soldier!];
    const steps: number[] = [];
    let seq = 0;
    for (let i = 0; i < 60; i++) {
      if (i % 3 === 0) w.queueInputs(1, [1, 2, 3].map(() => still(++seq, { mz: 1, yaw: Math.PI })), w.tick);
      const before = { ...body };
      w.step();
      if (i > 30) steps.push(distance2d(before, body));
    }
    expect(Math.min(...steps)).toBeGreaterThan(0.05);
    expect(Math.max(...steps) - Math.min(...steps)).toBeLessThan(0.03);
  });

  it("rewinds a distant runner to where the shooter saw them", () => {
    const w = new World("versus", seededRandom(2), desert, false, 8);
    w.addPlayer(1, "A", 0);
    w.addPlayer(2, "B", 1);
    const [me, foe] = [1, 2].map((id) => w.soldiers[w.players.get(id)!.soldier!]);
    // Whoever runs AI gets everything at full rate, so leave none.
    for (const s of w.soldiers) if (s !== me && s !== foe) s.life = Life.Dead;
    Object.assign(me.body, { x: 84, y: 0, z: 84 });
    const timeline = new Timeline();
    let checked = 0;
    for (let i = 1; i < 240; i++) {
      Object.assign(foe.body, { x: -84 + i * 0.2, z: -84, vx: 6 });
      w.queueInput(2, still(i), w.tick);
      w.step();
      // Keep them in view, whatever stands in between.
      w["sightings"]["lastSeen"][0].set(foe.id, w.tick);
      if (w.tick % 2 === 0) {
        const { s, v } = w.rowsDue(1, w.viewpoint(1));
        timeline.add({ t: "snap", tick: w.tick, s: JSON.parse(s), v: JSON.parse(v), g: [] });
      }
      if (i < 120) continue;
      const view = w.tick - 5;
      const { a, b, t } = timeline.soldiersAt(view)[foe.id];
      const shown = a[1] + (b[1] - a[1]) * t;
      expect(foe.body.x - shown, "they are well past that by now").toBeGreaterThan(3);
      // History is kept per tick, so up to half a tick off.
      expect(Math.abs(w["rewind"](view, 1).targets.get(foe.id)!.x - shown)).toBeLessThan(0.15);
      checked++;
    }
    expect(checked).toBeGreaterThan(100);
  });
});
