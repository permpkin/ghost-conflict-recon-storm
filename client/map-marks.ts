/** Drawing on maps seen from above, where one unit is a metre and `px` metres are a screen pixel. */

export function ring(g: CanvasRenderingContext2D, x: number, z: number, r: number): void {
  g.beginPath();
  g.arc(x, z, r, 0, Math.PI * 2);
}

export function text(g: CanvasRenderingContext2D, label: string, x: number, z: number, color: string, px: number): void {
  g.font = `600 ${13 * px}px "Bahnschrift", "Arial Narrow", sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.lineWidth = 3 * px;
  g.strokeStyle = "rgb(0 0 0 / 0.75)";
  g.strokeText(label, x, z);
  g.fillStyle = color;
  g.fillText(label, x, z);
}

/** A dot with a point showing which way it faces. */
export function drawFacing(g: CanvasRenderingContext2D, x: number, z: number, yaw: number, color: string, r: number, px: number): void {
  const [fx, fz] = [-Math.sin(yaw), -Math.cos(yaw)];
  g.fillStyle = color;
  g.strokeStyle = "rgb(0 0 0 / 0.7)";
  g.lineWidth = px;
  g.beginPath();
  g.moveTo(x + fx * r * 2, z + fz * r * 2);
  g.lineTo(x - fz * r, z + fx * r);
  g.lineTo(x - fx * r, z - fz * r);
  g.lineTo(x + fz * r, z - fx * r);
  g.closePath();
  g.fill();
  g.stroke();
}

export function drawVehicle(
  g: CanvasRenderingContext2D, kind: "jeep" | "truck", x: number, z: number, yaw: number, color: string, px: number,
): void {
  const [w, d] = kind === "jeep" ? [1.8, 3.8] : [2.5, 7];
  g.save();
  g.translate(x, z);
  g.rotate(-yaw);
  g.fillStyle = color;
  g.strokeStyle = "rgb(0 0 0 / 0.8)";
  g.lineWidth = px;
  g.fillRect(-w / 2, -d / 2, w, d);
  g.strokeRect(-w / 2, -d / 2, w, d);
  g.fillStyle = "#14212a";
  g.fillRect(-w / 2, -d / 2 + d * 0.2, w, d * 0.12);
  g.restore();
}
