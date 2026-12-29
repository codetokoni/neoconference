/**
 * A drawn head and shoulders for checking Video Effects: enough of a face for
 * the finder, in any skin tone, in front of a wall of colours no person has
 * (so any of the room getting out is easy to see). Nobody's picture.
 */
export interface Drawn {
  skin: string;
  /** Middle of the face and its height, 0–1 of the picture. */
  x: number;
  y: number;
  size: number;
  turn: number;
  mouthOpen: number;
  person: boolean;
  /** 1 is ordinary light. */
  light: number;
  wall: [string, string];
  /** An ordinary room instead of the wall. */
  room?: CanvasImageSource;
}
export const DRAWN: Drawn = { skin: "#c98f6b", x: 0.5, y: 0.45, size: 0.5, turn: 0, mouthOpen: 0, person: true, light: 1, wall: ["#ff00ff", "#00ff00"] };

const shade = (hex: string, k: number) => {
  const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `rgb(${v.map((c) => Math.round(Math.max(0, Math.min(255, k < 1 ? c * k : c + (255 - c) * (k - 1))))).join(",")})`;
};

export function drawPerson(c: CanvasRenderingContext2D, o: Drawn): void {
  const { width: W, height: H } = c.canvas;
  c.save();
  const cell = H / 12;
  for (let y = 0; y < 12; y++)
    for (let x = 0; x * cell < W; x++) {
      c.fillStyle = o.wall[(x + y) % 2];
      c.fillRect(x * cell, y * cell, cell + 1, cell + 1);
    }
  if (o.room) c.drawImage(o.room, 0, 0, W, H);
  if (o.person) {
    const s = H * o.size;
    c.translate(W * o.x, H * o.y);
    // Shoulders
    c.fillStyle = "#26384f";
    c.beginPath();
    c.moveTo(-1.05 * s, H);
    c.bezierCurveTo(-1.0 * s, 0.75 * s, -0.5 * s, 0.7 * s, -0.2 * s, 0.6 * s);
    c.lineTo(0.2 * s, 0.6 * s);
    c.bezierCurveTo(0.5 * s, 0.7 * s, 1.0 * s, 0.75 * s, 1.05 * s, H);
    c.fill();
    c.fillStyle = shade(o.skin, 0.78);
    c.fillRect(-0.16 * s, 0.3 * s, 0.32 * s, 0.36 * s);
    c.rotate(o.turn);
    // Hair
    c.fillStyle = "#1d1512";
    c.beginPath();
    c.ellipse(0, -0.12 * s, 0.42 * s, 0.5 * s, 0, 0, Math.PI * 2);
    c.fill();
    // Ears, face
    c.fillStyle = shade(o.skin, 0.88);
    for (const k of [-1, 1]) {
      c.beginPath();
      c.ellipse(k * 0.37 * s, 0.02 * s, 0.05 * s, 0.09 * s, 0, 0, Math.PI * 2);
      c.fill();
    }
    const g = c.createRadialGradient(-0.06 * s, -0.08 * s, 0.05 * s, 0, 0, 0.56 * s);
    g.addColorStop(0, shade(o.skin, 1.16));
    g.addColorStop(0.6, o.skin);
    g.addColorStop(1, shade(o.skin, 0.66));
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(0, -0.44 * s);
    c.bezierCurveTo(0.3 * s, -0.44 * s, 0.38 * s, -0.2 * s, 0.36 * s, 0.02 * s);
    c.bezierCurveTo(0.34 * s, 0.26 * s, 0.17 * s, 0.48 * s, 0, 0.49 * s);
    c.bezierCurveTo(-0.17 * s, 0.48 * s, -0.34 * s, 0.26 * s, -0.36 * s, 0.02 * s);
    c.bezierCurveTo(-0.38 * s, -0.2 * s, -0.3 * s, -0.44 * s, 0, -0.44 * s);
    c.fill();
    const soft = (x: number, y: number, rx: number, ry: number, col: string, a: number) => {
      c.save();
      c.translate(x * s, y * s);
      c.scale(rx * s, ry * s);
      const r = c.createRadialGradient(0, 0, 0, 0, 0, 1);
      r.addColorStop(0, col);
      r.addColorStop(1, "rgba(0,0,0,0)");
      c.globalAlpha = a;
      c.fillStyle = r;
      c.fillRect(-1, -1, 2, 2);
      c.restore();
    };
    const dark = shade(o.skin, 0.45);
    for (const k of [-1, 1]) {
      soft(k * 0.155, -0.045, 0.12, 0.09, dark, 0.65);
      soft(k * 0.06, 0.16, 0.05, 0.04, dark, 0.8);
      soft(k * 0.23, 0.14, 0.12, 0.12, shade(o.skin, 1.2), 0.5);
      // Eye
      c.fillStyle = "#f3efe9";
      c.beginPath();
      c.moveTo((k * 0.155 - 0.075) * s, -0.04 * s);
      c.quadraticCurveTo(k * 0.155 * s, -0.1 * s, (k * 0.155 + 0.075) * s, -0.04 * s);
      c.quadraticCurveTo(k * 0.155 * s, 0.0 * s, (k * 0.155 - 0.075) * s, -0.04 * s);
      c.fill();
      c.save();
      c.clip();
      c.fillStyle = "#4a2c18";
      c.beginPath();
      c.arc(k * 0.155 * s, -0.048 * s, 0.032 * s, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = "#050404";
      c.beginPath();
      c.arc(k * 0.155 * s, -0.048 * s, 0.015 * s, 0, Math.PI * 2);
      c.fill();
      c.restore();
      c.strokeStyle = "#241510";
      c.lineWidth = 0.012 * s;
      c.beginPath();
      c.moveTo((k * 0.155 - 0.078) * s, -0.04 * s);
      c.quadraticCurveTo(k * 0.155 * s, -0.105 * s, (k * 0.155 + 0.078) * s, -0.04 * s);
      c.stroke();
      // Brow
      c.lineWidth = 0.032 * s;
      c.lineCap = "round";
      c.strokeStyle = "#231712";
      c.beginPath();
      c.moveTo(k * 0.075 * s, -0.135 * s);
      c.quadraticCurveTo(k * 0.16 * s, -0.185 * s, k * 0.25 * s, -0.135 * s);
      c.stroke();
    }
    // Nose
    soft(0.035, 0.05, 0.05, 0.14, dark, 0.45);
    soft(-0.005, 0.1, 0.05, 0.05, shade(o.skin, 1.5), 0.7);
    c.fillStyle = shade(o.skin, 0.3);
    for (const k of [-1, 1]) {
      c.beginPath();
      c.ellipse(k * 0.032 * s, 0.152 * s, 0.015 * s, 0.009 * s, 0, 0, Math.PI * 2);
      c.fill();
    }
    // Mouth: lips, and teeth when open
    const open = o.mouthOpen * 0.07;
    const lip = shade(o.skin, 0.62);
    c.fillStyle = lip;
    c.beginPath();
    c.moveTo(-0.115 * s, 0.27 * s);
    c.quadraticCurveTo(-0.05 * s, 0.232 * s, 0, 0.246 * s);
    c.quadraticCurveTo(0.05 * s, 0.232 * s, 0.115 * s, 0.27 * s);
    c.quadraticCurveTo(0, (0.335 + open * 1.6) * s, -0.115 * s, 0.27 * s);
    c.fill();
    if (open > 0) {
      c.fillStyle = "#fbfbf6";
      c.beginPath();
      c.moveTo(-0.085 * s, 0.27 * s);
      c.quadraticCurveTo(0, 0.262 * s, 0.085 * s, 0.27 * s);
      c.quadraticCurveTo(0, (0.27 + open * 1.7) * s, -0.085 * s, 0.27 * s);
      c.fill();
    } else {
      c.strokeStyle = shade(o.skin, 0.3);
      c.lineWidth = 0.007 * s;
      c.beginPath();
      c.moveTo(-0.11 * s, 0.27 * s);
      c.quadraticCurveTo(0, 0.278 * s, 0.11 * s, 0.27 * s);
      c.stroke();
    }
  }
  c.restore();
  if (o.light !== 1) {
    c.save();
    c.globalCompositeOperation = "multiply";
    const v = Math.round(255 * o.light);
    c.fillStyle = `rgb(${v},${v},${v})`;
    c.fillRect(0, 0, W, H);
    c.restore();
  }
}
