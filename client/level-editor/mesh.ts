import type { Face, LevelSource } from "../../shared/level-source";

type Place = readonly [x: number, y: number, z: number];
/** What a change replaced: the old places of points and the old faces. */
interface Step<Extra> {
  points: Map<number, Place>;
  faces: Map<number, Face | null>;
  extra: Extra;
}

const HISTORY = 200;

/**
 * The polygons being edited, with undo. Faces are never changed in place, only replaced. Every change belongs between
 * `begin` and `end`. `extra` is anything else that undo should bring back.
 */
export class EditMesh<Extra = null> {
  readonly points: number[] = [];
  /** By number. Null for those that were deleted, so that numbers stay the same. */
  readonly faces: (Face | null)[] = [];
  /** The faces at each point. */
  private readonly around: Set<number>[] = [];
  private step: Step<Extra> | null = null;
  private past: Step<Extra>[] = [];
  private future: Step<Extra>[] = [];

  constructor(
    source: Pick<LevelSource, "points" | "faces">,
    public extra: Extra,
    /** Told which faces look different. */
    private readonly changed: (faces: Set<number>) => void = () => {},
  ) {
    for (let i = 0; i < source.points.length; i += 3) this.addPoint(source.points[i], source.points[i + 1], source.points[i + 2]);
    source.faces.forEach((f, i) => {
      this.faces.push(f);
      for (const c of f.corners) this.around[c].add(i);
    });
  }

  // -- Reading -------------------------------------------------------------------

  /** Numbers of the faces that are there. */
  *live(): Generator<number> {
    for (let i = 0; i < this.faces.length; i++) if (this.faces[i]) yield i;
  }

  facesAt(point: number): ReadonlySet<number> {
    return this.around[point];
  }

  face(i: number): Face {
    const f = this.faces[i];
    if (!f) throw new Error(`Face ${i} was deleted`);
    return f;
  }

  at(point: number): [number, number, number] {
    const p = point * 3;
    return [this.points[p], this.points[p + 1], this.points[p + 2]];
  }

  /** The faces that have a side between two points. */
  along(a: number, b: number): number[] {
    return [...this.around[a]].filter((i) => {
      const { corners } = this.face(i);
      return corners.some((c, k) => {
        const next = corners[(k + 1) % corners.length];
        return (c === a && next === b) || (c === b && next === a);
      });
    });
  }

  /** Only what is used, numbered anew. */
  toSource(): Pick<LevelSource, "points" | "faces"> {
    const numbers = new Map<number, number>();
    const points: number[] = [];
    const faces = this.faces.filter((f) => f !== null).map((f) => ({
      ...f,
      corners: f.corners.map((c) => {
        let n = numbers.get(c);
        if (n === undefined) {
          numbers.set(c, (n = numbers.size));
          points.push(...this.at(c));
        }
        return n;
      }),
    }));
    return { points, faces };
  }

  // -- Changing ------------------------------------------------------------------

  begin(): void {
    if (this.step) throw new Error("A change is already under way");
    this.step = { points: new Map(), faces: new Map(), extra: this.extra };
  }

  /** Keep the change, unless nothing did. */
  end(): void {
    const { step } = this;
    if (!step) return;
    this.step = null;
    if (step.points.size === 0 && step.faces.size === 0 && step.extra === this.extra) return;
    this.past.push(step);
    if (this.past.length > HISTORY) this.past.shift();
    this.future = [];
    this.tell(step);
  }

  /** Go back to how it was at `begin`. */
  cancel(): void {
    const { step } = this;
    if (!step) return;
    this.step = null;
    this.swap(step);
    this.tell(step);
  }

  /** Run a change as one step. If it fails, nothing changes. */
  change<T>(run: () => T): T {
    this.begin();
    try {
      const result = run();
      this.end();
      return result;
    } catch (error) {
      this.cancel();
      throw error;
    }
  }

  get isChanging(): boolean {
    return this.step !== null;
  }

  addPoint(x: number, y: number, z: number): number {
    this.points.push(x, y, z);
    return this.around.push(new Set()) - 1;
  }

  movePoint(i: number, x: number, y: number, z: number): void {
    const { step } = this;
    if (!step) throw new Error("No change is under way");
    if (!step.points.has(i)) step.points.set(i, this.at(i));
    this.points[i * 3] = x;
    this.points[i * 3 + 1] = y;
    this.points[i * 3 + 2] = z;
  }

  addFace(face: Face): number {
    const i = this.faces.push(null) - 1;
    this.setFace(i, face);
    return i;
  }

  /** Replace a face, or delete it with null. */
  setFace(i: number, face: Face | null): void {
    const { step } = this;
    if (!step) throw new Error("No change is under way");
    if (!step.faces.has(i)) step.faces.set(i, this.faces[i]);
    this.put(i, face);
  }

  private put(i: number, face: Face | null): void {
    for (const c of this.faces[i]?.corners ?? []) this.around[c].delete(i);
    this.faces[i] = face;
    for (const c of face?.corners ?? []) this.around[c].add(i);
  }

  /** Swap what a step holds with what is there now. */
  private swap(step: Step<Extra>): void {
    for (const [i, place] of step.points) {
      step.points.set(i, this.at(i));
      this.points.splice(i * 3, 3, ...place);
    }
    for (const [i, face] of step.faces) {
      step.faces.set(i, this.faces[i]);
      this.put(i, face);
    }
    [this.extra, step.extra] = [step.extra, this.extra];
  }

  private tell(step: Step<Extra>): void {
    const touched = new Set(step.faces.keys());
    for (const p of step.points.keys()) for (const f of this.around[p]) touched.add(f);
    this.changed(touched);
  }

  /** Show a change that is still under way, such as something being dragged. */
  preview(): void {
    if (this.step) this.tell(this.step);
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }
  undo(): void {
    this.travel(this.past, this.future);
  }
  redo(): void {
    this.travel(this.future, this.past);
  }
  private travel(from: Step<Extra>[], to: Step<Extra>[]): void {
    if (this.step) return;
    const step = from.pop();
    if (!step) return;
    this.swap(step);
    to.push(step);
    this.tell(step);
  }
}
