import { clamp } from "../shared/math";

/** What part of a map a canvas shows, seen from above with north up. */
export class MapWindow {
  private zoom = 1;
  private readonly centre = { x: 0, z: 0 };

  constructor(
    readonly canvas: HTMLCanvasElement,
    /** Side of the map in metres. */
    private readonly side: () => number,
  ) {}

  /** Pixels per metre. */
  private get scale(): number {
    return (Math.min(this.canvas.width, this.canvas.height) / (this.side() + 6)) * this.zoom;
  }

  /** Metres per screen pixel. */
  get px(): number {
    return devicePixelRatio / this.scale;
  }

  /** Changes whenever what is shown does. */
  get key(): string {
    return [this.canvas.width, this.canvas.height, this.scale, this.centre.x, this.centre.z].join();
  }

  toMap(e: { clientX: number; clientY: number }): { x: number; z: number } {
    const r = this.canvas.getBoundingClientRect();
    const dense = this.canvas.width / r.width;
    return {
      x: ((e.clientX - r.left) * dense - this.canvas.width / 2) / this.scale + this.centre.x,
      z: ((e.clientY - r.top) * dense - this.canvas.height / 2) / this.scale + this.centre.z,
    };
  }

  /** Metres covered by a few pixels, for forgiving clicks. */
  get slack(): number {
    return 4 * this.px;
  }

  pan(dx: number, dz: number): void {
    const edge = this.side() / 2;
    this.centre.x = clamp(this.centre.x + dx, -edge, edge);
    this.centre.z = clamp(this.centre.z + dz, -edge, edge);
  }

  zoomAt(e: WheelEvent): void {
    const before = this.toMap(e);
    this.zoom = clamp(this.zoom * Math.exp(-e.deltaY * 0.0015), 1, Math.max(10, this.side() / 18));
    const after = this.toMap(e);
    this.pan(before.x - after.x, before.z - after.z);
  }

  reset(): void {
    this.zoom = 1;
    this.centre.x = this.centre.z = 0;
  }

  /** Make one unit on a canvas of the same size one metre. */
  aim(g: CanvasRenderingContext2D): void {
    const { scale, centre, canvas: { width, height } } = this;
    g.setTransform(scale, 0, 0, scale, width / 2 - centre.x * scale, height / 2 - centre.z * scale);
  }
}
