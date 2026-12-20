// Tidewater Rescue — world layout (all original, generated in code).
// Ground plane: x = east, y = north, z = up. Units are metres-ish.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// h = peak height, r = radius at the waterline. shape wobbles the outline.
export const ISLANDS = [
  { x: -300, y: -40, r: 165, h: 58, seed: 11 },
  { x: 330, y: 210, r: 200, h: 82, seed: 23 },
  { x: -380, y: 460, r: 185, h: 70, seed: 37 },
  { x: 300, y: 700, r: 225, h: 92, seed: 41 },
  { x: -120, y: 960, r: 155, h: 60, seed: 53 },
  { x: 580, y: -300, r: 165, h: 64, seed: 67 },
  { x: -620, y: 140, r: 200, h: 76, seed: 71 },
  { x: 640, y: 520, r: 180, h: 68, seed: 83 },
  { x: -560, y: 820, r: 190, h: 72, seed: 97 },
  { x: 120, y: 1250, r: 210, h: 80, seed: 103 },
];

// Lighthouse stands on the shoulder of the second island, facing the channel.
export const LIGHTHOUSE = { x: 218, y: 118, base: 34, height: 64, radius: 9 };

// Buoy-marked water landing lane, running north from the start.
export const LANE = { x: 0, y0: -470, y1: -170, halfWidth: 26 };

export const BOAT_STARTS = [
  { x: 95, y: -30, heading: 0.5, hue: '#c94f38' },
  { x: -185, y: 285, heading: -0.9, hue: '#2e6f8e' },
  { x: 165, y: 500, heading: 1.8, hue: '#c98a2d' },
  { x: -245, y: 725, heading: 2.6, hue: '#5d7d3a' },
  { x: 105, y: 1010, heading: -2.2, hue: '#7a4a72' },
];

export const START = { x: 0, y: -430, z: 58, heading: 0, speed: 36 };
export const WORLD_RADIUS = 1500;

// Island outline radius in a given direction (deterministic wobble).
export function islandRadius(island, angle) {
  const s = island.seed;
  return island.r * (1
    + 0.16 * Math.sin(angle * 3 + s)
    + 0.09 * Math.sin(angle * 5 + s * 1.7)
    + 0.05 * Math.sin(angle * 8 + s * 0.6));
}

// Terrain height at a point (0 on open water).
export function terrainHeight(x, y) {
  let h = 0;
  for (const isl of ISLANDS) {
    const dx = x - isl.x, dy = y - isl.y;
    const d = Math.hypot(dx, dy);
    const r = islandRadius(isl, Math.atan2(dy, dx));
    if (d < r) {
      const t = 1 - d / r;
      h = Math.max(h, isl.h * Math.pow(t, 1.35));
    }
  }
  return h;
}

export function buildScenery() {
  const rnd = mulberry32(20261219);
  const trees = [];
  for (const isl of ISLANDS) {
    const count = Math.floor(isl.r / 4.2);
    for (let i = 0; i < count; i++) {
      const a = rnd() * Math.PI * 2;
      const d = islandRadius(isl, a) * (0.18 + rnd() * 0.62);
      const x = isl.x + Math.cos(a) * d;
      const y = isl.y + Math.sin(a) * d;
      const z = terrainHeight(x, y);
      if (z > 4) trees.push({ x, y, z, s: 9 + rnd() * 8, tone: rnd() });
    }
  }
  const waves = [];
  for (let i = 0; i < 900; i++) {
    const a = rnd() * Math.PI * 2;
    const d = Math.sqrt(rnd()) * WORLD_RADIUS;
    const x = Math.cos(a) * d, y = 350 + Math.sin(a) * d;
    if (terrainHeight(x, y) === 0) waves.push({ x, y, len: 6 + rnd() * 14, ph: rnd() * 6.28 });
  }
  const clouds = [];
  for (let i = 0; i < 26; i++) {
    clouds.push({
      x: (rnd() - 0.5) * 2600,
      y: -500 + rnd() * 2200,
      z: 210 + rnd() * 150,
      s: 90 + rnd() * 170,
      tone: rnd(),
    });
  }
  return { trees, waves, clouds };
}
