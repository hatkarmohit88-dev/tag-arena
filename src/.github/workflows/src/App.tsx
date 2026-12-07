import React, { useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import * as THREE from "three";

// ---------------- Config ----------------
const ARENA = 14; // half size of the square arena
const ROUND_TIME = 20; // seconds per round
const ROUNDS_TO_WIN = 3; // best of 5
const TAG_DIST = 1.5; // get this close to the bot to tag it

type Diff = {
  key: string;
  label: string;
  tagline: string;
  body: string;
  accent: string;
  visor: string;
  limbs: string;
  speed: number;
  smart: number; // how well it avoids walls and corners
};

const DIFFS: Diff[] = [
  { key: "simple", label: "Simple", tagline: "Slow", body: "#4ade80", accent: "#16a34a", visor: "#052e16", limbs: "#bbf7d0", speed: 4.6, smart: 0.4 },
  { key: "mid", label: "Mid", tagline: "Balanced", body: "#a855f7", accent: "#facc15", visor: "#3b0764", limbs: "#e9d5ff", speed: 5.6, smart: 1.0 },
  { key: "hard", label: "Hard", tagline: "Fast", body: "#ef4444", accent: "#7f1d1d", visor: "#450a0a", limbs: "#fecaca", speed: 6.6, smart: 1.6 },
];

// Player skin is constant
const PLAYER = {
  label: "YOU",
  body: "#fb923c", accent: "#22d3ee", visor: "#0c4a6e", limbs: "#f8fafc",
  speed: 6.5,
};

// ---------------- Map (like the sketch: square ring, gray block in the middle, P1 left / P2 right) ----------------
const BLOCK = { x: 0, z: 0, w: 7, d: 3, h: 1.6, color: "#57606f" };

// ---------------- Sim types ----------------
type Anim = { moving: boolean };
type Fx = { t: number; x: number; z: number };
type Ent = { x: number; z: number; face: number; dashT: number; dashCd: number };
type Sim = {
  phase: "menu" | "count" | "fight" | "roundEnd" | "matchEnd";
  diff: Diff; round: number; timer: number; count: number; fightT: number;
  pTagger: boolean; // true: you chase, false: the bot chases you
  p: Ent; b: Ent; keys: Set<string>;
  pAnim: Anim; bAnim: Anim;
  bDirX: number; bDirZ: number; // bot's last heading, used to break deadlocks
  fx1: Fx; fx2: Fx; shake: number; msg: string; lastHud: string;
  pWins: number; bWins: number;
};

const makeEnt = (x: number, z: number): Ent => ({ x, z, face: 0, dashT: 0, dashCd: 0 });

function createSim(): Sim {
  return {
    phase: "menu",
    diff: DIFFS[0],
    round: 1, timer: ROUND_TIME, count: 3, fightT: 0,
    pTagger: true,
    p: makeEnt(-8.5, 0),
    b: makeEnt(8.5, 0),
    keys: new Set<string>(),
    pAnim: { moving: false }, bAnim: { moving: false },
    bDirX: -1, bDirZ: 0,
    fx1: { t: 0, x: 0, z: 0 }, fx2: { t: 0, x: 0, z: 0 },
    shake: 0, msg: "", lastHud: "", pWins: 0, bWins: 0,
  };
}

// ---------------- Sim helpers ----------------
function collideEnt(e: Ent, r: number) {
  const lim = ARENA - 0.9;
  e.x = THREE.MathUtils.clamp(e.x, -lim, lim);
  e.z = THREE.MathUtils.clamp(e.z, -lim, lim);
  const hw = BLOCK.w / 2 + r, hd = BLOCK.d / 2 + r;
  const dx = e.x - BLOCK.x, dz = e.z - BLOCK.z;
  if (Math.abs(dx) < hw && Math.abs(dz) < hd) {
    if (hw - Math.abs(dx) < hd - Math.abs(dz)) e.x = BLOCK.x + Math.sign(dx || 1) * hw;
    else e.z = BLOCK.z + Math.sign(dz || 1) * hd;
  }
}

function stepPlayer(s: Sim, dt: number) {
  const e = s.p;
  const k = s.keys;
  let mx = 0, mz = 0;
  if (k.has("w") || k.has("arrowup")) mz -= 1;
  if (k.has("s") || k.has("arrowdown")) mz += 1;
  if (k.has("a") || k.has("arrowleft")) mx -= 1;
  if (k.has("d") || k.has("arrowright")) mx += 1;
  const moving = mx !== 0 || mz !== 0;
  s.pAnim.moving = moving;
  if (moving) e.face = Math.atan2(mx, mz);
  // Space to dash
  e.dashCd -= dt;
  if (k.has(" ") && e.dashCd <= 0 && e.dashT <= 0) {
    e.dashT = 0.18; e.dashCd = 1.5;
  }
  let vx = 0, vz = 0;
  if (e.dashT > 0) {
    e.dashT -= dt;
    vx = Math.sin(e.face) * 22; vz = Math.cos(e.face) * 22;
  } else if (moving) {
    const len = Math.hypot(mx, mz);
    vx = (mx / len) * PLAYER.speed; vz = (mz / len) * PLAYER.speed;
  }
  e.x += vx * dt;
  e.z += vz * dt;
  collideEnt(e, 0.55);
}

// does the straight line from (x0,z0) to (x1,z1) cross the central block (with some padding)?
function lineBlockedByBlock(x0: number, z0: number, x1: number, z1: number, pad: number): boolean {
  const minX = -BLOCK.w / 2 - pad, maxX = BLOCK.w / 2 + pad;
  const minZ = -BLOCK.d / 2 - pad, maxZ = BLOCK.d / 2 + pad;
  const dx = x1 - x0, dz = z1 - z0;
  let tmin = 0, tmax = 1;
  if (Math.abs(dx) < 1e-6) {
    if (x0 < minX || x0 > maxX) return false;
  } else {
    let t1 = (minX - x0) / dx, t2 = (maxX - x0) / dx;
    if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
  }
  if (Math.abs(dz) < 1e-6) {
    if (z0 < minZ || z0 > maxZ) return false;
  } else {
    let t1 = (minZ - z0) / dz, t2 = (maxZ - z0) / dz;
    if (t1 > t2) { const tt = t1; t1 = t2; t2 = tt; }
    tmin = Math.max(tmin, t1); tmax = Math.min(tmax, t2);
  }
  return tmin <= tmax;
}

// pick a goal point for the bot: toward/away from the player, but route around
// the central block (via its nearest corner) when the straight path is blocked
function botGoal(s: Sim, e: Ent): { gx: number; gz: number } {
  const pad = 1 + 0.4 * s.diff.smart;
  let tx: number, tz: number;
  if (s.pTagger) {
    // the bot runs away from the player
    const dx = e.x - s.p.x, dz = e.z - s.p.z;
    const d = Math.hypot(dx, dz) || 0.001;
    tx = e.x + (dx / d) * 5;
    tz = e.z + (dz / d) * 5;
  } else {
    // the bot chases the player
    tx = s.p.x; tz = s.p.z;
  }
  if (lineBlockedByBlock(e.x, e.z, tx, tz, pad)) {
    const minX = -BLOCK.w / 2 - pad, maxX = BLOCK.w / 2 + pad;
    const minZ = -BLOCK.d / 2 - pad, maxZ = BLOCK.d / 2 + pad;
    // take the corner of the block that is closest to the actual goal
    const corners: [number, number][] = [
      [minX, minZ], [minX, maxZ], [maxX, minZ], [maxX, maxZ],
    ];
    let best: [number, number] = corners[0];
    let bestD = Infinity;
    for (const corner of corners) {
      const d = (corner[0] - tx) ** 2 + (corner[1] - tz) ** 2;
      if (d < bestD) { bestD = d; best = corner; }
    }
    // push the waypoint past the corner so the bot keeps moving instead of
    // parking on top of it and freezing
    const ox = best[0] === minX ? -0.8 : 0.8;
    const oz = best[1] === minZ ? -0.8 : 0.8;
    return { gx: best[0] + ox, gz: best[1] + oz };
  }
  return { gx: tx, gz: tz };
}

function stepBot(s: Sim, dt: number) {
  const c = s.diff, e = s.b, pl = s.p;
  const dx = e.x - pl.x, dz = e.z - pl.z;
  const dist = Math.hypot(dx, dz) || 0.001;

  const goal = botGoal(s, e);
  let ax = goal.gx - e.x, az = goal.gz - e.z;
  const gl = Math.hypot(ax, az);
  if (gl > 0.001) { ax /= gl; az /= gl; }

  // steer away from walls and corners
  const edge = 3.5;
  if (e.x > ARENA - edge) ax -= (e.x - (ARENA - edge)) * 0.4 * c.smart;
  if (e.x < -(ARENA - edge)) ax -= (e.x + (ARENA - edge)) * 0.4 * c.smart;
  if (e.z > ARENA - edge) az -= (e.z - (ARENA - edge)) * 0.4 * c.smart;
  if (e.z < -(ARENA - edge)) az -= (e.z + (ARENA - edge)) * 0.4 * c.smart;
  if (s.pTagger) {
    ax -= e.x * 0.05 * c.smart;
    az -= e.z * 0.05 * c.smart;
  }

  let len = Math.hypot(ax, az);
  if (len < 0.25) {
    // steering collapsed (corner reached, forces cancelled, squeezed in):
    // keep the last heading so the bot never just stands there
    ax = s.bDirX; az = s.bDirZ;
    len = Math.hypot(ax, az);
  }
  const moving = len > 0.01;
  s.bAnim.moving = moving;
  if (moving) {
    ax /= len; az /= len;
    s.bDirX = ax; s.bDirZ = az;
    e.x += ax * c.speed * dt;
    e.z += az * c.speed * dt;
  }
  e.face = Math.atan2(-dx, -dz); // look at the other player
  collideEnt(e, 0.55);

  // tagged?
  if (dist < TAG_DIST) {
    const fx = s.fx1.t <= 0 ? s.fx1 : s.fx2;
    fx.t = 1; fx.x = (s.p.x + s.b.x) / 2; fx.z = (s.p.z + s.b.z) / 2;
    s.shake = 0.5;
    if (s.pTagger) {
      s.pWins += 1;
      s.msg = "You tagged it! You win the round!";
    } else {
      s.bWins += 1;
      s.msg = "You got tagged! The bot wins the round!";
    }
    finishRound(s);
  }
}

function finishRound(s: Sim) {
  if (s.pWins >= ROUNDS_TO_WIN || s.bWins >= ROUNDS_TO_WIN || s.round >= 5) {
    s.phase = "matchEnd";
    if (s.pWins > s.bWins) s.msg = `You win the match ${s.pWins} - ${s.bWins}!`;
    else if (s.bWins > s.pWins) s.msg = `The bot wins the match ${s.bWins} - ${s.pWins}.`;
    else s.msg = `Match drawn ${s.pWins} - ${s.bWins}.`;
  } else {
    s.phase = "roundEnd";
  }
}

function timeUp(s: Sim) {
  if (s.pTagger) {
    s.bWins += 1;
    s.msg = "Time's up! The bot escaped.";
  } else {
    s.pWins += 1;
    s.msg = "Time's up! You escaped! You win the round!";
  }
  finishRound(s);
}

function beginRound(s: Sim) {
  s.p = makeEnt(-8.5, 0);
  s.b = makeEnt(8.5, 0);
  s.p.face = Math.PI / 2; // face right, like P1 in the sketch
  s.b.face = -Math.PI / 2; // face left, like P2
  s.pTagger = s.round % 2 === 1; // round 1: you chase, round 2: the bot chases, ...
  s.timer = ROUND_TIME; s.count = 3; s.fightT = 0;
  s.pAnim = { moving: false }; s.bAnim = { moving: false };
  s.bDirX = -1; s.bDirZ = 0;
  s.fx1.t = 0; s.fx2.t = 0; s.shake = 0; s.msg = "";
  s.phase = "count";
}

function syncHud(s: Sim, setHud: (h: any) => void) {
  const key = [
    s.phase, s.round, Math.ceil(s.timer), Math.ceil(s.count),
    s.pWins, s.bWins, s.msg, s.diff.key, s.fightT > 0.7 ? 1 : 0,
    s.pTagger ? 1 : 0,
  ].join("|");
  if (key !== s.lastHud) {
    s.lastHud = key;
    setHud({
      phase: s.phase, round: s.round, time: Math.max(0, Math.ceil(s.timer)),
      count: Math.max(1, Math.ceil(s.count)),
      pWins: s.pWins, bWins: s.bWins, msg: s.msg, diff: s.diff,
      go: s.fightT <= 0.7, pTagger: s.pTagger,
    });
  }
}

// ---------------- 3D pieces ----------------
function Robot({
  colors, marker, anim, offset, groupRef,
}: {
  colors: { body: string; accent: string; visor: string; limbs: string };
  marker: string; offset: number;
  anim: Anim; groupRef: React.RefObject<THREE.Group | null>;
}) {
  const inner = useRef<THREE.Group>(null);
  const legR = useRef<THREE.Group>(null);
  const legL = useRef<THREE.Group>(null);
  const markerRef = useRef<THREE.Mesh>(null);

  useFrame((state, dt) => {
    const t = state.clock.elapsedTime;
    const moving = anim.moving ? 1 : 0;
    const w = Math.sin(t * 11 + offset) * 0.55 * moving;
    if (legL.current) legL.current.rotation.x = w;
    if (legR.current) legR.current.rotation.x = -w;
    if (inner.current) inner.current.position.y = Math.abs(Math.sin(t * 11 + offset)) * 0.09 * moving;
    if (markerRef.current) {
      markerRef.current.rotation.y += dt * 2.5;
      markerRef.current.position.y = 2.75 + Math.sin(t * 3 + offset) * 0.1;
    }
  });

  return (
    <group ref={groupRef}>
      <group ref={inner}>
        {/* legs */}
        <group ref={legL} position={[-0.24, 0.55, 0]}>
          <mesh position={[0, -0.27, 0]} castShadow>
            <boxGeometry args={[0.3, 0.56, 0.3]} />
            <meshStandardMaterial color="#1e293b" roughness={0.6} />
          </mesh>
        </group>
        <group ref={legR} position={[0.24, 0.55, 0]}>
          <mesh position={[0, -0.27, 0]} castShadow>
            <boxGeometry args={[0.3, 0.56, 0.3]} />
            <meshStandardMaterial color="#1e293b" roughness={0.6} />
          </mesh>
        </group>
        {/* body */}
        <mesh position={[0, 1.05, 0]} castShadow>
          <boxGeometry args={[1.0, 0.95, 0.62]} />
          <meshStandardMaterial color={colors.body} roughness={0.35} />
        </mesh>
        {/* chest core */}
        <mesh position={[0, 1.1, 0.33]}>
          <boxGeometry args={[0.34, 0.34, 0.06]} />
          <meshStandardMaterial color={colors.accent} emissive={colors.accent} emissiveIntensity={0.9} />
        </mesh>
        {/* arms */}
        <group position={[-0.66, 1.32, 0]}>
          <mesh position={[0, -0.3, 0]} castShadow>
            <boxGeometry args={[0.24, 0.62, 0.24]} />
            <meshStandardMaterial color={colors.limbs} roughness={0.4} />
          </mesh>
        </group>
        <group position={[0.66, 1.32, 0]}>
          <mesh position={[0, -0.3, 0]} castShadow>
            <boxGeometry args={[0.24, 0.62, 0.24]} />
            <meshStandardMaterial color={colors.limbs} roughness={0.4} />
          </mesh>
        </group>
        {/* head */}
        <mesh position={[0, 1.85, 0]} castShadow>
          <boxGeometry args={[0.72, 0.6, 0.66]} />
          <meshStandardMaterial color={colors.body} roughness={0.35} />
        </mesh>
        {/* visor */}
        <mesh position={[0, 1.88, 0.34]}>
          <boxGeometry args={[0.52, 0.2, 0.05]} />
          <meshStandardMaterial color={colors.visor} emissive={colors.visor} emissiveIntensity={0.6} />
        </mesh>
        {/* antenna */}
        <group position={[0, 2.15, 0]}>
          <mesh position={[0, 0.2, 0]}>
            <cylinderGeometry args={[0.03, 0.03, 0.4, 8]} />
            <meshStandardMaterial color="#334155" />
          </mesh>
          <mesh position={[0, 0.45, 0]}>
            <sphereGeometry args={[0.09, 12, 12]} />
            <meshStandardMaterial color={colors.accent} emissive={colors.accent} emissiveIntensity={1} />
          </mesh>
        </group>
        {/* overhead marker */}
        <mesh ref={markerRef} position={[0, 2.75, 0]} rotation={[Math.PI, 0, 0]}>
          <coneGeometry args={[0.22, 0.42, 4]} />
          <meshStandardMaterial color={marker} emissive={marker} emissiveIntensity={0.8} />
        </mesh>
      </group>
    </group>
  );
}

function HitFx({ fx }: { fx: Fx }) {
  const ref = useRef<THREE.Mesh>(null);
  useFrame(() => {
    const m = ref.current;
    if (!m) return;
    m.visible = fx.t > 0;
    if (fx.t > 0) {
      m.scale.setScalar((1 - fx.t) * 3 + 0.5);
      m.position.set(fx.x, 0.6, fx.z);
      (m.material as THREE.MeshBasicMaterial).opacity = fx.t;
    }
  });
  return (
    <mesh ref={ref} visible={false} rotation={[-Math.PI / 2, 0, 0]}>
      <ringGeometry args={[0.6, 0.95, 32]} />
      <meshBasicMaterial color="#ffffff" transparent opacity={0} side={THREE.DoubleSide} />
    </mesh>
  );
}

function Walls() {
  const walls: { pos: [number, number, number]; size: [number, number, number]; trim: string }[] = [
    { pos: [0, 0.6, -ARENA - 0.4], size: [ARENA * 2 + 1.6, 1.2, 0.8], trim: "#22d3ee" },
    { pos: [0, 0.6, ARENA + 0.4], size: [ARENA * 2 + 1.6, 1.2, 0.8], trim: "#f472b6" },
    { pos: [-ARENA - 0.4, 0.6, 0], size: [0.8, 1.2, ARENA * 2 + 1.6], trim: "#a78bfa" },
    { pos: [ARENA + 0.4, 0.6, 0], size: [0.8, 1.2, ARENA * 2 + 1.6], trim: "#facc15" },
  ];
  return (
    <>
      {walls.map((w, i) => (
        <group key={i}>
          <mesh position={w.pos}>
            <boxGeometry args={w.size} />
            <meshStandardMaterial color="#1e293b" roughness={0.7} />
          </mesh>
          <mesh position={[w.pos[0], 1.27, w.pos[2]]}>
            <boxGeometry args={[w.size[0] + 0.1, 0.14, w.size[2] + 0.1]} />
            <meshStandardMaterial color={w.trim} emissive={w.trim} emissiveIntensity={0.9} />
          </mesh>
        </group>
      ))}
    </>
  );
}

// ---------------- Scene ----------------
function Scene({
  sim, setHud,
}: {
  sim: React.MutableRefObject<Sim>;
  setHud: (h: any) => void;
}) {
  const pRef = useRef<THREE.Group>(null);
  const bRef = useRef<THREE.Group>(null);
  const tagRef = useRef<THREE.Mesh>(null);
  const floorTex = useMemo(() => {
    const c = document.createElement("canvas");
    c.width = 128; c.height = 128;
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#eef2ff"; ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = "#dde6ff"; ctx.fillRect(0, 0, 64, 64); ctx.fillRect(64, 64, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(14, 14);
    tex.magFilter = THREE.NearestFilter;
    return tex;
  }, []);
  const camTarget = useMemo(() => new THREE.Vector3(), []);

  useFrame((state, dtRaw) => {
    const s = sim.current;
    const dt = Math.min(dtRaw, 0.05);

    if (s.phase === "count") {
      s.count -= dt;
      if (s.count <= 0) { s.phase = "fight"; s.fightT = 0; }
    } else if (s.phase === "fight") {
      s.fightT += dt;
      s.timer -= dt;
      stepPlayer(s, dt);
      stepBot(s, dt);
      if (s.phase === "fight" && s.timer <= 0) timeUp(s);
    }

    // fx and shake decay
    s.fx1.t = Math.max(0, s.fx1.t - dt * 2.5);
    s.fx2.t = Math.max(0, s.fx2.t - dt * 2.5);
    s.shake = Math.max(0, s.shake - dt * 4);

    // move meshes
    if (pRef.current) {
      pRef.current.position.set(s.p.x, 0, s.p.z);
      pRef.current.rotation.y = s.p.face;
    }
    if (bRef.current) {
      bRef.current.position.set(s.b.x, 0, s.b.z);
      bRef.current.rotation.y = s.b.face;
    }

    // yellow ring under whoever is the tagger
    if (tagRef.current) {
      const tagger = s.pTagger ? s.p : s.b;
      const show = s.phase !== "menu";
      tagRef.current.visible = show;
      if (show) {
        tagRef.current.position.set(tagger.x, 0.06, tagger.z);
        tagRef.current.scale.setScalar(1 + Math.sin(state.clock.elapsedTime * 5) * 0.08);
      }
    }

    // top-down camera that follows the player
    const shx = (Math.random() - 0.5) * s.shake * 0.6;
    const shz = (Math.random() - 0.5) * s.shake * 0.6;
    camTarget.set(s.p.x + shx, 17, s.p.z + 6.5 + shz);
    state.camera.position.lerp(camTarget, 1 - Math.exp(-8 * dt));
    state.camera.lookAt(s.p.x, 0, s.p.z - 1.5);

    syncHud(s, setHud);
  });

  return (
    <>
      <color attach="background" args={["#0b1026"]} />
      <fog attach="fog" args={["#0b1026", 35, 70]} />
      <ambientLight intensity={0.75} />
      <directionalLight
        position={[12, 20, 8]} intensity={1.3} castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-20} shadow-camera-right={20}
        shadow-camera-top={20} shadow-camera-bottom={-20}
      />
      <directionalLight position={[-10, 8, -10]} intensity={0.4} color="#f472b6" />
      <directionalLight position={[10, 8, 10]} intensity={0.4} color="#38bdf8" />

      {/* ground */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[ARENA * 2, ARENA * 2]} />
        <meshStandardMaterial map={floorTex} roughness={0.9} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.06, 0]}>
        <planeGeometry args={[90, 90]} />
        <meshStandardMaterial color="#0b1026" />
      </mesh>

      <Walls />

      {/* the gray block from the sketch */}
      <mesh position={[BLOCK.x, BLOCK.h / 2, BLOCK.z]} castShadow receiveShadow>
        <boxGeometry args={[BLOCK.w, BLOCK.h, BLOCK.d]} />
        <meshStandardMaterial color={BLOCK.color} roughness={0.5} />
      </mesh>

      {/* fighters */}
      <Robot
        groupRef={pRef} anim={sim.current.pAnim} offset={0}
        colors={PLAYER} marker="#22d3ee"
      />
      <Robot
        groupRef={bRef} anim={sim.current.bAnim} offset={2}
        colors={sim.current.diff} marker="#f43f5e"
      />

      <HitFx fx={sim.current.fx1} />
      <HitFx fx={sim.current.fx2} />

      {/* tagger indicator ring */}
      <mesh ref={tagRef} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
        <ringGeometry args={[0.85, 1.05, 40]} />
        <meshBasicMaterial color="#facc15" transparent opacity={0.85} side={THREE.DoubleSide} />
      </mesh>
    </>
  );
}

// ---------------- HUD ----------------
function Pips({ wins, color }: { wins: number; color: string }) {
  return (
    <div className="flex gap-1">
      {Array.from({ length: 5 }).map((_, i) => (
        <span
          key={i}
          className="inline-block h-2 w-2 rounded-full"
          style={{ background: i < wins ? color : "rgba(255,255,255,0.25)" }}
        />
      ))}
    </div>
  );
}

// ---------------- App ----------------
export default function App() {
  const sim = useRef<Sim>(createSim());
  const [hud, setHud] = useState<any>({
    phase: "menu", round: 1, time: ROUND_TIME, count: 3,
    pWins: 0, bWins: 0, msg: "", diff: DIFFS[0], pTagger: true,
  });

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if ([" ", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(k)) e.preventDefault();
      sim.current.keys.add(k);
    };
    const up = (e: KeyboardEvent) => sim.current.keys.delete(e.key.toLowerCase());
    const blur = () => sim.current.keys.clear();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, []);

  const startMatch = (key: string) => {
    const d = DIFFS.find((x) => x.key === key) ?? DIFFS[0];
    const s = sim.current;
    s.diff = d; s.round = 1; s.pWins = 0; s.bWins = 0;
    beginRound(s);
  };
  const nextRound = () => {
    const s = sim.current;
    s.round += 1;
    beginRound(s);
  };
  const rematch = () => startMatch(sim.current.diff.key);
  const toMenu = () => { sim.current.phase = "menu"; };

  const inMatch = hud.phase !== "menu";

  return (
    <div className="relative h-screen w-screen select-none overflow-hidden bg-[#0b1026] font-sans">
      <Canvas shadows camera={{ position: [-8.5, 17, 7], fov: 45 }} dpr={[1, 1.5]}>
        <Scene sim={sim} setHud={setHud} />
      </Canvas>

      {/* In-match HUD */}
      {inMatch && (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between p-4">
          {/* P1 */}
          <div className="flex flex-col gap-1.5">
            <div className="text-sm font-bold tracking-wide text-orange-400 drop-shadow">P1 &middot; YOU</div>
            <Pips wins={hud.pWins} color="#fb923c" />
          </div>
          {/* Timer (the big number from the sketch) */}
          <div className="flex flex-col items-center">
            <div className="text-5xl font-black text-white drop-shadow-[0_2px_6px_rgba(0,0,0,0.8)]">
              {hud.phase === "count" ? hud.count : hud.time}
            </div>
            <div className="mt-1 rounded-full bg-white/10 px-3 py-0.5 text-xs font-semibold text-white/80">
              Round {hud.round} / 5
            </div>
          </div>
          {/* Bot */}
          <div className="flex flex-col items-end gap-1.5">
            <div className="text-sm font-bold tracking-wide drop-shadow" style={{ color: hud.diff.body }}>
              P2 &middot; BOT
            </div>
            <Pips wins={hud.bWins} color={hud.diff.body} />
          </div>
        </div>
      )}

      {/* Controls hint */}
      {hud.phase === "fight" && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 text-center text-xs text-white/60">
          WASD / Arrows: move &nbsp;&middot;&nbsp; Space: dash &nbsp;&middot;&nbsp;
          {hud.pTagger ? "You are the tagger: touch the bot" : "Run away from the bot!"}
        </div>
      )}

      {/* Countdown */}
      {hud.phase === "count" && (
        <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center">
          <div className="text-xl font-bold tracking-widest text-white/80">ROUND {hud.round}</div>
          <div className="text-8xl font-black text-white drop-shadow-[0_4px_12px_rgba(0,0,0,0.8)]">{hud.count}</div>
        </div>
      )}

      {/* GO flash */}
      {hud.phase === "fight" && hud.go && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center">
          <div className="text-7xl font-black text-yellow-300 drop-shadow-[0_4px_12px_rgba(0,0,0,0.8)]">GO!</div>
        </div>
      )}

      {/* Round end */}
      {hud.phase === "roundEnd" && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-4 rounded-2xl border border-white/10 bg-[#111a36]/90 p-8 text-center">
            <div className="text-2xl font-bold text-white">{hud.msg}</div>
            <div className="text-sm text-white/60">
              Score {hud.pWins} - {hud.bWins} &nbsp;&middot;&nbsp; Round {hud.round} of 5
            </div>
            <button
              onClick={nextRound}
              className="rounded-lg bg-orange-500 px-6 py-2 font-bold text-white transition hover:bg-orange-400"
            >
              Next Round
            </button>
          </div>
        </div>
      )}

      {/* Match end */}
      {hud.phase === "matchEnd" && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-black/60 backdrop-blur-sm">
          <div className="flex flex-col items-center gap-4 rounded-2xl border border-white/10 bg-[#111a36]/90 p-8 text-center">
            <div className="text-3xl font-black text-white">{hud.msg}</div>
            <div className="text-sm text-white/60">Final score {hud.pWins} - {hud.bWins}</div>
            <div className="flex gap-3">
              <button
                onClick={rematch}
                className="rounded-lg bg-orange-500 px-6 py-2 font-bold text-white transition hover:bg-orange-400"
              >
                Rematch
              </button>
              <button
                onClick={toMenu}
                className="rounded-lg border border-white/20 px-6 py-2 font-bold text-white transition hover:bg-white/10"
              >
                Change Difficulty
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Menu */}
      {hud.phase === "menu" && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0b1026]/80 p-4 backdrop-blur-sm">
          <div className="flex w-full max-w-2xl flex-col items-center gap-6 rounded-2xl border border-white/10 bg-[#111a36]/90 p-8 text-center">
            <div>
              <h1 className="text-4xl font-black tracking-tight text-white">TAG ARENA</h1>
              <p className="mt-1 text-sm text-white/60">
                1v1 tag &middot; 5 rounds &middot; 20 seconds each &middot; the tagger alternates every round
              </p>
            </div>
            <div className="grid w-full grid-cols-1 gap-3 sm:grid-cols-3">
              {DIFFS.map((d) => (
                <button
                  key={d.key}
                  onClick={() => startMatch(d.key)}
                  className="flex flex-col items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 p-5 transition hover:-translate-y-0.5 hover:bg-white/10"
                >
                  <div className="text-lg font-bold text-white">{d.label}</div>
                  <div className="text-xs font-semibold" style={{ color: d.body }}>{d.tagline}</div>
                </button>
              ))}
            </div>
            <p className="text-xs text-white/50">WASD / Arrow keys to move &middot; Space to dash &middot; the yellow ring marks the tagger</p>
          </div>
        </div>
      )}
    </div>
  );
}
