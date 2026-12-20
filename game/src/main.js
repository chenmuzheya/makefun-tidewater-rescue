// Tidewater Rescue — fly a rescue seaplane over a golden-hour archipelago,
// drop rescue pods onto flare-marked stranded boats, mind fuel and wind,
// then land on the buoy-marked water lane. Plain canvas, hand-written 3D
// projection, no libraries, no network, no external assets.
import {
  ISLANDS, LIGHTHOUSE, LANE, BOAT_STARTS, START, WORLD_RADIUS,
  islandRadius, terrainHeight, buildScenery,
} from './world.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
let W = 1280, H = 800, DPR = 1;

function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth; H = window.innerHeight;
  canvas.width = Math.round(W * DPR);
  canvas.height = Math.round(H * DPR);
}
window.addEventListener('resize', resize);
resize();

const scenery = buildScenery();
const params = new URLSearchParams(location.search);
const SHOT = params.get('shot'); // deterministic screenshot scenes
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const TAU = Math.PI * 2;

function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const r = clamp(Math.round(((n >> 16) & 255) * f), 0, 255);
  const g = clamp(Math.round(((n >> 8) & 255) * f), 0, 255);
  const b = clamp(Math.round((n & 255) * f), 0, 255);
  return `rgb(${r},${g},${b})`;
}

// ---------------- game state ----------------
const G = {
  mode: 'title', // title | playing | paused | win | lose
  t: 0, time: 0, score: 0, fuel: 100, podsLeft: 14,
  plane: { x: START.x, y: START.y, z: START.z, heading: 0, pitch: 0, roll: 0, speed: START.speed, throttle: 0.55, vz: 0, onWater: false },
  boats: [], pods: [], splashes: [], messages: [],
  dropCooldown: 0, windDir: 0.8, windSpeed: 4, endReason: '', muted: false,
  shake: 0, landed: false,
};

function resetGame() {
  G.time = 0; G.score = 0; G.fuel = 100; G.podsLeft = 14;
  G.plane = { x: START.x, y: START.y, z: START.z, heading: 0, pitch: 0.02, roll: 0, speed: START.speed, throttle: 0.55, vz: 0, onWater: false };
  G.boats = BOAT_STARTS.map((b, i) => ({ ...b, id: i + 1, rescued: false, bob: i * 1.7 }));
  G.pods = []; G.splashes = []; G.messages = [];
  G.dropCooldown = 0; G.endReason = ''; G.shake = 0; G.landed = false;
  G.fuelWarned = false; G.stallAt = 0; G.fuelAt = 0; G.boundsAt = 0;
}
resetGame();

function say(text, color = '#ffe9b8', secs = 3.2) {
  G.messages = G.messages.filter((m) => m.text !== text);
  G.messages.push({ text, color, until: G.t + secs });
  if (G.messages.length > 2) G.messages.shift();
}
const rescuedCount = () => G.boats.filter((b) => b.rescued).length;
const nearestBoat = () => {
  let best = null, bd = 1e9;
  for (const b of G.boats) {
    if (b.rescued) continue;
    const d = Math.hypot(b.x - G.plane.x, b.y - G.plane.y);
    if (d < bd) { bd = d; best = b; }
  }
  return best ? { boat: best, dist: bd } : null;
};

// ---------------- input ----------------
const keys = new Set();
let mouseSteer = null; // {bank, pitch} while the pointer is steering
window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
  if (k === 'enter' && (G.mode === 'title' || G.mode === 'win' || G.mode === 'lose')) startGame();
  else if (k === 'r' && G.mode !== 'title') startGame();
  else if (k === 'p' && (G.mode === 'playing' || G.mode === 'paused')) G.mode = G.mode === 'playing' ? 'paused' : 'playing';
  else if (k === 'm') { G.muted = !G.muted; if (audio.gain) audio.gain.gain.value = G.muted ? 0 : 0.5; }
  else if (k === ' ' && G.mode === 'playing') dropPod();
  keys.add(k);
});
window.addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase()));
canvas.addEventListener('pointermove', (e) => {
  mouseSteer = {
    bank: clamp((e.clientX / W - 0.5) * 2.4, -1, 1),
    pitch: clamp((0.5 - e.clientY / H) * 2.2, -1, 1),
  };
});
canvas.addEventListener('pointerdown', () => {
  if (G.mode === 'title' || G.mode === 'win' || G.mode === 'lose') startGame();
  else if (G.mode === 'playing') dropPod();
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  G.plane.throttle = clamp(G.plane.throttle - Math.sign(e.deltaY) * 0.06, 0, 1);
}, { passive: false });

function startGame() {
  resetGame();
  G.mode = 'playing';
  initAudio();
  say('Follow the flare markers — drop pods on every stranded boat!', '#ffe9b8', 4.5);
}

// ---------------- audio (synthesized, optional) ----------------
const audio = { ctx: null, gain: null, engine: null, engineGain: null };
function initAudio() {
  if (audio.ctx) { audio.ctx.resume(); return; }
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audio.ctx = new AC();
    audio.gain = audio.ctx.createGain();
    audio.gain.gain.value = G.muted ? 0 : 0.5;
    audio.gain.connect(audio.ctx.destination);
    audio.engine = audio.ctx.createOscillator();
    audio.engine.type = 'sawtooth';
    audio.engine.frequency.value = 62;
    const filter = audio.ctx.createBiquadFilter();
    filter.type = 'lowpass'; filter.frequency.value = 320;
    audio.engineGain = audio.ctx.createGain();
    audio.engineGain.gain.value = 0.0;
    audio.engine.connect(filter).connect(audio.engineGain).connect(audio.gain);
    audio.engine.start();
  } catch { /* sound is a garnish; the game runs silent without it */ }
}
function blip(freq, dur = 0.16, type = 'sine', vol = 0.22, slide = 0) {
  if (!audio.ctx || G.muted) return;
  const t = audio.ctx.currentTime;
  const o = audio.ctx.createOscillator(), g = audio.ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g).connect(audio.gain);
  o.start(t); o.stop(t + dur + 0.02);
}

// ---------------- actions ----------------
function dropPod() {
  if (G.dropCooldown > 0 || G.plane.onWater) return;
  if (G.podsLeft <= 0) { say('No rescue pods left!', '#ff9d8a'); return; }
  const p = G.plane;
  G.podsLeft--; G.dropCooldown = 0.9;
  G.pods.push({
    x: p.x, y: p.y, z: p.z - 3,
    vx: Math.sin(p.heading) * p.speed * 0.92,
    vy: Math.cos(p.heading) * p.speed * 0.92,
    vz: p.vz - 2, age: 0,
  });
  blip(520, 0.25, 'sine', 0.16, -300);
}

function endGame(win, reason) {
  G.mode = win ? 'win' : 'lose';
  G.endReason = reason;
  if (win) {
    const fuelBonus = Math.round(G.fuel) * 10;
    const timeBonus = Math.max(0, 240 - Math.floor(G.time)) * 5;
    G.score += fuelBonus + timeBonus;
    G.endReason = `All ${G.boats.length} boats rescued and safely landed. Fuel bonus +${fuelBonus}, time bonus +${timeBonus}.`;
    blip(660, 0.2); setTimeout(() => blip(880, 0.3), 160);
  } else {
    G.shake = 14;
    blip(140, 0.6, 'sawtooth', 0.25, -90);
  }
}

// ---------------- simulation ----------------
function update(dt) {
  G.t += dt;
  const p = G.plane;

  // Wind: direction drifts, gusts swell and fade.
  G.windDir = 0.8 + Math.sin(G.t * 0.05) * 0.9;
  G.windSpeed = 3.5 + 3.2 * Math.max(0, Math.sin(G.t * 0.21) + 0.55 * Math.sin(G.t * 0.53 + 1.7));

  if (G.mode === 'title') {
    p.roll = Math.sin(G.t * 0.5) * 0.10;
    p.pitch = 0.03 + Math.sin(G.t * 0.7) * 0.02;
    p.z = START.z + Math.sin(G.t * 0.8) * 2.2;
    updatePods(dt);
    return;
  }
  if (G.mode !== 'playing') { updatePods(dt); return; }

  G.time += dt;
  G.dropCooldown = Math.max(0, G.dropCooldown - dt);

  // Steering: keys win over mouse when both are used.
  let bankIn = 0, pitchIn = 0;
  if (keys.has('a') || keys.has('arrowleft')) bankIn -= 1;
  if (keys.has('d') || keys.has('arrowright')) bankIn += 1;
  if (keys.has('w') || keys.has('arrowup')) pitchIn += 1;
  if (keys.has('s') || keys.has('arrowdown')) pitchIn -= 1;
  if (bankIn === 0 && pitchIn === 0 && mouseSteer && !SHOT) {
    bankIn = Math.abs(mouseSteer.bank) > 0.12 ? mouseSteer.bank : 0;
    pitchIn = Math.abs(mouseSteer.pitch) > 0.12 ? mouseSteer.pitch : 0;
  }
  if (keys.has('shift')) p.throttle = clamp(p.throttle + dt * 0.55, 0, 1);
  if (keys.has('control')) p.throttle = clamp(p.throttle - dt * 0.55, 0, 1);

  const gustRoll = Math.sin(G.t * 2.3) * 0.012 * G.windSpeed;
  p.roll = lerp(p.roll, bankIn * 0.82 + gustRoll, 1 - Math.exp(-dt * 3.2));
  p.pitch = lerp(p.pitch, pitchIn * 0.40 + (p.onWater ? 0 : 0.015), 1 - Math.exp(-dt * 2.6));

  const engineOn = G.fuel > 0;
  if (engineOn) G.fuel = Math.max(0, G.fuel - dt * (0.26 + p.throttle * 0.52));
  else if (!G.fuelWarned) { G.fuelWarned = true; say('Fuel empty — glide to the water lane!', '#ff9d8a', 5); }

  const targetSpeed = p.onWater
    ? (engineOn ? 8 + p.throttle * 30 : 4)
    : 15 + (engineOn ? p.throttle * 42 : 0) - Math.sin(p.pitch) * 16;
  p.speed = lerp(p.speed, clamp(targetSpeed, 6, 62), 1 - Math.exp(-dt * 0.55));

  if (!p.onWater) p.heading += Math.sin(p.roll) * clamp(p.speed / 36, 0.5, 1.5) * 0.62 * dt;
  else p.heading += bankIn * 0.25 * dt; // taxi steering

  const stall = !p.onWater && p.speed < 23;
  if (stall && G.t - (G.stallAt || 0) > 3) { G.stallAt = G.t; say('Stall warning — lower the nose or add throttle!', '#ffd28a'); }
  p.vz = p.onWater ? 0 : Math.sin(p.pitch) * p.speed - (stall ? (23 - p.speed) * 0.55 : 0);

  p.x += (Math.sin(p.heading) * p.speed + Math.sin(G.windDir) * G.windSpeed * (p.onWater ? 0.15 : 0.55)) * dt;
  p.y += (Math.cos(p.heading) * p.speed + Math.cos(G.windDir) * G.windSpeed * (p.onWater ? 0.15 : 0.55)) * dt;
  p.z += p.vz * dt;
  if (p.z > 260) { p.z = 260; }

  const fromCenter = Math.hypot(p.x, p.y - 350);
  if (fromCenter > WORLD_RADIUS && G.t - (G.boundsAt || 0) > 4) {
    G.boundsAt = G.t;
    say('You are leaving the rescue area — turn back!', '#ffd28a');
  }
  if (G.fuel < 22 && G.fuel > 0 && G.t - (G.fuelAt || 0) > 8) {
    G.fuelAt = G.t;
    say('Fuel low — finish the rescues and head for the lane.', '#ffd28a');
  }

  // Take off again from a skim.
  if (p.onWater && p.speed > 27 && pitchIn > 0.3 && engineOn) {
    p.onWater = false; p.z = 4.5; p.vz = 4;
    say('Airborne again.', '#bfe8d8', 1.8);
  }

  // Collisions.
  const ground = terrainHeight(p.x, p.y);
  const lh = LIGHTHOUSE;
  if (Math.hypot(p.x - lh.x, p.y - lh.y) < lh.radius + 7 && p.z < lh.base + lh.height) {
    endGame(false, 'You clipped the lighthouse. Watch the red-and-white tower on the channel island.');
    return;
  }
  if (ground > 2.5 && p.z <= ground + 2.5) {
    endGame(false, 'You flew into an island hillside. Give the green slopes a wider berth.');
    return;
  }
  if (p.z <= 3.2 && !p.onWater) {
    const onLane = Math.abs(p.x - LANE.x) < LANE.halfWidth && p.y > LANE.y0 && p.y < LANE.y1;
    const aligned = Math.abs(Math.sin(p.heading)) < 0.42;
    const gentle = p.vz > -10 && p.speed < 46 && Math.abs(p.roll) < 0.45;
    if (!gentle) {
      endGame(false, 'Hard splashdown — the seaplane broke up. Land slow, level, and gentle.');
      return;
    }
    p.z = 3.2; p.onWater = true; p.pitch = 0; p.roll *= 0.3;
    splash(p.x, p.y, 26);
    blip(220, 0.35, 'triangle', 0.2, -120);
    if (onLane && aligned && rescuedCount() === G.boats.length) {
      G.landed = true;
      endGame(true, '');
      return;
    }
    if (G.fuel <= 0) {
      endGame(false, onLane
        ? 'Down on the lane, but boats are still waiting and the tank is dry.'
        : 'Out of fuel and down on open water, short of the lane.');
      return;
    }
    say(onLane
      ? (aligned ? `${G.boats.length - rescuedCount()} boat(s) still waiting — throttle up, pitch up, go finish the job!` : 'On the lane but crooked — straighten up along the buoys.')
      : 'Skimming open water. Throttle up and pitch up to climb away.', '#bfe8d8', 4);
  }
  if (p.onWater) { p.z = 3.2; if (Math.random() < dt * 8) splash(p.x, p.y, 4); }

  updatePods(dt);
  if (audio.engine) {
    audio.engine.frequency.value = 46 + p.throttle * 58 + p.speed * 0.25;
    audio.engineGain.gain.value = engineOn && G.mode === 'playing' ? 0.028 + p.throttle * 0.03 : 0.006;
  }
}

function splash(x, y, n) {
  for (let i = 0; i < n; i++) {
    G.splashes.push({
      x, y, z: 0.5,
      vx: (Math.random() - 0.5) * 9, vy: (Math.random() - 0.5) * 9,
      vz: 5 + Math.random() * 8, age: 0, life: 0.7 + Math.random() * 0.5,
    });
  }
}

function updatePods(dt) {
  for (const pod of G.pods) {
    pod.age += dt;
    const chute = pod.age > 0.55;
    pod.vz -= (chute ? 30 : 24) * dt;
    if (chute) {
      pod.vz = Math.max(pod.vz, -13);
      pod.vx *= Math.exp(-dt * 1.6); pod.vy *= Math.exp(-dt * 1.6);
    }
    pod.x += (pod.vx + Math.sin(G.windDir) * G.windSpeed * 0.5) * dt;
    pod.y += (pod.vy + Math.cos(G.windDir) * G.windSpeed * 0.5) * dt;
    pod.z += pod.vz * dt;
    if (pod.z <= 1) {
      pod.dead = true;
      splash(pod.x, pod.y, 18);
      let hit = null, hd = 1e9;
      for (const b of G.boats) {
        if (b.rescued) continue;
        const d = Math.hypot(b.x - pod.x, b.y - pod.y);
        if (d < hd) { hd = d; hit = b; }
      }
      if (hit && hd <= 30 && G.mode === 'playing') {
        hit.rescued = true;
        const pts = 1000 + Math.round((30 - hd) * 20);
        G.score += pts;
        say(`Boat ${hit.id} rescued! +${pts} points (${rescuedCount()} of ${G.boats.length})`, '#a8f0c0', 4);
        blip(784, 0.18); setTimeout(() => blip(1046, 0.28), 140);
        if (rescuedCount() === G.boats.length) {
          say('Every boat rescued — land on the buoy lane to finish!', '#a8f0c0', 6);
        }
      } else if (G.mode === 'playing') {
        say(hit ? `Pod missed Boat ${hit.id} by ${Math.round(hd)} m — lead the drop less.` : 'Pod splashed down.', '#ffd28a', 2.6);
        blip(300, 0.25, 'triangle', 0.15, -140);
      }
    }
  }
  G.pods = G.pods.filter((p) => !p.dead);
  for (const s of G.splashes) {
    s.age += dt; s.vz -= 26 * dt;
    s.x += s.vx * dt; s.y += s.vy * dt; s.z = Math.max(0, s.z + s.vz * dt);
  }
  G.splashes = G.splashes.filter((s) => s.age < s.life);
  G.messages = G.messages.filter((m) => m.until > G.t);
}

// ---------------- 3D projection ----------------
// Camera sits behind and above the seaplane, looking along its heading.
let cam = null;
function makeCamera() {
  const p = G.plane;
  const fx = Math.sin(p.heading), fy = Math.cos(p.heading);
  const back = G.mode === 'title' ? 46 : 40;
  const pos = { x: p.x - fx * back, y: p.y - fy * back, z: p.z + 15 };
  const pitchDown = 0.17 + p.pitch * 0.35;
  let fwd = { x: fx * Math.cos(pitchDown), y: fy * Math.cos(pitchDown), z: -Math.sin(pitchDown) };
  const right = { x: Math.cos(p.heading), y: -Math.sin(p.heading), z: 0 };
  const up = {
    x: right.y * fwd.z - right.z * fwd.y,
    y: right.z * fwd.x - right.x * fwd.z,
    z: right.x * fwd.y - right.y * fwd.x,
  };
  const focal = H * 1.08;
  cam = { pos, fwd, right, up, focal, cx: G.mode === 'title' ? W * 0.67 : W / 2, cy: H * 0.48 };
}
function toCam(pt) {
  const dx = pt.x - cam.pos.x, dy = pt.y - cam.pos.y, dz = pt.z - cam.pos.z;
  return {
    x: dx * cam.right.x + dy * cam.right.y + dz * cam.right.z,
    y: dx * cam.up.x + dy * cam.up.y + dz * cam.up.z,
    d: dx * cam.fwd.x + dy * cam.fwd.y + dz * cam.fwd.z,
  };
}
function project(pt) {
  const c = toCam(pt);
  if (c.d < 2) return null;
  return { x: cam.cx + (c.x / c.d) * cam.focal, y: cam.cy - (c.y / c.d) * cam.focal, d: c.d, scale: cam.focal / c.d };
}
function projectDir(dir) {
  const d = dir.x * cam.fwd.x + dir.y * cam.fwd.y + dir.z * cam.fwd.z;
  if (d < 0.05) return null;
  const x = dir.x * cam.right.x + dir.y * cam.right.y + dir.z * cam.right.z;
  const y = dir.x * cam.up.x + dir.y * cam.up.y + dir.z * cam.up.z;
  return { x: cam.cx + (x / d) * cam.focal, y: cam.cy - (y / d) * cam.focal };
}

// Painter's-algorithm draw list: everything 3D becomes polygons/lines here.
let drawList = [];
function poly(pts, color, alpha = 1, stroke = null) {
  // Clip against the near plane in camera space, then project.
  let ptsC = pts.map(toCam);
  const clipped = [];
  for (let i = 0; i < ptsC.length; i++) {
    const a = ptsC[i], b = ptsC[(i + 1) % ptsC.length];
    if (a.d >= 4) clipped.push(a);
    if ((a.d >= 4) !== (b.d >= 4)) {
      const t = (4 - a.d) / (b.d - a.d);
      clipped.push({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), d: 4 });
    }
  }
  if (clipped.length < 3) return;
  const depth = clipped.reduce((s, c) => s + c.d, 0) / clipped.length;
  if (depth > 2600) return;
  const screen = clipped.map((c) => ({ x: cam.cx + (c.x / c.d) * cam.focal, y: cam.cy - (c.y / c.d) * cam.focal }));
  drawList.push({ depth, kind: 'poly', screen, color, alpha, stroke });
}
function line3(a, b, color, width = 2, alpha = 1) {
  const pa = project(a), pb = project(b);
  if (!pa || !pb) return;
  drawList.push({ depth: (pa.d + pb.d) / 2, kind: 'line', a: pa, b: pb, color, width, alpha });
}
function disc(center, radius, color, alpha = 1, z = null) {
  const pts = [];
  for (let i = 0; i < 22; i++) {
    const a = (i / 22) * TAU;
    pts.push({ x: center.x + Math.cos(a) * radius, y: center.y + Math.sin(a) * radius, z: z === null ? center.z : z });
  }
  poly(pts, color, alpha);
}
function ring(center, radius, color, width = 3, alpha = 0.9, dash = false) {
  const n = 36;
  for (let i = 0; i < n; i++) {
    if (dash && i % 2 === 1) continue;
    const a0 = (i / n) * TAU, a1 = ((i + 1) / n) * TAU;
    line3(
      { x: center.x + Math.cos(a0) * radius, y: center.y + Math.sin(a0) * radius, z: center.z },
      { x: center.x + Math.cos(a1) * radius, y: center.y + Math.sin(a1) * radius, z: center.z },
      color, width, alpha,
    );
  }
}
// Axis-aligned (heading-rotated) box from local corners.
function box(center, heading, sx, sy, sz, color, topColor = null) {
  const cos = Math.cos(heading), sin = Math.sin(heading);
  const corner = (lx, ly, lz) => ({
    x: center.x + lx * cos + ly * sin,
    y: center.y - lx * sin + ly * cos,
    z: center.z + lz,
  });
  const c = [
    corner(-sx, -sy, -sz), corner(sx, -sy, -sz), corner(sx, sy, -sz), corner(-sx, sy, -sz),
    corner(-sx, -sy, sz), corner(sx, -sy, sz), corner(sx, sy, sz), corner(-sx, sy, sz),
  ];
  const faces = [
    { idx: [4, 5, 6, 7], f: 1.12, top: true },
    { idx: [1, 2, 6, 5], f: 0.82 }, { idx: [3, 0, 4, 7], f: 0.68 },
    { idx: [2, 3, 7, 6], f: 0.95 }, { idx: [0, 1, 5, 4], f: 0.55 },
  ];
  for (const face of faces) {
    poly(face.idx.map((i) => c[i]), shade(topColor && face.top ? topColor : color, face.f));
  }
}
function cylinder(center, radius, z0, z1, color, segments = 12) {
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * TAU, a1 = ((i + 1) / segments) * TAU;
    const mid = (a0 + a1) / 2;
    const light = 0.72 + 0.38 * Math.max(0, Math.cos(mid - 2.2));
    poly([
      { x: center.x + Math.cos(a0) * radius, y: center.y + Math.sin(a0) * radius, z: z0 },
      { x: center.x + Math.cos(a1) * radius, y: center.y + Math.sin(a1) * radius, z: z0 },
      { x: center.x + Math.cos(a1) * radius, y: center.y + Math.sin(a1) * radius, z: z1 },
      { x: center.x + Math.cos(a0) * radius, y: center.y + Math.sin(a0) * radius, z: z1 },
    ], shade(color, light));
  }
  disc({ x: center.x, y: center.y, z: z1 }, radius, shade(color, 1.1));
}

// ---------------- scene builders ----------------
function buildIslands() {
  const rings = [1.0, 0.90, 0.80, 0.70, 0.60, 0.50, 0.40, 0.31, 0.22, 0.14, 0.06, 0.01];
  const stops = [[0, '#dcbd7f'], [0.10, '#b3ac63'], [0.28, '#7ba355'], [0.55, '#4f8145'], [0.82, '#3c6b3e'], [1, '#66755c']];
  const colorAt = (t) => {
    for (let i = 1; i < stops.length; i++) {
      if (t <= stops[i][0]) {
        const [t0, c0] = stops[i - 1], [t1, c1] = stops[i];
        const f = (t - t0) / (t1 - t0);
        const n0 = parseInt(c0.slice(1), 16), n1 = parseInt(c1.slice(1), 16);
        const mix = (sh) => Math.round(lerp((n0 >> sh) & 255, (n1 >> sh) & 255, f));
        return `#${((mix(16) << 16) | (mix(8) << 8) | mix(0)).toString(16).padStart(6, '0')}`;
      }
    }
    return stops[stops.length - 1][1];
  };
  for (const isl of ISLANDS) {
    if (Math.hypot(isl.x - G.plane.x, isl.y - G.plane.y) > 2100) continue;
    const seg = 30;
    const ringPts = rings.map((f) => {
      const pts = [];
      for (let i = 0; i < seg; i++) {
        const a = (i / seg) * TAU;
        const r = islandRadius(isl, a) * f;
        pts.push({
          x: isl.x + Math.cos(a) * r,
          y: isl.y + Math.sin(a) * r,
          z: f >= 1 ? -0.5 : isl.h * Math.pow(1 - f, 1.35),
          a,
        });
      }
      return pts;
    });
    for (let k = 0; k < rings.length - 1; k++) {
      for (let i = 0; i < seg; i++) {
        const j = (i + 1) % seg;
        const a = ringPts[k][i].a;
        const light = 0.78 + 0.34 * Math.max(0, Math.cos(a - 2.2));
        poly([ringPts[k][i], ringPts[k][j], ringPts[k + 1][j], ringPts[k + 1][i]],
          shade(colorAt(1 - (rings[k] + rings[k + 1]) / 2), light));
      }
    }
    // Foam collar at the waterline.
    ring({ x: isl.x, y: isl.y, z: 0.4 }, isl.r * 1.06, '#cfe8dd', 2, 0.35);
  }
}

function buildTrees() {
  for (const tr of scenery.trees) {
    const d = Math.hypot(tr.x - G.plane.x, tr.y - G.plane.y);
    if (d > 1150) continue;
    const s = tr.s;
    const green = tr.tone > 0.5 ? '#2f6b3c' : '#3d7d44';
    const seg = 6;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * TAU, a1 = ((i + 1) / seg) * TAU;
      const light = 0.7 + 0.45 * Math.max(0, Math.cos((a0 + a1) / 2 - 2.2));
      poly([
        { x: tr.x + Math.cos(a0) * s * 0.42, y: tr.y + Math.sin(a0) * s * 0.42, z: tr.z + s * 0.25 },
        { x: tr.x + Math.cos(a1) * s * 0.42, y: tr.y + Math.sin(a1) * s * 0.42, z: tr.z + s * 0.25 },
        { x: tr.x, y: tr.y, z: tr.z + s * 1.5 },
      ], shade(green, light));
    }
  }
}

function buildLane() {
  const { x, y0, y1, halfWidth } = LANE;
  poly([
    { x: x - halfWidth, y: y0, z: 0.35 }, { x: x + halfWidth, y: y0, z: 0.35 },
    { x: x + halfWidth, y: y1, z: 0.35 }, { x: x - halfWidth, y: y1, z: 0.35 },
  ], '#1d7d8c', 0.85);
  for (const side of [-1, 1]) {
    line3({ x: x + side * halfWidth, y: y0, z: 0.6 }, { x: x + side * halfWidth, y: y1, z: 0.6 }, '#ffffff', 3, 0.9);
  }
  for (let y = y0 + 14; y < y1 - 8; y += 34) {
    poly([
      { x: x - 2.2, y, z: 0.55 }, { x: x + 2.2, y, z: 0.55 },
      { x: x + 2.2, y: y + 17, z: 0.55 }, { x: x - 2.2, y: y + 17, z: 0.55 },
    ], '#ffffff', 0.85);
  }
  // Threshold bars at both ends.
  for (const yEnd of [y0 + 6, y1 - 14]) {
    for (let i = -2; i <= 2; i++) {
      poly([
        { x: x + i * 10 - 3, y: yEnd, z: 0.55 }, { x: x + i * 10 + 3, y: yEnd, z: 0.55 },
        { x: x + i * 10 + 3, y: yEnd + 8, z: 0.55 }, { x: x + i * 10 - 3, y: yEnd + 8, z: 0.55 },
      ], '#ffd166', 0.95);
    }
  }
  for (let y = y0; y <= y1; y += 50) {
    for (const side of [-1, 1]) {
      if (Math.hypot(x + side * (halfWidth + 5) - G.plane.x, y - G.plane.y) < 98) continue;
      const bob = Math.sin(G.t * 1.6 + y * 0.05) * 0.5;
      box({ x: x + side * (halfWidth + 5), y, z: 1.4 + bob }, 0, 1.5, 1.5, 1.4, '#e86a2a', '#f59a4a');
    }
  }
}

function buildLighthouse() {
  const lh = LIGHTHOUSE;
  const stripes = ['#e8e2d4', '#c63d2e', '#e8e2d4', '#c63d2e', '#e8e2d4'];
  const segH = lh.height / stripes.length;
  stripes.forEach((color, i) => {
    cylinder(lh, lh.radius - i * 0.55, lh.base + i * segH, lh.base + (i + 1) * segH, color, 14);
  });
  const top = lh.base + lh.height;
  cylinder(lh, lh.radius + 1.6, top, top + 3, '#33414e', 14);
  cylinder(lh, 4.6, top + 3, top + 10, '#ffe9a3', 10);
  // Conical roof.
  for (let i = 0; i < 12; i++) {
    const a0 = (i / 12) * TAU, a1 = ((i + 1) / 12) * TAU;
    poly([
      { x: lh.x + Math.cos(a0) * 6.4, y: lh.y + Math.sin(a0) * 6.4, z: top + 10 },
      { x: lh.x + Math.cos(a1) * 6.4, y: lh.y + Math.sin(a1) * 6.4, z: top + 10 },
      { x: lh.x, y: lh.y, z: top + 19 },
    ], shade('#33414e', 0.8 + 0.3 * Math.max(0, Math.cos((a0 + a1) / 2 - 2.2))));
  }
  // Rotating beam.
  const beamA = G.t * 0.55;
  const lamp = { x: lh.x, y: lh.y, z: top + 6.5 };
  for (const dir of [beamA, beamA + Math.PI]) {
    const spread = 0.05, len = 340;
    const tip = { x: lamp.x + Math.sin(dir) * len, y: lamp.y + Math.cos(dir) * len, z: lamp.z - 26 };
    const side = { x: Math.cos(dir) * len * spread, y: -Math.sin(dir) * len * spread, z: 0 };
    poly([lamp, { x: tip.x + side.x, y: tip.y + side.y, z: tip.z + 16 }, { x: tip.x - side.x, y: tip.y - side.y, z: tip.z - 16 }],
      '#ffe9a3', 0.07);
  }
}

function buildBoats() {
  for (const b of G.boats) {
    const bobZ = 1.2 + Math.sin(G.t * 1.3 + b.bob) * 0.45;
    const tilt = Math.sin(G.t * 0.9 + b.bob) * 0.05;
    const cos = Math.cos(b.heading), sin = Math.sin(b.heading);
    const local = (lx, ly, lz) => ({
      x: b.x + lx * cos + ly * sin,
      y: b.y - lx * sin + ly * cos,
      z: bobZ + lz + lx * tilt,
    });
    // Hull: tapered bow, flat stern.
    const hullTop = [local(-2.8, -8, 2.6), local(2.8, -8, 2.6), local(3.1, 3, 2.9), local(0, 9.5, 3.6), local(-3.1, 3, 2.9)];
    const hullBot = hullTop.map((pt) => ({ x: pt.x, y: pt.y, z: pt.z - 3.4 }));
    for (let i = 0; i < hullTop.length; i++) {
      const j = (i + 1) % hullTop.length;
      poly([hullBot[i], hullBot[j], hullTop[j], hullTop[i]], shade(b.hue, 0.72 + i * 0.07));
    }
    poly(hullTop, '#e8ddc8');
    box(local(0, -1.5, 4.6), b.heading, 2.0, 2.8, 1.9, '#f2ead8', '#c9b896');
    box(local(0, -1.5, 5.4), b.heading, 2.05, 1.6, 0.7, '#274b5e');
    line3(local(0, 4.5, 3), local(0, 4.5, 15), '#5a4632', 3);
    poly([local(0, 4.5, 15), local(0, 4.5, 12.6), local(3.6, 4.5, 13.8)], b.rescued ? '#3fae62' : '#e86a2a');
    // Wake / foam.
    ring({ x: b.x, y: b.y, z: 0.35 }, 12 + Math.sin(G.t * 1.4 + b.bob) * 1.6, '#d8efe6', 2, 0.4);
    // Target ring: dashed amber while stranded, solid green once rescued.
    const pulse = 30 + Math.sin(G.t * 2.4 + b.bob) * 1.8;
    ring({ x: b.x, y: b.y, z: 0.5 }, b.rescued ? 30 : pulse,
      b.rescued ? '#57d98a' : '#ffb02e', 4, 0.95, !b.rescued);
    if (!b.rescued) {
      // Flare: bright head climbing and drifting, with a smoke trail.
      const cycle = (G.t * 0.45 + b.bob * 0.37) % 1;
      const fx = b.x + Math.sin(G.windDir) * cycle * 26;
      const fy = b.y + Math.cos(G.windDir) * cycle * 26;
      const fz = 8 + cycle * 58;
      line3({ x: b.x, y: b.y, z: 6 }, { x: fx, y: fy, z: fz }, '#ffb02e', 2, 0.35 * (1 - cycle));
      const head = project({ x: fx, y: fy, z: fz });
      if (head) {
        drawList.push({ depth: head.d - 1, kind: 'glow', x: head.x, y: head.y, r: clamp(head.scale * 3.2, 5, 26), color: '#ffcf5e' });
      }
    }
  }
}

function buildPodsAndSplashes() {
  for (const pod of G.pods) {
    box({ x: pod.x, y: pod.y, z: pod.z }, 0, 1.7, 1.7, 2.2, '#e86a2a', '#f59a4a');
    if (pod.age > 0.55) {
      const canopy = { x: pod.x, y: pod.y, z: pod.z + 7.5 };
      disc(canopy, 6.4, '#f2ead8', 0.96);
      ring(canopy, 6.4, '#e86a2a', 3, 0.95);
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * TAU + 0.4;
        line3({ x: canopy.x + Math.cos(a) * 6.2, y: canopy.y + Math.sin(a) * 6.2, z: canopy.z },
          { x: pod.x, y: pod.y, z: pod.z + 2.2 }, '#3a3a3a', 1.5, 0.8);
      }
    }
  }
  for (const s of G.splashes) {
    const pt = project(s);
    if (pt) drawList.push({ depth: pt.d, kind: 'dot', x: pt.x, y: pt.y, r: clamp(pt.scale * 0.55, 1, 5), color: '#eaf7f2', alpha: 0.85 * (1 - s.age / s.life) });
  }
}

// The seaplane: local axes x=right, y=forward, z=up, then roll/pitch/yaw.
function buildPlane() {
  const p = G.plane;
  const cosR = Math.cos(p.roll), sinR = Math.sin(p.roll);
  const cosP = Math.cos(p.pitch), sinP = Math.sin(p.pitch);
  const cosH = Math.cos(p.heading), sinH = Math.sin(p.heading);
  const L = (lx, ly, lz) => {
    const x1 = lx * cosR - lz * sinR;
    const z1 = lx * sinR + lz * cosR;
    const y2 = ly * cosP - z1 * sinP;
    const z2 = ly * sinP + z1 * cosP;
    return { x: p.x + x1 * cosH + y2 * sinH, y: p.y - x1 * sinH + y2 * cosH, z: p.z + z2 };
  };
  const prism = (sections, colorFn, xoff = 0) => {
    // sections: [{y, hw (half width), zc, hh (half height)}] nose-to-tail
    const ringOf = (s) => [L(xoff - s.hw, s.y, s.zc - s.hh), L(xoff + s.hw, s.y, s.zc - s.hh), L(xoff + s.hw, s.y, s.zc + s.hh), L(xoff - s.hw, s.y, s.zc + s.hh)];
    for (let i = 0; i < sections.length - 1; i++) {
      const a = ringOf(sections[i]), b = ringOf(sections[i + 1]);
      const base = colorFn(i);
      const lights = [0.55, 0.8, 1.14, 0.68];
      for (let f = 0; f < 4; f++) {
        const j = (f + 1) % 4;
        poly([a[f], a[j], b[j], b[f]], shade(base, lights[f]));
      }
    }
    poly(ringOf(sections[0]), shade(colorFn(0), 0.9));
    poly(ringOf(sections[sections.length - 1]), shade(colorFn(sections.length - 2), 0.75));
  };
  // Fuselage: orange nose, white cabin, orange band, white tail cone.
  prism([
    { y: 8.6, hw: 0.7, zc: 0, hh: 0.9 },
    { y: 6.4, hw: 1.7, zc: 0, hh: 1.8 },
    { y: 3.4, hw: 2.0, zc: 0.2, hh: 2.1 },
    { y: -0.6, hw: 2.05, zc: 0.3, hh: 2.15 },
    { y: -3.4, hw: 1.8, zc: 0.5, hh: 1.9 },
    { y: -6.4, hw: 1.15, zc: 0.9, hh: 1.35 },
    { y: -9.2, hw: 0.45, zc: 1.35, hh: 0.8 },
  ], (i) => ['#e86a2a', '#f4efe4', '#f4efe4', '#e86a2a', '#f4efe4', '#f4efe4'][i] || '#f4efe4');
  // Canopy glass.
  prism([
    { y: 4.6, hw: 1.25, zc: 2.0, hh: 0.75 },
    { y: 1.4, hw: 1.45, zc: 2.25, hh: 0.85 },
    { y: -0.8, hw: 1.2, zc: 2.3, hh: 0.7 },
  ], () => '#1d4258');
  // Wing: white centre, orange tips, slight dihedral via two panels.
  const wingPanel = (x0, x1, color) => {
    const z0 = 2.55 + Math.abs(x0) * 0.045, z1 = 2.55 + Math.abs(x1) * 0.045;
    const pts = [L(x0, 2.5, z0), L(x1, 2.1, z1), L(x1, -1.7, z1), L(x0, -1.9, z0)];
    poly(pts, shade(color, 1.1));
    const under = pts.map((pt) => ({ ...pt, z: pt.z - 0.42 }));
    poly(under, shade(color, 0.6));
    poly([pts[1], pts[2], under[2], under[1]], shade(color, 0.8));
    poly([pts[2], pts[3], under[3], under[2]], shade(color, 0.72));
  };
  wingPanel(-4.6, 4.6, '#f4efe4');
  wingPanel(4.6, 11.4, '#e86a2a');
  wingPanel(-11.4, -4.6, '#e86a2a');
  // Tailplane + fin.
  poly([L(-4.4, -8.2, 2.0), L(4.4, -8.2, 2.0), L(3.8, -10.3, 2.0), L(-3.8, -10.3, 2.0)], shade('#e86a2a', 1.08));
  for (const fx of [-0.38, 0.38]) {
    poly([L(fx, -6.2, 1.6), L(fx, -10.4, 1.9), L(fx, -10.2, 5.6), L(fx, -8.0, 5.2)], shade('#e86a2a', fx > 0 ? 1.05 : 0.8));
    poly([L(fx * 1.15, -8.7, 4.85), L(fx * 1.15, -10.15, 5.3), L(fx * 1.15, -10.1, 4.15)], '#f4efe4');
  }
  poly([L(-0.38, -8.0, 5.2), L(0.38, -8.0, 5.2), L(0.38, -10.2, 5.6), L(-0.38, -10.2, 5.6)], shade('#e86a2a', 1.12));
  // Pontoons + struts.
  for (const side of [-1, 1]) {
    prism([
      { y: 6.8, hw: 0.55, zc: -4.1, hh: 0.6 },
      { y: 4.6, hw: 0.95, zc: -4.5, hh: 0.95 },
      { y: -2.6, hw: 0.95, zc: -4.5, hh: 0.95 },
      { y: -5.4, hw: 0.5, zc: -4.0, hh: 0.6 },
    ] , () => '#e86a2a', side * 3.1);
    line3(L(side * 1.4, 3.2, -1.6), L(side * 3.1, 3.4, -3.8), '#33414e', 4);
    line3(L(side * 1.4, -1.8, -1.6), L(side * 3.1, -2.2, -3.8), '#33414e', 4);
    line3(L(side * 4.4, 1.2, 2.4), L(side * 3.1, 0.4, -3.8), '#33414e', 3);
  }
  // Propeller disc + blades at the nose.
  const discPts = [];
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * TAU;
    discPts.push(L(Math.cos(a) * 4.4, 9.0, Math.sin(a) * 4.4));
  }
  poly(discPts, '#2b2b2b', 0.16);
  const bladeA = G.t * 38;
  for (const off of [0, Math.PI]) {
    line3(L(0, 9.05, 0), L(Math.cos(bladeA + off) * 4.3, 9.05, Math.sin(bladeA + off) * 4.3), '#22252a', 5, 0.75);
  }
  // Rescue cross on the wing centre (drawn as two thin boxes above the wing).
  for (const sx of [-8, 8]) {
    box(L(sx, 0.2, 3.05), p.heading, 0.5, 1.55, 0.07, '#ffffff');
    box(L(sx, 0.2, 3.06), p.heading, 1.55, 0.5, 0.07, '#ffffff');
  }
  // Shadow on the water.
  const groundZ = Math.max(0.3, terrainHeight(p.x, p.y) + 0.3);
  const shadowScale = clamp(1.5 - p.z / 160, 0.55, 1.5);
  disc({ x: p.x + 6, y: p.y - 4, z: groundZ }, 11 * shadowScale, '#06222b', clamp(0.24 - p.z / 600, 0.04, 0.24));
}

// ---------------- sky, sea, clouds ----------------
function renderBackdrop() {
  const horizon = projectDir({ x: Math.sin(G.plane.heading), y: Math.cos(G.plane.heading), z: 0 });
  const horizonY = horizon ? horizon.y : H * 0.42;
  const sky = ctx.createLinearGradient(0, 0, 0, Math.max(horizonY, 1));
  sky.addColorStop(0, '#2e6f92');
  sky.addColorStop(0.45, '#7fb2b5');
  sky.addColorStop(0.78, '#f2c184');
  sky.addColorStop(1, '#f7a56b');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, W, Math.max(horizonY, 0));
  // Sun, low in the west-northwest.
  const sunDir = { x: Math.sin(-0.26) * Math.cos(0.05), y: Math.cos(-0.26) * Math.cos(0.05), z: Math.sin(0.05) };
  const sun = projectDir(sunDir);
  if (sun && sun.y < horizonY + 30) {
    const glow = ctx.createRadialGradient(sun.x, sun.y, 4, sun.x, sun.y, 190);
    glow.addColorStop(0, 'rgba(255,226,160,0.95)');
    glow.addColorStop(0.25, 'rgba(255,190,110,0.45)');
    glow.addColorStop(1, 'rgba(255,170,90,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(sun.x - 200, sun.y - 200, 400, 400);
    ctx.fillStyle = '#fff3cf';
    ctx.beginPath(); ctx.arc(sun.x, sun.y, 30, 0, TAU); ctx.fill();
  }
  // Sea.
  const sea = ctx.createLinearGradient(0, horizonY, 0, H);
  sea.addColorStop(0, '#3d8b96');
  sea.addColorStop(0.25, '#1f6f80');
  sea.addColorStop(1, '#0d4757');
  ctx.fillStyle = sea;
  ctx.fillRect(0, horizonY, W, H - horizonY);
  if (sun) {
    // Golden glitter path under the sun.
    const grad = ctx.createLinearGradient(0, horizonY, 0, H);
    grad.addColorStop(0, 'rgba(255,196,120,0.40)');
    grad.addColorStop(1, 'rgba(255,170,90,0.05)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(sun.x - 26, horizonY);
    ctx.lineTo(sun.x + 26, horizonY);
    ctx.lineTo(sun.x + W * 0.16, H);
    ctx.lineTo(sun.x - W * 0.16, H);
    ctx.closePath(); ctx.fill();
  }
  // Wave sparkles.
  ctx.lineCap = 'round';
  for (const w of scenery.waves) {
    const a = project({ x: w.x, y: w.y, z: 0.25 });
    if (!a || a.d > 1500 || a.x < -40 || a.x > W + 40 || a.y < horizonY || a.y > H + 10) continue;
    const tw = 0.5 + 0.5 * Math.sin(G.t * 1.8 + w.ph);
    const len = clamp(w.len * a.scale, 2, 42);
    ctx.strokeStyle = `rgba(214,240,232,${0.10 + tw * 0.22})`;
    ctx.lineWidth = clamp(a.scale * 0.5, 1, 3);
    ctx.beginPath();
    ctx.moveTo(a.x - len / 2, a.y);
    ctx.lineTo(a.x + len / 2, a.y);
    ctx.stroke();
  }
  // Clouds: warm billboards, far to near.
  const clouds = scenery.clouds
    .map((c) => ({ c, pt: project(c) }))
    .filter((o) => o.pt && o.pt.d > 120)
    .sort((a, b) => b.pt.d - a.pt.d);
  for (const { c, pt } of clouds) {
    const s = c.s * pt.scale;
    if (s < 6 || pt.x < -s * 2 || pt.x > W + s * 2 || pt.y < -s || pt.y > horizonY + 6) continue;
    ctx.fillStyle = c.tone > 0.5 ? 'rgba(255,238,218,0.85)' : 'rgba(252,219,196,0.78)';
    for (const [ox, oy, r] of [[0, 0, 0.34], [-0.34, 0.05, 0.26], [0.34, 0.04, 0.28], [-0.15, -0.13, 0.25], [0.16, -0.11, 0.23], [-0.55, 0.10, 0.18], [0.56, 0.09, 0.19]]) {
      ctx.beginPath();
      ctx.ellipse(pt.x + ox * s, pt.y + oy * s * 0.55, r * s, r * s * 0.62, 0, 0, TAU);
      ctx.fill();
    }
  }
}

function renderScene() {
  makeCamera();
  const shakeX = G.shake > 0 ? (Math.random() - 0.5) * G.shake : 0;
  const shakeY = G.shake > 0 ? (Math.random() - 0.5) * G.shake : 0;
  G.shake = Math.max(0, G.shake - 0.7);
  ctx.save();
  ctx.translate(shakeX, shakeY);
  renderBackdrop();
  drawList = [];
  buildLane();
  buildIslands();
  buildTrees();
  buildLighthouse();
  buildBoats();
  buildPodsAndSplashes();
  buildPlane();
  drawList.sort((a, b) => b.depth - a.depth);
  for (const item of drawList) {
    ctx.globalAlpha = item.alpha === undefined ? 1 : item.alpha;
    if (item.kind === 'poly') {
      ctx.fillStyle = item.color;
      ctx.beginPath();
      item.screen.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
      ctx.closePath(); ctx.fill();
      if (item.stroke) { ctx.strokeStyle = item.stroke; ctx.lineWidth = 1.5; ctx.stroke(); }
    } else if (item.kind === 'line') {
      ctx.strokeStyle = item.color;
      ctx.lineWidth = item.width;
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(item.a.x, item.a.y); ctx.lineTo(item.b.x, item.b.y); ctx.stroke();
    } else if (item.kind === 'dot') {
      ctx.fillStyle = item.color;
      ctx.beginPath(); ctx.arc(item.x, item.y, item.r, 0, TAU); ctx.fill();
    } else if (item.kind === 'glow') {
      const g = ctx.createRadialGradient(item.x, item.y, 1, item.x, item.y, item.r);
      g.addColorStop(0, 'rgba(255,240,190,0.95)');
      g.addColorStop(0.4, 'rgba(255,180,80,0.55)');
      g.addColorStop(1, 'rgba(255,160,60,0)');
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(item.x, item.y, item.r, 0, TAU); ctx.fill();
      ctx.fillStyle = '#fff6da';
      ctx.beginPath(); ctx.arc(item.x, item.y, Math.max(2, item.r * 0.22), 0, TAU); ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
  ctx.restore();
}

// ---------------- HUD ----------------
const FONT = '"Segoe UI", system-ui, -apple-system, sans-serif';
function panel(x, y, w, h, alpha = 0.62) {
  ctx.fillStyle = `rgba(8,38,48,${alpha})`;
  ctx.strokeStyle = 'rgba(190,230,220,0.35)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 12);
  ctx.fill(); ctx.stroke();
}
function text(str, x, y, size, color = '#f4efe4', align = 'left', weight = 600) {
  ctx.font = `${weight} ${size}px ${FONT}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(str, x, y);
}
const fmtTime = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const compass = (h) => ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(((h % TAU) + TAU) % TAU / (TAU / 8)) % 8];

function renderHUD() {
  const p = G.plane;
  // Top bar: rescues / score / time / fuel.
  panel(18, 16, 430, 58);
  text(`RESCUES  ${rescuedCount()} / ${G.boats.length}`, 38, 45, 25, '#a8f0c0', 'left', 800);
  for (let i = 0; i < G.boats.length; i++) {
    ctx.fillStyle = G.boats[i].rescued ? '#57d98a' : 'rgba(244,239,228,0.28)';
    ctx.beginPath(); ctx.arc(268 + i * 34, 45, 11, 0, TAU); ctx.fill();
    text(String(i + 1), 268 + i * 34, 46, 14, G.boats[i].rescued ? '#08301c' : '#f4efe4', 'center', 800);
  }
  panel(W / 2 - 150, 16, 300, 58);
  text(`SCORE  ${G.score.toLocaleString('en-US')}`, W / 2, 37, 24, '#ffe9b8', 'center', 800);
  text(`TIME  ${fmtTime(G.time)}`, W / 2, 61, 16, '#cfe8dd', 'center', 600);
  panel(W - 348, 16, 330, 58);
  text('FUEL', W - 328, 37, 17, '#cfe8dd', 'left', 700);
  const fuelW = 218;
  ctx.fillStyle = 'rgba(244,239,228,0.18)';
  ctx.beginPath(); ctx.roundRect(W - 268, 28, fuelW, 17, 8); ctx.fill();
  ctx.fillStyle = G.fuel > 30 ? '#57d98a' : G.fuel > 14 ? '#ffb02e' : '#ff6b57';
  if (G.fuel > 0.5) {
    ctx.beginPath(); ctx.roundRect(W - 268, 28, Math.max(10, fuelW * G.fuel / 100), 17, 8); ctx.fill();
  }
  text(`${Math.ceil(G.fuel)}%`, W - 328, 61, 16, '#f4efe4', 'left', 700);
  text(`PODS  ${G.podsLeft}`, W - 180, 61, 16, '#ffd9a8', 'left', 700);

  // Bottom-left instruments.
  panel(18, H - 128, 300, 110);
  text(`ALT   ${Math.max(0, Math.round(p.z * 3.28))} ft`, 38, H - 102, 23, '#f4efe4', 'left', 700);
  text(`SPEED ${Math.round(p.speed * 1.94)} kt`, 38, H - 70, 23, '#f4efe4', 'left', 700);
  text(`HDG   ${String(Math.round(((p.heading * 180 / Math.PI) % 360 + 360) % 360)).padStart(3, '0')}° ${compass(p.heading)}`, 38, H - 38, 23, '#f4efe4', 'left', 700);
  // Artificial horizon mini.
  const hx = 268, hy = H - 73, hr = 34;
  ctx.save();
  ctx.beginPath(); ctx.arc(hx, hy, hr, 0, TAU); ctx.clip();
  ctx.translate(hx, hy); ctx.rotate(-p.roll);
  ctx.fillStyle = '#7fb2b5'; ctx.fillRect(-hr, -hr + p.pitch * 60, hr * 2, hr);
  ctx.fillStyle = '#1f6f80'; ctx.fillRect(-hr, p.pitch * 60, hr * 2, hr);
  ctx.fillStyle = '#ffffff'; ctx.fillRect(-hr, p.pitch * 60 - 1, hr * 2, 2);
  ctx.restore();
  ctx.strokeStyle = 'rgba(190,230,220,0.6)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(hx, hy, hr, 0, TAU); ctx.stroke();
  ctx.strokeStyle = '#ffb02e'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(hx - 18, hy); ctx.lineTo(hx - 5, hy); ctx.lineTo(hx, hy + 5); ctx.lineTo(hx + 5, hy); ctx.lineTo(hx + 18, hy); ctx.stroke();

  // Bottom-right: wind + throttle.
  panel(W - 318, H - 128, 300, 110);
  text(`WIND  ${Math.round(G.windSpeed * 1.94)} kt ${compass(G.windDir)}`, W - 298, H - 102, 22, '#f4efe4', 'left', 700);
  const wa = G.windDir - p.heading;
  const wx = W - 66, wy = H - 100;
  ctx.strokeStyle = '#8fd8e8'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(wx, wy, 20, 0, TAU); ctx.stroke();
  ctx.fillStyle = '#8fd8e8';
  ctx.beginPath();
  ctx.moveTo(wx + Math.sin(wa) * 15, wy - Math.cos(wa) * 15);
  ctx.lineTo(wx + Math.sin(wa + 2.5) * 9, wy - Math.cos(wa + 2.5) * 9);
  ctx.lineTo(wx + Math.sin(wa - 2.5) * 9, wy - Math.cos(wa - 2.5) * 9);
  ctx.closePath(); ctx.fill();
  text('THROTTLE', W - 298, H - 66, 16, '#cfe8dd', 'left', 700);
  ctx.fillStyle = 'rgba(244,239,228,0.18)';
  ctx.beginPath(); ctx.roundRect(W - 298, H - 52, 260, 15, 7); ctx.fill();
  ctx.fillStyle = '#ffb02e';
  ctx.beginPath(); ctx.roundRect(W - 298, H - 52, Math.max(8, 260 * p.throttle), 15, 7); ctx.fill();
  text(G.mode === 'win' || G.mode === 'lose' ? 'ENTER: fly again' : p.onWater ? 'ON WATER — pitch up to take off' : 'SPACE / CLICK: drop pod', W - 298, H - 26, 15, '#ffd9a8', 'left', 600);

  renderRadar();
  if (G.mode === 'playing' || G.mode === 'paused') renderTargetMarker();

  // Message banner (below the top bar, centred).
  const msgs = G.messages.filter((m) => m.until > G.t);
  if (msgs.length) {
    const m = msgs[msgs.length - 1];
    ctx.font = `700 21px ${FONT}`;
    const w = ctx.measureText(m.text).width + 44;
    panel(W / 2 - w / 2, 90, w, 42, 0.72);
    text(m.text, W / 2, 112, 21, m.color, 'center', 700);
  }
}

function renderRadar() {
  const cx = W / 2, cy = H - 70, r = 56;
  ctx.fillStyle = 'rgba(8,38,48,0.62)';
  ctx.strokeStyle = 'rgba(190,230,220,0.4)';
  ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, TAU); ctx.fill(); ctx.stroke();
  const scale = r / 1250;
  const plot = (x, y) => [cx + x * scale, cy - (y - 350) * scale];
  ctx.fillStyle = 'rgba(111,154,78,0.9)';
  for (const isl of ISLANDS) {
    const [x, y] = plot(isl.x, isl.y);
    ctx.beginPath(); ctx.arc(x, y, Math.max(3, isl.r * scale), 0, TAU); ctx.fill();
  }
  const [lx, ly] = plot(LANE.x, (LANE.y0 + LANE.y1) / 2);
  ctx.fillStyle = '#ffd166';
  ctx.fillRect(lx - 2.5, ly - 9, 5, 18);
  for (const b of G.boats) {
    const [x, y] = plot(b.x, b.y);
    ctx.fillStyle = b.rescued ? '#57d98a' : (Math.sin(G.t * 5) > 0 ? '#ffb02e' : '#ff7a3c');
    ctx.beginPath(); ctx.arc(x, y, 4.5, 0, TAU); ctx.fill();
  }
  const [px, py] = plot(G.plane.x, G.plane.y);
  ctx.save();
  ctx.translate(px, py); ctx.rotate(G.plane.heading);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath(); ctx.moveTo(0, -8); ctx.lineTo(5.5, 6); ctx.lineTo(0, 3); ctx.lineTo(-5.5, 6); ctx.closePath(); ctx.fill();
  ctx.restore();
  text('N', cx, cy - r + 12, 13, '#cfe8dd', 'center', 800);
}

function renderTargetMarker() {
  const near = nearestBoat();
  const goal = near
    ? { x: near.boat.x, y: near.boat.y, z: 16, label: `BOAT ${near.boat.id} · ${Math.round(near.dist)} m`, color: '#ffb02e' }
    : { x: LANE.x, y: (LANE.y0 + LANE.y1) / 2, z: 14, label: `LAND ON THE LANE · ${Math.round(Math.hypot(LANE.x - G.plane.x, (LANE.y0 + LANE.y1) / 2 - G.plane.y))} m`, color: '#57d98a' };
  const pt = project(goal);
  const onScreen = pt && pt.x > 70 && pt.x < W - 70 && pt.y > 110 && pt.y < H - 150;
  if (onScreen) {
    ctx.strokeStyle = goal.color; ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y - 17); ctx.lineTo(pt.x + 13, pt.y); ctx.lineTo(pt.x, pt.y + 17); ctx.lineTo(pt.x - 13, pt.y);
    ctx.closePath(); ctx.stroke();
    ctx.font = `800 17px ${FONT}`;
    const w = ctx.measureText(goal.label).width + 26;
    panel(pt.x - w / 2, pt.y - 56, w, 30, 0.7);
    text(goal.label, pt.x, pt.y - 40, 17, goal.color, 'center', 800);
  } else {
    // Edge arrow pointing toward the goal.
    const dx = goal.x - G.plane.x, dy = goal.y - G.plane.y;
    const rel = Math.atan2(dx, dy) - G.plane.heading;
    const ex = clamp(W / 2 + Math.sin(rel) * (W / 2 - 90), 80, W - 80);
    const ey = clamp(H / 2 - Math.cos(rel) * (H / 2 - 170), 150, H - 190);
    ctx.save();
    ctx.translate(ex, ey); ctx.rotate(rel);
    ctx.fillStyle = goal.color;
    ctx.beginPath(); ctx.moveTo(0, -22); ctx.lineTo(15, 14); ctx.lineTo(0, 6); ctx.lineTo(-15, 14); ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.font = `800 16px ${FONT}`;
    const w = ctx.measureText(goal.label).width + 24;
    panel(clamp(ex - w / 2, 12, W - w - 12), ey + 26, w, 29, 0.7);
    text(goal.label, clamp(ex, 12 + w / 2, W - w / 2 - 12), ey + 41, 16, goal.color, 'center', 800);
  }
}

// ---------------- overlays ----------------
function keyCap(label, x, y) {
  ctx.font = `800 15px ${FONT}`;
  const w = ctx.measureText(label).width + 18;
  ctx.fillStyle = 'rgba(244,239,228,0.92)';
  ctx.beginPath(); ctx.roundRect(x, y - 13, w, 26, 6); ctx.fill();
  text(label, x + w / 2, y + 1, 15, '#12303c', 'center', 800);
  return w;
}

function renderTitle() {
  const x = 56, y = 64, w = 560, h = 560;
  panel(x, y, w, h, 0.78);
  text('TIDEWATER', x + 40, y + 66, 62, '#ffffff', 'left', 900);
  text('RESCUE', x + 40, y + 128, 62, '#ffb02e', 'left', 900);
  text('Golden hour. Five boats stranded. One seaplane.', x + 40, y + 172, 20, '#cfe8dd', 'left', 600);
  const lines = [
    'Fly to each flare, line up over the amber ring,',
    'and drop a rescue pod inside it. Mind your fuel,',
    'ride out the gusts, keep clear of islands and the',
    'lighthouse — then land on the buoy-marked lane.',
  ];
  lines.forEach((s, i) => text(s, x + 40, y + 210 + i * 28, 19, '#f4efe4', 'left', 500));
  let cy = y + 348;
  const rows = [
    [['W', 'A', 'S', 'D'], 'or arrows — pitch & bank (mouse steers too)'],
    [['SHIFT'], 'throttle up      CTRL throttle down      wheel works'],
    [['SPACE'], 'drop rescue pod (or click)'],
    [['P'], 'pause        R restart        M mute'],
  ];
  for (const [caps, desc] of rows) {
    let cx = x + 40;
    for (const cap of caps) cx += keyCap(cap, cx, cy) + 7;
    text(desc, cx + 8, cy + 1, 17.5, '#e8f2ec', 'left', 600);
    cy += 44;
  }
  const pulse = 0.75 + 0.25 * Math.sin(G.t * 3);
  ctx.globalAlpha = pulse;
  text('Press ENTER or click to take off', x + 40, y + h - 38, 24, '#a8f0c0', 'left', 800);
  ctx.globalAlpha = 1;
}

function renderEnd() {
  const win = G.mode === 'win';
  const w = 640, h = 330, x = W / 2 - w / 2, y = H / 2 - h / 2 - 86;
  panel(x, y, w, h, 0.88);
  text(win ? 'ALL RESCUED!' : 'MISSION LOST', W / 2, y + 70, 52, win ? '#57d98a' : '#ff8a75', 'center', 900);
  // Wrap the reason to the panel width.
  ctx.font = `600 20px ${FONT}`;
  const words = G.endReason.split(' ');
  const lines = [];
  let line = '';
  for (const word of words) {
    if (ctx.measureText(`${line} ${word}`).width > w - 90 && line) { lines.push(line); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  lines.forEach((s, i) => text(s, W / 2, y + 128 + i * 30, 20, '#f4efe4', 'center', 600));
  const statsY = y + 140 + lines.length * 30 + 26;
  text(`RESCUES  ${rescuedCount()} / ${G.boats.length}`, W / 2 - 170, statsY, 22, '#a8f0c0', 'center', 800);
  text(`TIME  ${fmtTime(G.time)}`, W / 2, statsY, 22, '#cfe8dd', 'center', 800);
  text(`SCORE  ${G.score.toLocaleString('en-US')}`, W / 2 + 180, statsY, 22, '#ffe9b8', 'center', 800);
  const pulse = 0.75 + 0.25 * Math.sin(G.t * 3);
  ctx.globalAlpha = pulse;
  text('Press ENTER or click to fly again', W / 2, y + h - 42, 23, '#ffffff', 'center', 800);
  ctx.globalAlpha = 1;
}

function renderPaused() {
  panel(W / 2 - 220, H / 2 - 90, 440, 150, 0.82);
  text('PAUSED', W / 2, H / 2 - 42, 44, '#ffffff', 'center', 900);
  text('Press P to resume · R to restart', W / 2, H / 2 + 18, 20, '#cfe8dd', 'center', 600);
}

// ---------------- deterministic screenshot scenes ----------------
function setupShot(name) {
  resetGame();
  G.t = 12.4;
  if (name === 'title') {
    G.mode = 'title';
    G.plane = { x: -40, y: -300, z: 66, heading: 0.06, pitch: 0.03, roll: 0.08, speed: 36, throttle: 0.55, vz: 0, onWater: false };
  } else if (name === 'flight') {
    G.mode = 'playing';
    G.plane = { x: -6, y: -262, z: 74, heading: 0.10, pitch: 0.02, roll: -0.14, speed: 39, throttle: 0.62, vz: 0, onWater: false };
    G.boats[4].rescued = true;
    G.score = 1420; G.fuel = 81; G.time = 47; G.podsLeft = 12;
    say('Boat 1 ahead — line up over the amber ring!', '#ffe9b8', 99);
  } else if (name === 'drop') {
    G.mode = 'playing';
    G.plane = { x: -34, y: -212, z: 88, heading: 0.28, pitch: 0.0, roll: 0.16, speed: 37, throttle: 0.58, vz: 0, onWater: false };
    G.boats[4].rescued = true;
    G.score = 1420; G.fuel = 76; G.time = 63; G.podsLeft = 11;
    G.pods.push({ x: 56, y: -106, z: 42, vx: 8, vy: 18, vz: -12, age: 1.4 });
    say('Pod away — parachute open!', '#a8f0c0', 99);
  } else if (name === 'win') {
    G.mode = 'win';
    G.plane = { x: 0, y: -318, z: 3.2, heading: 0.07, pitch: 0, roll: 0, speed: 0, throttle: 0, vz: 0, onWater: true };
    G.boats.forEach((b) => { b.rescued = true; });
    G.score = 7985; G.fuel = 34; G.time = 168; G.podsLeft = 7;
    G.endReason = 'All 5 boats rescued and safely landed. Fuel bonus +340, time bonus +360.';
  } else if (name === 'lose') {
    G.mode = 'lose';
    G.plane = { x: 40, y: -120, z: 26, heading: 0.5, pitch: -0.2, roll: 0.5, speed: 18, throttle: 0.2, vz: -8, onWater: false };
    G.boats[0].rescued = true; G.boats[4].rescued = true;
    G.score = 2860; G.fuel = 12; G.time = 121; G.podsLeft = 8;
    G.endReason = 'Hard splashdown — the seaplane broke up. Land slow, level, and gentle.';
  }
}

// ---------------- main loop ----------------
if (SHOT) setupShot(SHOT);
let last = performance.now();
function frame(now) {
  const dt = SHOT ? 0 : clamp((now - last) / 1000, 0, 0.05);
  last = now;
  if (!SHOT && G.mode !== 'paused') update(dt);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  renderScene();
  if (G.mode === 'title') renderTitle();
  else {
    renderHUD();
    if (G.mode === 'paused') renderPaused();
    if (G.mode === 'win' || G.mode === 'lose') renderEnd();
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
