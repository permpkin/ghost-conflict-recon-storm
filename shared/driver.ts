import type { GameMap, Route } from "./map";
import { angleDelta, clamp, distance2d, headingTo } from "./math";
import { type Nav, navFor, type Point } from "./nav";
import { headingOf } from "./quat";
import { joinRoute, type Leg, nextLeg } from "./route";
import { type Drive, outline, PARKED, type Pose, roomFor, type VehicleKind, VEHICLES } from "./vehicle";

/** Trucks lose speed on anything steeper. */
const MAX_GRADE = 0.28;

/** Ways that are open to a vehicle. */
export const roadsOf = (map: GameMap, kind: VehicleKind) => navFor(map, roomFor(kind), MAX_GRADE);

/** `lock` is the distance needed to turn around in, and `arrive` how close counts as passing a point. */
const STYLE = {
  car: { cruise: 8, lock: 9, arrive: 4.5 },
  truck: { cruise: 6, lock: 15, arrive: 6 },
  tracks: { cruise: 6, lock: 5, arrive: 5 },
} as const;
const BACK_UP = 2;
/** Seconds without getting anywhere before the crew gives the vehicle up. */
const PATIENCE = 40;

export interface Traffic {
  kind: VehicleKind;
  pose: Pose;
}

/** Lead people on foot around parked vehicles and guns that were set up. */
export function closeForWalkers(nav: Nav, cars: readonly Traffic[], guns: readonly Point[]): void {
  nav.setParked(
    [...cars.map((c) => c.pose), ...guns],
    5,
    (x, z) => cars.some((c) => outline(c.pose, c.kind, x, z, 0.42).gap < 0) || guns.some((g) => distance2d(g, { x, z }) < 0.7),
  );
}

/** Lead the driver of such a vehicle around the others. */
export function closeForDrivers(nav: Nav, others: readonly Traffic[], kind: VehicleKind): void {
  const room = roomFor(kind);
  nav.setParked(others.map((o) => o.pose), 5 + room, (x, z) => others.some((o) => outline(o.pose, o.kind, x, z).gap < room));
}

/** An AI at the wheel. It steers by where the vehicle points now, so knocks and flat tyres get corrected. */
export class Driver {
  /** At the end of a one-way route, or hopelessly stuck. */
  finished = false;
  private leg: Leg | null = null;
  private joined = false;
  private path: Point[] = [];
  private replanAt = 0;
  private last: Pose | null = null;
  /** Metres per second, negative in reverse. */
  private speed = 0;
  /** Backing up until this time. */
  private reverseUntil = 0;
  /** Backing up because it got stuck, so finish that whatever the view behind. */
  private freeing = false;
  private forwardUntil = 0;
  private stillSince = 0;
  /** Last place it got away from, and when. */
  private anchor: (Point & { at: number }) | null = null;

  constructor(
    private readonly kind: VehicleKind,
    private readonly nav: Nav,
    private readonly arrive: number = STYLE[VEHICLES[kind].type].arrive,
  ) {}

  /** What is left of the way to the next place. */
  get way(): readonly Point[] {
    return this.path;
  }

  /** Stop following the route for now. It is joined again at the nearest point. */
  pause(): void {
    this.path = [];
    this.replanAt = 0;
    this.anchor = null;
    this.last = null;
    this.speed = 0;
    this.joined = false;
  }

  drive(pose: Pose, route: Route, others: readonly Traffic[], flat: boolean, now: number, dt: number): Drive {
    if (this.finished) return PARKED;
    const yaw = headingOf(pose.q);
    const ahead = { x: -Math.sin(yaw), z: -Math.cos(yaw) };
    if (this.last) {
      const moved = (pose.x - this.last.x) * ahead.x + (pose.z - this.last.z) * ahead.z;
      // Snapshots don't line up with thoughts, so single steps are uneven.
      this.speed += (moved / dt - this.speed) * 0.4;
    } else {
      this.stillSince = now;
    }
    this.last = pose;
    if (!this.anchor || distance2d(this.anchor, pose) > 3) this.anchor = { x: pose.x, z: pose.z, at: now };
    if (now - this.anchor.at > PATIENCE) this.finished = true;

    const style = STYLE[VEHICLES[this.kind].type];
    if (!this.joined || !this.leg) {
      this.leg = joinRoute(route, pose, this.leg);
      this.joined = true;
    }
    if (distance2d(pose, route.points[this.leg.to]) < this.arrive) this.advance(route);
    if (this.finished) return PARKED;
    if (now >= this.replanAt) this.plan(pose, route, others, now);
    while (this.path.length > 1 && this.passed(pose, this.path[0], this.path[1])) this.path.shift();
    const [next, after] = this.path;
    if (!next) {
      this.stillSince = now;
      return PARKED;
    }

    const off = angleDelta(yaw, headingTo(pose, next));
    const gap = distance2d(pose, next);
    const half = VEHICLES[this.kind].hull.half.z;
    const open = (way: number) => {
      const d = (half + 1.2) * way;
      return this.nav.isOpen(pose.x + ahead.x * d, pose.z + ahead.z * d, pose.y);
    };

    const backing = now < this.reverseUntil;
    if (Math.abs(this.speed) > 0.25) this.stillSince = now;
    if (now - this.stillSince > 1.5) {
      // Pushing against something, so try the other way.
      this.reverseUntil = backing ? 0 : now + BACK_UP;
      this.forwardUntil = backing ? now + BACK_UP : 0;
      this.stillSince = now;
      this.freeing = true;
    } else if (backing && !this.freeing && (Math.abs(off) < 0.4 || !open(-1))) {
      this.reverseUntil = 0;
      this.forwardUntil = now + BACK_UP;
    } else if (!backing && now > this.forwardUntil && open(-1)) {
      const tooTight = Math.abs(off) > 0.9 && gap < style.lock;
      if (tooTight || (Math.abs(off) > 0.6 && !open(1))) {
        this.reverseUntil = now + BACK_UP;
        this.freeing = false;
      }
    }

    if (now < this.reverseUntil) {
      return { throttle: clamp((-2.5 - this.speed) * 0.6, -1, 0.6), steer: Math.sign(off), handbrake: false };
    }
    const corner = (turn: number) => style.cruise * (flat ? 0.6 : 1) * clamp(1.15 - Math.abs(turn), 0.3, 1);
    const bend = after ? corner(angleDelta(headingTo(pose, next), headingTo(next, after))) : corner(route.end === "stay" ? 2 : 0.7);
    // Brake in time for the next bend.
    const want = Math.min(corner(off), Math.hypot(bend, Math.sqrt(4 * gap)));
    return { throttle: clamp((want - this.speed) * 0.6, -0.8, 1), steer: clamp(-off * 1.8, -1, 1), handbrake: false };
  }

  private advance(route: Route): void {
    this.leg = nextLeg(route, this.leg!);
    this.finished = this.leg === null;
    this.replanAt = 0;
  }

  /** Close to a corner of the path, or already beyond it. */
  private passed(at: Point, corner: Point, after: Point): boolean {
    if (distance2d(at, corner) < 3) return true;
    const [dx, dz] = [after.x - corner.x, after.z - corner.z];
    return distance2d(at, corner) < 6 && (at.x - corner.x) * dx + (at.z - corner.z) * dz > 0;
  }

  private plan(pose: Pose, route: Route, others: readonly Traffic[], now: number): void {
    this.replanAt = now + 2;
    closeForDrivers(this.nav, others, this.kind);
    const path = this.nav.findPath(pose, route.points[this.leg!.to]);
    if (path) this.path = path;
    // Something closed off this point, so carry on to the one after. A lone point is
    // where the squad was last reported, so wait for a better report.
    else if (route.points.length > 1) this.advance(route);
  }
}
