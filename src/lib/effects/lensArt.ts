// src/lib/effects/lensArt.ts
//
// Lenses worn on the face, drawn by this code: no third-party artwork, so
// nothing to license. Each is a square picture whose sides are `size` face
// widths, with its middle `x` right of and `y` above where it sits (between
// the eyes, on top of the forehead, or on the nose: faceGeometry.ts).
//
// Inside, 1 is one face width, 0,0 is the middle and y goes down.

type C = CanvasRenderingContext2D;
interface LensArt {
  size: number;
  x: number;
  y: number;
  draw(c: C): void;
}

const path = (c: C, make: (c: C) => void) => {
  c.beginPath();
  make(c);
};
const mirrored = (c: C, draw: (c: C) => void) => {
  for (const s of [1, -1]) {
    c.save();
    c.scale(s, 1);
    draw(c);
    c.restore();
  }
};
const down = (c: C, y0: number, y1: number, ...stops: string[]) => {
  const g = c.createLinearGradient(0, y0, 0, y1);
  stops.forEach((s, i) => g.addColorStop(i / Math.max(1, stops.length - 1), s));
  return g;
};
const across = (c: C, x0: number, x1: number, ...stops: string[]) => {
  const g = c.createLinearGradient(x0, 0, x1, 0);
  stops.forEach((s, i) => g.addColorStop(i / Math.max(1, stops.length - 1), s));
  return g;
};
const round = (c: C, x: number, y: number, w: number, h: number, r: number) => {
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
};

/** Two lenses, a bridge and the arms going back to the ears. */
function glasses(c: C, o: { lens: (c: C) => void; frame: string | CanvasGradient; line: number; fill: string | CanvasGradient; arm?: number; shine?: number; bridgeY?: number; half?: boolean }) {
  mirrored(c, (c) => {
    c.strokeStyle = o.frame;
    c.lineWidth = o.arm ?? 0.022;
    c.lineCap = 'round';
    path(c, (c) => {
      c.moveTo(0.41, -0.045);
      c.lineTo(0.515, -0.03);
    });
    c.stroke();
    path(c, o.lens);
    c.fillStyle = o.fill;
    c.fill();
    if (o.shine) {
      c.save();
      c.clip();
      c.fillStyle = `rgba(255,255,255,${o.shine})`;
      path(c, (c) => {
        c.moveTo(0.14, -0.2);
        c.lineTo(0.24, -0.2);
        c.lineTo(0.12, 0.2);
        c.lineTo(0.02, 0.2);
      });
      c.fill();
      c.restore();
    }
    c.lineWidth = o.line;
    c.lineJoin = 'round';
    if (o.half) {
      c.save();
      path(c, (c) => c.rect(0, -0.3, 0.6, 0.27));
      c.clip();
      path(c, o.lens);
      c.lineWidth = o.line * 1.5;
      c.stroke();
      c.restore();
      c.lineWidth = 0.006;
      c.strokeStyle = 'rgba(210,215,225,0.8)';
    }
    path(c, o.lens);
    c.stroke();
  });
  c.strokeStyle = o.frame;
  c.lineWidth = o.line;
  const y = o.bridgeY ?? -0.03;
  path(c, (c) => {
    c.moveTo(-0.07, y);
    c.quadraticCurveTo(0, y - 0.045, 0.07, y);
  });
  c.stroke();
}

const heart = (c: C, x: number, y: number, r: number) => {
  c.moveTo(x, y + r * 0.95);
  c.bezierCurveTo(x - r * 1.5, y - r * 0.1, x - r * 0.75, y - r * 1.15, x, y - r * 0.35);
  c.bezierCurveTo(x + r * 0.75, y - r * 1.15, x + r * 1.5, y - r * 0.1, x, y + r * 0.95);
  c.closePath();
};

export const LENS_ART: Record<string, LensArt> = {
  'glasses-round': {
    size: 1.1,
    x: 0,
    y: -0.01,
    draw: (c) => glasses(c, { lens: (c) => c.ellipse(0.225, 0, 0.15, 0.145, 0, 0, Math.PI * 2), frame: across(c, 0, 0.5, '#d9b26a', '#8f6a2c', '#e3c688'), line: 0.016, arm: 0.016, fill: 'rgba(225,238,255,0.08)', shine: 0.1 }),
  },
  'glasses-square': {
    size: 1.1,
    x: 0,
    y: -0.01,
    draw: (c) => glasses(c, { lens: (c) => round(c, 0.065, -0.115, 0.335, 0.235, 0.05), frame: down(c, -0.12, 0.12, '#2a2d34', '#0d0f13'), line: 0.032, arm: 0.034, fill: 'rgba(225,238,255,0.07)', shine: 0.09 }),
  },
  'glasses-half': {
    size: 1.1,
    x: 0,
    y: -0.01,
    draw: (c) => glasses(c, { lens: (c) => round(c, 0.07, -0.1, 0.32, 0.2, 0.065), frame: '#23262d', line: 0.02, arm: 0.02, fill: 'rgba(225,238,255,0.06)', shine: 0.08, half: true }),
  },
  sunglasses: {
    size: 1.12,
    x: 0,
    y: -0.02,
    draw: (c) =>
      glasses(c, {
        lens: (c) => {
          c.moveTo(0.055, -0.1);
          c.quadraticCurveTo(0.23, -0.15, 0.425, -0.11);
          c.quadraticCurveTo(0.43, 0.06, 0.33, 0.13);
          c.quadraticCurveTo(0.18, 0.18, 0.09, 0.08);
          c.quadraticCurveTo(0.055, 0.02, 0.055, -0.1);
          c.closePath();
        },
        frame: '#0c0d10',
        line: 0.03,
        arm: 0.04,
        fill: down(c, -0.13, 0.15, 'rgba(12,14,20,0.97)', 'rgba(44,50,66,0.9)'),
        shine: 0.13,
        bridgeY: -0.07,
      }),
  },
  aviators: {
    size: 1.12,
    x: 0,
    y: -0.035,
    draw: (c) => {
      const gold = across(c, 0, 0.5, '#f0d48a', '#a67c30', '#f3dea6');
      glasses(c, {
        lens: (c) => {
          c.moveTo(0.06, -0.09);
          c.quadraticCurveTo(0.24, -0.14, 0.405, -0.09);
          c.quadraticCurveTo(0.44, 0.09, 0.3, 0.17);
          c.quadraticCurveTo(0.16, 0.2, 0.085, 0.07);
          c.quadraticCurveTo(0.05, -0.02, 0.06, -0.09);
          c.closePath();
        },
        frame: gold,
        line: 0.014,
        arm: 0.014,
        fill: down(c, -0.12, 0.17, 'rgba(38,58,48,0.95)', 'rgba(150,170,120,0.62)'),
        shine: 0.12,
      });
      c.strokeStyle = gold;
      c.lineWidth = 0.014;
      path(c, (c) => {
        c.moveTo(-0.12, -0.115);
        c.lineTo(0.12, -0.115);
      });
      c.stroke();
    },
  },
  'glasses-heart': {
    size: 1.12,
    x: 0,
    y: -0.02,
    draw: (c) => glasses(c, { lens: (c) => heart(c, 0.225, 0.015, 0.165), frame: '#e11d56', line: 0.026, arm: 0.028, fill: 'rgba(255,92,140,0.62)', shine: 0.22 }),
  },

  fedora: {
    size: 1.9,
    x: 0,
    y: 0.24,
    draw: (c) => {
      const brim = down(c, 0.12, 0.42, '#5b4636', '#33261c');
      path(c, (c) => {
        c.moveTo(-0.44, 0.22);
        c.quadraticCurveTo(-0.45, -0.3, -0.24, -0.4);
        c.quadraticCurveTo(-0.08, -0.45, 0, -0.35);
        c.quadraticCurveTo(0.08, -0.45, 0.24, -0.4);
        c.quadraticCurveTo(0.45, -0.3, 0.44, 0.22);
        c.closePath();
      });
      c.fillStyle = across(c, -0.45, 0.45, '#3c2d22', '#745a46', '#5f4938', '#33261c');
      c.fill();
      path(c, (c) => {
        c.moveTo(-0.447, 0.06);
        c.quadraticCurveTo(0, 0.2, 0.447, 0.06);
        c.lineTo(0.443, 0.24);
        c.quadraticCurveTo(0, 0.38, -0.443, 0.24);
        c.closePath();
      });
      c.fillStyle = '#17120e';
      c.fill();
      path(c, (c) => {
        c.moveTo(-0.86, 0.2);
        c.quadraticCurveTo(-0.62, 0.16, -0.44, 0.2);
        c.quadraticCurveTo(0, 0.33, 0.44, 0.2);
        c.quadraticCurveTo(0.62, 0.16, 0.86, 0.2);
        c.quadraticCurveTo(0.6, 0.42, 0, 0.44);
        c.quadraticCurveTo(-0.6, 0.42, -0.86, 0.2);
        c.closePath();
      });
      c.fillStyle = brim;
      c.fill();
    },
  },
  beanie: {
    size: 1.5,
    x: 0,
    y: 0.14,
    draw: (c) => {
      path(c, (c) => {
        c.moveTo(-0.55, 0.16);
        c.bezierCurveTo(-0.58, -0.62, 0.58, -0.62, 0.55, 0.16);
        c.closePath();
      });
      c.fillStyle = across(c, -0.55, 0.55, '#0f4c5c', '#1c7d8f', '#0f4c5c');
      c.fill();
      c.save();
      c.clip();
      c.strokeStyle = 'rgba(0,0,0,0.16)';
      c.lineWidth = 0.02;
      for (let i = -5; i <= 5; i++) {
        path(c, (c) => {
          c.moveTo(i * 0.1, 0.16);
          c.quadraticCurveTo(i * 0.105, -0.25, i * 0.02, -0.45);
        });
        c.stroke();
      }
      c.restore();
      path(c, (c) => {
        c.moveTo(-0.57, 0.05);
        c.quadraticCurveTo(0, 0.14, 0.57, 0.05);
        c.lineTo(0.57, 0.25);
        c.quadraticCurveTo(0, 0.35, -0.57, 0.25);
        c.closePath();
      });
      c.fillStyle = down(c, 0.05, 0.32, '#1c8a9e', '#0d5566');
      c.fill();
    },
  },
  crown: {
    size: 1.15,
    x: 0,
    y: 0.27,
    draw: (c) => {
      path(c, (c) => {
        c.moveTo(-0.42, 0.24);
        c.lineTo(-0.5, -0.16);
        c.lineTo(-0.27, 0.03);
        c.lineTo(-0.155, -0.27);
        c.lineTo(0, 0);
        c.lineTo(0.155, -0.27);
        c.lineTo(0.27, 0.03);
        c.lineTo(0.5, -0.16);
        c.lineTo(0.42, 0.24);
        c.quadraticCurveTo(0, 0.35, -0.42, 0.24);
        c.closePath();
      });
      c.lineJoin = 'round';
      c.fillStyle = across(c, -0.5, 0.5, '#b57d1f', '#ffe08a', '#e0a63a', '#ffeaa6', '#b0761a');
      c.fill();
      c.strokeStyle = '#8f5f12';
      c.lineWidth = 0.012;
      c.stroke();
      path(c, (c) => {
        c.moveTo(-0.435, 0.13);
        c.quadraticCurveTo(0, 0.235, 0.435, 0.13);
      });
      c.stroke();
      for (const [x, y, r, col] of [
        [-0.5, -0.17, 0.035, '#ef4444'],
        [-0.155, -0.28, 0.04, '#3b82f6'],
        [0.155, -0.28, 0.04, '#3b82f6'],
        [0.5, -0.17, 0.035, '#ef4444'],
        [0, 0.12, 0.05, '#dc2626'],
        [-0.22, 0.1, 0.034, '#10b981'],
        [0.22, 0.1, 0.034, '#10b981'],
      ] as [number, number, number, string][]) {
        path(c, (c) => c.arc(x, y, r, 0, Math.PI * 2));
        c.fillStyle = col;
        c.fill();
        c.stroke();
        path(c, (c) => c.arc(x - r * 0.3, y - r * 0.35, r * 0.28, 0, Math.PI * 2));
        c.fillStyle = 'rgba(255,255,255,0.75)';
        c.fill();
      }
    },
  },
  'party-hat': {
    size: 1.3,
    x: 0,
    y: 0.42,
    draw: (c) => {
      const cone = (c: C) => {
        c.moveTo(0, -0.46);
        c.lineTo(0.3, 0.33);
        c.quadraticCurveTo(0, 0.43, -0.3, 0.33);
        c.closePath();
      };
      path(c, cone);
      c.fillStyle = across(c, -0.3, 0.3, '#7c3aed', '#a855f7', '#6d28d9');
      c.fill();
      c.save();
      c.clip();
      c.lineWidth = 0.06;
      ['#facc15', '#22d3ee', '#fb7185', '#facc15'].forEach((s, i) => {
        c.strokeStyle = s;
        path(c, (c) => {
          c.moveTo(-0.4, 0.32 - i * 0.2);
          c.lineTo(0.4, 0.14 - i * 0.2);
        });
        c.stroke();
      });
      c.restore();
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        path(c, (c) => c.arc(Math.cos(a) * 0.055, -0.46 + Math.sin(a) * 0.055, 0.035, 0, Math.PI * 2));
        c.fillStyle = i % 2 ? '#fde047' : '#fff7c2';
        c.fill();
      }
      for (let i = 0; i <= 12; i++) {
        const t = i / 12;
        path(c, (c) => c.arc(-0.31 + 0.62 * t, 0.335 + Math.sin(t * Math.PI) * 0.05, 0.036, 0, Math.PI * 2));
        c.fillStyle = i % 2 ? '#fb7185' : '#fecdd3';
        c.fill();
      }
    },
  },
  'cat-ears': {
    size: 1.3,
    x: 0,
    y: 0.2,
    draw: (c) =>
      mirrored(c, (c) => {
        const ear = (k: number) => (c: C) => {
          const p = (x: number, y: number): [number, number] => [0.36 + (x - 0.36) * k, 0.06 + (y - 0.06) * k];
          c.moveTo(...p(0.13, 0.22));
          c.quadraticCurveTo(...p(0.27, -0.2), ...p(0.47, -0.32));
          c.quadraticCurveTo(...p(0.59, -0.05), ...p(0.53, 0.3));
          c.quadraticCurveTo(...p(0.33, 0.14), ...p(0.13, 0.22));
          c.closePath();
        };
        path(c, ear(1));
        c.fillStyle = down(c, -0.3, 0.3, '#3b3742', '#17151b');
        c.fill();
        path(c, ear(0.6));
        c.fillStyle = '#f0a3b8';
        c.fill();
      }),
  },
  headphones: {
    size: 1.75,
    x: 0,
    y: -0.12,
    draw: (c) => {
      path(c, (c) => c.arc(0, 0.12, 0.62, Math.PI * 1.02, Math.PI * 1.98));
      c.strokeStyle = '#15171d';
      c.lineWidth = 0.1;
      c.stroke();
      path(c, (c) => c.arc(0, 0.12, 0.64, Math.PI * 1.12, Math.PI * 1.88));
      c.strokeStyle = '#3b4252';
      c.lineWidth = 0.03;
      c.stroke();
      mirrored(c, (c) => {
        path(c, (c) => round(c, 0.5, 0.1, 0.19, 0.42, 0.09));
        c.fillStyle = across(c, 0.5, 0.7, '#23272f', '#0d0f14');
        c.fill();
        path(c, (c) => round(c, 0.625, 0.17, 0.05, 0.28, 0.025));
        c.fillStyle = '#22d3ee';
        c.fill();
      });
    },
  },

  masquerade: {
    size: 1.35,
    x: 0,
    y: 0.3,
    draw: (c) => {
      const half = (c: C) => {
        c.moveTo(0, -0.1);
        c.bezierCurveTo(0.12, -0.2, 0.3, -0.24, 0.6, -0.3);
        c.bezierCurveTo(0.56, -0.08, 0.52, 0.16, 0.32, 0.2);
        c.bezierCurveTo(0.18, 0.22, 0.1, 0.12, 0, 0.1);
        c.closePath();
      };
      mirrored(c, (c) => {
        path(c, (c) => {
          half(c);
          // The eye is a hole: the face shows through it.
          c.moveTo(0.36, -0.01);
          c.ellipse(0.23, -0.01, 0.125, 0.07, -0.12, 0, Math.PI * 2, true);
        });
        c.fillStyle = down(c, -0.3, 0.2, '#6d28d9', '#3b0f6b');
        c.fill('evenodd');
        c.strokeStyle = '#f2c14e';
        c.lineWidth = 0.02;
        c.stroke();
        c.fillStyle = '#ffe08a';
        for (let i = 0; i < 6; i++) {
          path(c, (c) => c.arc(0.1 + i * 0.085, -0.145 - i * 0.021, 0.013, 0, Math.PI * 2));
          c.fill();
        }
      });
      path(c, (c) => c.arc(0, -0.09, 0.045, 0, Math.PI * 2));
      c.fillStyle = '#22d3ee';
      c.fill();
      c.strokeStyle = '#f2c14e';
      c.lineWidth = 0.014;
      c.stroke();
    },
  },
  'cat-face': {
    size: 1.3,
    x: 0,
    y: 0,
    draw: (c) => {
      path(c, (c) => {
        c.moveTo(-0.06, -0.03);
        c.quadraticCurveTo(0, -0.055, 0.06, -0.03);
        c.quadraticCurveTo(0.05, 0.03, 0, 0.045);
        c.quadraticCurveTo(-0.05, 0.03, -0.06, -0.03);
        c.closePath();
      });
      c.fillStyle = '#e88aa3';
      c.fill();
      path(c, (c) => c.ellipse(-0.02, -0.02, 0.016, 0.009, -0.3, 0, Math.PI * 2));
      c.fillStyle = 'rgba(255,255,255,0.7)';
      c.fill();
      mirrored(c, (c) => {
        c.lineCap = 'round';
        c.lineWidth = 0.011;
        c.strokeStyle = 'rgba(28,24,32,0.92)';
        for (const [y0, y1] of [
          [0.05, -0.02],
          [0.085, 0.09],
          [0.12, 0.2],
        ]) {
          path(c, (c) => {
            c.moveTo(0.17, y0);
            c.quadraticCurveTo(0.33, y0 - 0.01, 0.52, y1);
          });
          c.stroke();
        }
      });
    },
  },
};

export function drawLens(id: string, c: CanvasRenderingContext2D, size: number): void {
  const art = LENS_ART[id];
  if (!art) return;
  c.save();
  c.translate(size / 2, size / 2);
  c.scale(size / art.size, size / art.size);
  art.draw(c);
  c.restore();
}
