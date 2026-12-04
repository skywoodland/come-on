/**
 * Three.js 3D 렌더 — 상태를 읽어 그리기만 한다 (회색 박스: 상자·캡슐·원기둥). 클라이언트 전용 (동적 import).
 *
 * 좌표: sim (x, y) → 3D 바닥 (x, 0, y). 1 sim px = 1 unit. 위쪽이 +y.
 * 시점 (SPEC §2): owner(주인 캐릭터 3인칭) · overview(전체 지도) · party(모험가 파티 추적).
 * 글자(반응 이름·연계 라벨·HP 바·버튼 번호)는 3D 위에 겹친 DOM 레이어에 투영해서 그린다.
 */
import * as THREE from "three";
import { WORLD_H, WORLD_W } from "@/game/data/maps";
import { REACTION_NAME } from "@/game/data/reactions";
import { TRAPS } from "@/game/data/traps";
import { buildMap, floorPoint, project, tangentAt } from "@/game/sim/nav";
import { pipePondCenter } from "@/game/sim/tick";
import { effectArea, pieceDef, trajectories, zoneOf, type Area, type Candidate, type ComboLink } from "@/game/placement";
import type { PlacedPiece } from "@/game/sim/wave";
import { BUTTON_COLORS } from "./colors";
import type { Adventurer, MapDef, MapRuntime, PieceId, ReactionId, SimEvent, Trap, Vec2, World } from "@/game/sim/types";

export type View = "owner" | "overview" | "party";

export const ROLE_HEX = { setup: 0x4c8dff, move: 0xffcc3d, detonate: 0xff4d5e } as const;
export const REACTION_COLOR: Record<ReactionId, number> = {
  electrocute: 0x7fd4ff,
  ignite: 0xff8a3d,
  freeze: 0xaee8ff,
  shatter: 0xd0f4ff,
  gasExplosion: 0x9cff57,
  evaporate: 0x9aa3b8,
  fall: 0xc49bff,
  wallSlam: 0xffd23d,
  bowling: 0xff9ee0,
  weakpoint: 0xff6b6b,
};
export const ADV_COLOR: Record<string, number> = {
  warrior: 0xd8dce8,
  archer: 0x7ee081,
  priest: 0xfff2a8,
  rogue: 0xb48cff,
  knight: 0x9fb0c8,
  mage: 0xff9f6b,
  commander: 0xff4d5e,
};

const WALL_H = 64;
const OWNER_SPEED = 170;
const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}`;

export interface TrapButtonMark {
  trapId: number;
  index: number;
  hot: boolean;
}

export interface Frame3D {
  view: View;
  layout: PlacedPiece[];
  ghost: (Candidate & { finger: Vec2 | null }) | null;
  movingUid: number | null;
  selectedUid: number | null;
  links: ComboLink[];
  owner: Vec2;
  ownerYaw: number;
  installRadius: number;
  world: World | null;
  prevPos: Map<number, Vec2> | null;
  alpha: number;
  aimPoint: Vec2 | null;
  powerRadius: number;
  rageZoom: number;
  buttons: TrapButtonMark[];
  realDt: number;
  /** 다음 웨이브 예상 경로 (설계 화면): 파티가 고를 갈래, 분산이면 둘 다 */
  routePlan: { pick: number; other: number; split: boolean } | null;
}

export interface Scene3D {
  map: MapRuntime;
  frame: (f: Frame3D) => void;
  /** 화면(client) 좌표 → 바닥 위 sim 좌표 */
  pick: (clientX: number, clientY: number) => Vec2 | null;
  /** sim 좌표(높이 h) → 오버레이 안 좌표 (가상 px) */
  toOverlay: (p: Vec2, h?: number) => { x: number; y: number; visible: boolean };
  pushEvents: (events: SimEvent[], world: World) => void;
  clearFx: () => void;
  /** 주인 캐릭터 이동 (조이스틱 입력, 카메라 기준). 새 위치 반환 */
  moveOwner: (pos: Vec2, jx: number, jy: number, yaw: number, dt: number) => Vec2;
  destroy: () => void;
}

// ───────────────────────── DOM 라벨 풀 ─────────────────────────

class LabelPool {
  private items: HTMLDivElement[] = [];
  private used = 0;
  constructor(private root: HTMLElement) {}
  begin() {
    this.used = 0;
  }
  get(html: string, cls: string): HTMLDivElement {
    let el = this.items[this.used];
    if (!el) {
      el = document.createElement("div");
      el.style.position = "absolute";
      el.style.left = "0";
      el.style.top = "0";
      el.style.pointerEvents = "none";
      el.style.whiteSpace = "nowrap";
      el.style.willChange = "transform";
      this.root.appendChild(el);
      this.items.push(el);
    }
    this.used++;
    if (el.dataset.html !== html) {
      el.innerHTML = html;
      el.dataset.html = html;
    }
    if (el.className !== cls) el.className = cls;
    el.style.display = "block";
    el.style.opacity = "1";
    return el;
  }
  end() {
    for (let i = this.used; i < this.items.length; i++) this.items[i].style.display = "none";
  }
  destroy() {
    for (const el of this.items) el.remove();
  }
}

// ───────────────────────── 이펙트 ─────────────────────────

interface Fx {
  kind: "text" | "ring" | "flash" | "arc";
  pos: Vec2;
  to?: Vec2;
  color: number;
  text?: string;
  size?: number;
  age: number;
  life: number;
  radius?: number;
  obj?: THREE.Object3D;
}

export async function createScene3D(host: HTMLElement, overlay: HTMLElement, mapDef: MapDef, size: { width: number; height: number }): Promise<Scene3D> {
  const renderer = new THREE.WebGLRenderer({ antialias: true, stencil: true, powerPreference: "high-performance" });
  // 뷰포트 CSS scale 만큼 해상도를 올리되 폰 성능을 위해 2배까지
  renderer.setPixelRatio(Math.min(2, (window.devicePixelRatio || 1) * Math.max(1, window.innerWidth / 720)));
  renderer.setSize(size.width, size.height, false);
  renderer.domElement.style.width = `${size.width}px`;
  renderer.domElement.style.height = `${size.height}px`;
  renderer.domElement.style.display = "block";
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0b0e18);
  scene.fog = new THREE.Fog(0x0b0e18, 500, 1300);
  const camera = new THREE.PerspectiveCamera(50, size.width / size.height, 5, 4000);
  const map = buildMap(mapDef);

  scene.add(new THREE.HemisphereLight(0xb8c4ff, 0x1a1420, 1.4));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(300, 600, 200);
  scene.add(sun);

  // ── 정적 던전 ──
  const toShape = (pts: Vec2[]) => new THREE.Shape(pts.map((p) => new THREE.Vector2(p.x, p.y)));
  const flat = (geo: THREE.BufferGeometry, y: number) => {
    geo.rotateX(Math.PI / 2); // (x, y, 0) → (x, 0, y)
    geo.translate(0, y, 0);
    return geo;
  };
  // 바닥: 경로마다 통로 다각형 (겹치는 곳은 같은 색)
  const floorMat = new THREE.MeshLambertMaterial({ color: 0x343e62, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  for (const r of map.routes) scene.add(new THREE.Mesh(flat(new THREE.ShapeGeometry(toShape(r.polygon)), 0), floorMat));
  // 통로 밖 암반 윗면: 통로 다각형들을 스텐실로 먼저 찍고, 그 밖에만 그린다 (갈래 사이 섬 포함)
  for (const r of map.routes) {
    const mask = new THREE.Mesh(
      flat(new THREE.ShapeGeometry(toShape(r.polygon)), WALL_H),
      new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide, stencilWrite: true, stencilRef: 1, stencilFunc: THREE.AlwaysStencilFunc, stencilZPass: THREE.ReplaceStencilOp }),
    );
    mask.renderOrder = -2;
    scene.add(mask);
  }
  const outer = new THREE.Shape([new THREE.Vector2(-200, -200), new THREE.Vector2(WORLD_W + 200, -200), new THREE.Vector2(WORLD_W + 200, WORLD_H + 200), new THREE.Vector2(-200, WORLD_H + 200)]);
  const rock = new THREE.Mesh(
    flat(new THREE.ShapeGeometry(outer), WALL_H),
    new THREE.MeshLambertMaterial({ color: 0x1a2034, side: THREE.DoubleSide, stencilWrite: true, stencilRef: 1, stencilFunc: THREE.NotEqualStencilFunc }),
  );
  rock.renderOrder = -1;
  scene.add(rock);
  // 벽 (통로 가장자리를 따라 세운 면)
  {
    const pos: number[] = [];
    for (const [a, b] of map.walls) {
      pos.push(a.x, 0, a.y, b.x, 0, b.y, b.x, WALL_H, b.y, a.x, 0, a.y, b.x, WALL_H, b.y, a.x, WALL_H, a.y);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    scene.add(new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0x5b6796, side: THREE.DoubleSide })));
    // 벽 윗선
    const line: number[] = [];
    for (const [a, b] of map.walls) line.push(a.x, WALL_H + 0.5, a.y, b.x, WALL_H + 0.5, b.y);
    const lg = new THREE.BufferGeometry();
    lg.setAttribute("position", new THREE.Float32BufferAttribute(line, 3));
    scene.add(new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0x9fb0ff })));
  }
  // 진행 방향 점선 = 적 예상 경로 (경로마다). 파티가 고를 갈래는 밝게, 아닌 갈래는 흐리게
  const pathGroup = new THREE.Group();
  const routeDash = map.routes.map((r, ri) => {
    const mat = new THREE.MeshBasicMaterial({ color: 0x9fb0ff, transparent: true, opacity: 0.35, depthWrite: false });
    const g = new THREE.Group();
    // 공통 구간은 경로 0 이 그린다
    for (let s = 20; s < r.totalLength - 20; s += 22) {
      if (ri > 0 && (s < r.forkS - 10 || s > r.mergeS + 10)) continue;
      const a = floorPoint(map, s, 0, ri);
      const t = tangentAt(map, s, ri);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(12, 3), mat);
      m.rotation.x = -Math.PI / 2;
      m.rotation.z = -Math.atan2(t.y, t.x);
      m.position.set(a.x, 0.6 + ri * 0.05, a.y);
      g.add(m);
    }
    pathGroup.add(g);
    return mat;
  });
  scene.add(pathGroup);
  /** 갈래 이름 자리 (갈래 가운데) */
  const routeLabelAt = map.routes.map((r, ri) => (ri === 0 && map.routes.length > 1 ? floorPoint(map, (map.routes[1].forkS + map.routes[1].mergeS) / 2 - 40, 0, 0) : floorPoint(map, r.forkS > 0 ? (r.forkS + r.mergeS) / 2 : r.totalLength / 2, 0, ri)));
  // 입구·코어
  const start = map.center[0];
  const end = map.center[map.center.length - 1];
  const corePos = { x: Math.min(end.x, WORLD_W - 40), y: end.y };
  {
    const ent = new THREE.Mesh(new THREE.RingGeometry(20, 26, 32), new THREE.MeshBasicMaterial({ color: 0x5fe3ff, side: THREE.DoubleSide }));
    ent.position.set(Math.max(start.x, 30), 1.5, start.y);
    ent.rotation.x = -Math.PI / 2;
    scene.add(ent);
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(22), new THREE.MeshLambertMaterial({ color: 0xff7a3d, emissive: 0x662200 }));
    core.position.set(corePos.x, 34, corePos.y);
    core.name = "core";
    scene.add(core);
    const coreLight = new THREE.PointLight(0xff7a3d, 3, 260, 1.5);
    coreLight.position.set(corePos.x, 60, corePos.y);
    scene.add(coreLight);
  }

  // ── 동적 그룹 ──
  const pieceGroup = new THREE.Group();
  const entityGroup = new THREE.Group();
  const overlayGroup = new THREE.Group(); // 범위·연계 선·궤적·고스트
  const terrainGroup = new THREE.Group();
  const fxGroup = new THREE.Group();
  scene.add(pieceGroup, entityGroup, overlayGroup, terrainGroup, fxGroup);
  const labels = new LabelPool(overlay);

  // 재사용 지오메트리·재질
  const mats = new Map<string, THREE.Material>();
  const lambert = (color: number, opts: { emissive?: number; opacity?: number } = {}) => {
    const key = `l${color}:${opts.emissive ?? 0}:${opts.opacity ?? 1}`;
    let m = mats.get(key);
    if (!m) {
      m = new THREE.MeshLambertMaterial({ color, emissive: opts.emissive ?? 0, transparent: (opts.opacity ?? 1) < 1, opacity: opts.opacity ?? 1 });
      mats.set(key, m);
    }
    return m;
  };
  const basic = (color: number, opacity = 1) => {
    const key = `b${color}:${opacity}`;
    let m = mats.get(key);
    if (!m) {
      m = new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, side: THREE.DoubleSide, depthWrite: opacity >= 1 });
      mats.set(key, m);
    }
    return m;
  };
  const GEO = {
    capsule: new THREE.CapsuleGeometry(9, 14, 4, 10),
    boss: new THREE.CapsuleGeometry(14, 22, 4, 12),
    owner: new THREE.CapsuleGeometry(11, 18, 4, 12),
    crown: new THREE.ConeGeometry(9, 14, 5),
    slime: new THREE.SphereGeometry(16, 16, 10),
    ogre: new THREE.BoxGeometry(30, 40, 30),
    spider: new THREE.SphereGeometry(13, 12, 8),
    wallBox: new THREE.BoxGeometry(12, 40, 36),
    floorDisc: new THREE.CylinderGeometry(14, 14, 6, 20),
    barrel: new THREE.CylinderGeometry(11, 11, 26, 14),
    mine: new THREE.SphereGeometry(10, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2),
    coilPost: new THREE.CylinderGeometry(6, 8, 34, 10),
    coilBall: new THREE.SphereGeometry(9, 12, 8),
    pit: new THREE.CylinderGeometry(TRAPS.pit.radius, TRAPS.pit.radius, 2, 28),
    pitRim: new THREE.TorusGeometry(TRAPS.pit.radius, 3, 6, 28),
    arrowCone: new THREE.ConeGeometry(6, 14, 8),
    ring: new THREE.TorusGeometry(1, 0.06, 6, 40),
    stunRing: new THREE.TorusGeometry(12, 1.6, 6, 20),
    rockBlock: new THREE.BoxGeometry(26, 26, 26),
    coin: new THREE.CylinderGeometry(8, 8, 3, 14),
    chip: new THREE.BoxGeometry(5, 5, 5),
  };

  function pieceMesh(type: PieceId, pos: Vec2, facing: Vec2, opacity = 1, tint?: number): THREE.Object3D {
    const def = pieceDef(type);
    const color = tint ?? ROLE_HEX[def.role];
    const g = new THREE.Group();
    const mat = (c: number) => lambert(c, { opacity, emissive: tint ? 0x330000 : 0 });
    const onWall = def.zones.includes("WALL") && (def.zones.length === 1 || zoneOf(type, pos, map) === "WALL");
    switch (type) {
      case "pit": {
        const hole = new THREE.Mesh(GEO.pit, basic(0x020204, opacity));
        hole.position.y = 0.8;
        const rim = new THREE.Mesh(GEO.pitRim, mat(0x5a4a80));
        rim.rotation.x = Math.PI / 2;
        rim.position.y = 1.5;
        g.add(hole, rim);
        break;
      }
      case "slime": {
        const m = new THREE.Mesh(GEO.slime, lambert(0x3fae6a, { opacity, emissive: 0x0a3018 }));
        m.scale.set(1, 0.7, 1);
        m.position.y = 11;
        g.add(m);
        break;
      }
      case "ogre": {
        const m = new THREE.Mesh(GEO.ogre, mat(0x9a6a3a));
        m.position.y = 20;
        g.add(m);
        break;
      }
      case "spider": {
        const m = new THREE.Mesh(GEO.spider, mat(0x6b4f9a));
        m.scale.set(1, 0.6, 1);
        m.position.y = 34;
        g.add(m);
        break;
      }
      case "oilBarrel": {
        const m = new THREE.Mesh(GEO.barrel, mat(0x8a6a32));
        m.position.y = 13;
        g.add(m);
        break;
      }
      case "mine": {
        const m = new THREE.Mesh(GEO.mine, mat(0xff4d5e));
        g.add(m);
        break;
      }
      case "bait": {
        // 금화 더미
        const gold = lambert(0xffd23d, { opacity, emissive: 0x553300 });
        [[0, 2, 0], [6, 5, 3], [-4, 8, -2], [1, 11, 1]].forEach(([x, y, z]) => {
          const c = new THREE.Mesh(GEO.coin, gold);
          c.position.set(x, y, z);
          g.add(c);
        });
        const glow = new THREE.PointLight(0xffd23d, 1.2, 90, 1.5);
        glow.position.y = 20;
        g.add(glow);
        break;
      }
      case "coil": {
        if (onWall) {
          const m = new THREE.Mesh(GEO.wallBox, mat(color));
          m.position.y = 22;
          g.add(m);
        } else {
          const post = new THREE.Mesh(GEO.coilPost, mat(0x6a7090));
          post.position.y = 17;
          const ball = new THREE.Mesh(GEO.coilBall, lambert(0x7fd4ff, { opacity, emissive: 0x1a4060 }));
          ball.position.y = 38;
          g.add(post, ball);
        }
        break;
      }
      case "spring": {
        const m = new THREE.Mesh(GEO.floorDisc, mat(color));
        m.position.y = 3;
        const arrow = new THREE.Mesh(GEO.arrowCone, mat(0xffffff));
        arrow.rotation.z = -Math.PI / 2;
        arrow.position.set(16, 6, 0);
        const holder = new THREE.Group();
        holder.add(arrow);
        holder.rotation.y = -Math.atan2(facing.y, facing.x);
        g.add(m, holder);
        break;
      }
      default: {
        if (onWall) {
          const m = new THREE.Mesh(GEO.wallBox, mat(color));
          m.position.y = 22;
          g.add(m);
          if (type === "waterPipe") {
            const spout = new THREE.Mesh(GEO.coilPost, mat(0x6fb0ff));
            spout.rotation.z = Math.PI / 2;
            spout.scale.set(0.6, 0.6, 0.6);
            spout.position.set(10, 34, 0);
            g.add(spout);
          }
        } else {
          const m = new THREE.Mesh(GEO.floorDisc, mat(color));
          m.position.y = 3;
          g.add(m);
        }
      }
    }
    g.position.set(pos.x, 0, pos.y);
    if (onWall) {
      // 벽 조각: 판의 +x 가 통로 안쪽(facing)을 보게
      g.rotation.y = -Math.atan2(facing.y, facing.x);
      g.position.x -= facing.x * 4;
      g.position.z -= facing.y * 4;
    }
    return g;
  }

  // ── 바닥 도형 (범위·선) ──
  function areaMesh(area: Area, color: number, opacity: number): THREE.Object3D {
    const g = new THREE.Group();
    if (area.shape === "circle") {
      const fill = new THREE.Mesh(new THREE.CircleGeometry(area.r, 40), basic(color, opacity));
      fill.rotation.x = -Math.PI / 2;
      fill.position.set(area.c.x, 1.2, area.c.y);
      const rim = new THREE.Mesh(new THREE.RingGeometry(area.r - 2, area.r, 48), basic(color, Math.min(1, opacity * 3.5)));
      rim.rotation.x = -Math.PI / 2;
      rim.position.set(area.c.x, 1.3, area.c.y);
      g.add(fill, rim);
    } else {
      const ang = Math.atan2(area.dir.y, area.dir.x);
      const h = (area.half * Math.PI) / 180;
      const geo = new THREE.CircleGeometry(area.r, 24, -ang - h, 2 * h);
      const fill = new THREE.Mesh(geo, basic(color, opacity));
      fill.rotation.x = -Math.PI / 2;
      fill.position.set(area.o.x, 1.2, area.o.y);
      g.add(fill);
    }
    return g;
  }
  function ribbon(a: Vec2, b: Vec2, width: number, color: number, opacity: number, dashed = false): THREE.Object3D {
    const g = new THREE.Group();
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d < 1) return g;
    const ux = (b.x - a.x) / d;
    const uy = (b.y - a.y) / d;
    const dash = dashed ? 12 : d;
    const gap = dashed ? 7 : 0;
    for (let s = 0; s < d; s += dash + gap) {
      const e = Math.min(d, s + dash);
      const m = new THREE.Mesh(new THREE.PlaneGeometry(e - s, width), basic(color, opacity));
      m.rotation.x = -Math.PI / 2;
      m.rotation.z = -Math.atan2(uy, ux);
      m.position.set(a.x + ux * (s + e) / 2, 2, a.y + uy * (s + e) / 2);
      g.add(m);
    }
    return g;
  }
  function arrowOnFloor(a: Vec2, b: Vec2, color: number, opacity: number): THREE.Object3D {
    const g = ribbon(a, b, 5, color, opacity);
    const head = new THREE.Mesh(GEO.arrowCone, basic(color, opacity));
    head.rotation.z = -Math.PI / 2;
    const holder = new THREE.Group();
    holder.add(head);
    holder.position.set(b.x, 3, b.y);
    holder.rotation.y = -Math.atan2(b.y - a.y, b.x - a.x);
    g.add(holder);
    return g;
  }
  const disposeGroup = (grp: THREE.Group) => {
    for (const c of [...grp.children]) {
      grp.remove(c);
      c.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.geometry && !Object.values(GEO).includes(mesh.geometry as never)) mesh.geometry.dispose();
      });
    }
  };

  // ── 상태 캐시 ──
  let piecesKey = "";
  let overlayKey = "";
  let wavePiecesFor: World | null = null;
  const trapMeshes = new Map<number, THREE.Object3D>();
  const monsterMeshes = new Map<number, THREE.Object3D>();
  const advMeshes = new Map<number, { body: THREE.Mesh; group: THREE.Group; stun: THREE.Mesh; crown?: THREE.Mesh }>();
  const terrainMeshes = new Map<number, THREE.Mesh>();
  const ownerMesh = new THREE.Group();
  {
    const body = new THREE.Mesh(GEO.owner, lambert(0x8a5cff, { emissive: 0x220a55 }));
    body.position.y = 20;
    const nose = new THREE.Mesh(GEO.arrowCone, lambert(0xffffff));
    nose.rotation.z = -Math.PI / 2;
    nose.position.set(16, 22, 0);
    const light = new THREE.PointLight(0xb08aff, 2.2, 220, 1.4);
    light.position.y = 50;
    ownerMesh.add(body, nose, light);
  }
  scene.add(ownerMesh);
  const installRing = new THREE.Mesh(new THREE.RingGeometry(178, 181, 64), basic(0x8a5cff, 0.5));
  installRing.rotation.x = -Math.PI / 2;
  scene.add(installRing);

  const cam = { pos: new THREE.Vector3(600, 700, 900), look: new THREE.Vector3(600, 0, 260), init: false };
  let fx: Fx[] = [];
  let shake = 0;
  const kick = (v: number) => {
    shake = Math.min(1.2, Math.max(shake, v));
  };
  /** 맞은 모험가 흰색 번쩍임 남은 시간 */
  const hitFlash = new Map<number, number>();
  /** 직전 틱 위치 (처치 때 날아갈 방향) */
  const lastPos = new Map<number, Vec2>();
  /** 강제 이동 중이었는지 (착지 먼지용) */
  const wasForced = new Map<number, boolean>();
  /** 날아가는 처치 · 파편 (물리 흉내, 렌더 전용) */
  interface Flyer {
    obj: THREE.Object3D;
    vx: number;
    vy: number;
    vz: number;
    spin: number;
    age: number;
    life: number;
    gravity: number;
  }
  let flyers: Flyer[] = [];
  function burst(pos: Vec2, color: number, n: number, speed = 140, h = 14) {
    const mat = basic(color);
    for (let i = 0; i < n; i++) {
      const m = new THREE.Mesh(GEO.chip, mat);
      const ang = Math.random() * Math.PI * 2;
      const sp = speed * (0.4 + Math.random() * 0.8);
      m.position.set(pos.x, h, pos.y);
      fxGroup.add(m);
      flyers.push({ obj: m, vx: Math.cos(ang) * sp, vy: 80 + Math.random() * 140, vz: Math.sin(ang) * sp, spin: 8 + Math.random() * 10, age: 0, life: 0.5 + Math.random() * 0.3, gravity: 520 });
    }
  }
  function stepFlyers(dt: number) {
    for (const p of flyers) {
      p.age += dt;
      p.obj.position.x += p.vx * dt;
      p.obj.position.z += p.vz * dt;
      p.obj.position.y = Math.max(2, p.obj.position.y + p.vy * dt);
      p.vy -= p.gravity * dt;
      p.obj.rotation.x += p.spin * dt;
      p.obj.rotation.z += p.spin * 0.7 * dt;
      const k = p.age / p.life;
      if (k > 0.6) p.obj.scale.setScalar(Math.max(0.01, 1 - (k - 0.6) / 0.4));
    }
    const keep: Flyer[] = [];
    for (const p of flyers) {
      if (p.age < p.life) keep.push(p);
      else fxGroup.remove(p.obj);
    }
    flyers = keep;
  }

  function setCamera(f: Frame3D) {
    let pos: THREE.Vector3;
    let look: THREE.Vector3;
    if (f.view === "overview") {
      // 전체 지도: 위에서 살짝 기울여 내려다봄
      // 통로가 화면을 꽉 채우게 (통로는 y 90~390 근처)
      pos = new THREE.Vector3(WORLD_W / 2, 650, 272 + 240);
      look = new THREE.Vector3(WORLD_W / 2, 0, 272);
    } else if (f.view === "owner") {
      const fx2 = Math.cos(f.ownerYaw);
      const fz = Math.sin(f.ownerYaw);
      const back = 190;
      pos = new THREE.Vector3(f.owner.x - fx2 * back, 175, f.owner.y - fz * back);
      look = new THREE.Vector3(f.owner.x + fx2 * 60, 10, f.owner.y + fz * 60);
    } else {
      // 파티 추적: 선두와 무리 중심 사이, 통로 진행 방향 뒤에서
      const w = f.world;
      const live = w ? w.adventurers.filter((a) => a.alive && !a.leaked) : [];
      let target = cam.look.clone();
      let dir = { x: 1, y: 0 };
      if (live.length) {
        let lead = live[0];
        let sx = 0;
        let sy = 0;
        for (const a of live) {
          if (a.progress > lead.progress) lead = a;
          sx += a.pos.x;
          sy += a.pos.y;
        }
        const cx = (sx / live.length) * 0.55 + lead.pos.x * 0.45;
        const cy = (sy / live.length) * 0.55 + lead.pos.y * 0.45;
        const s = project(map, { x: cx, y: cy }, lead.route).s;
        const t1 = tangentAt(map, s, lead.route);
        const t2 = tangentAt(map, Math.min(map.routes[lead.route].totalLength - 1, s + 80), lead.route);
        dir = { x: t1.x + t2.x, y: t1.y + t2.y };
        const l = Math.hypot(dir.x, dir.y) || 1;
        dir = { x: dir.x / l, y: dir.y / l };
        target = new THREE.Vector3(cx + dir.x * 100, 0, cy + dir.y * 100);
      }
      const back = 250 - f.rageZoom * 90;
      const up = 250 - f.rageZoom * 80;
      pos = new THREE.Vector3(target.x - dir.x * back, up, target.z - dir.y * back);
      look = target;
    }
    const k = cam.init ? Math.min(1, f.realDt * (f.view === "owner" ? 8 : 3.5)) : 1;
    cam.init = true;
    cam.pos.lerp(pos, k);
    cam.look.lerp(look, k);
    camera.position.copy(cam.pos);
    const lookAt = cam.look.clone();
    if (shake > 0) {
      // 화면 흔들림 (SPEC §13.3): 최대 12 · 0.25초 감쇠
      const amp = Math.min(12, shake * 12);
      const ox = (Math.random() - 0.5) * 2 * amp;
      const oy = (Math.random() - 0.5) * 2 * amp;
      camera.position.x += ox;
      camera.position.y += oy;
      lookAt.x += ox * 0.6;
      lookAt.y += oy * 0.6;
      shake = Math.max(0, shake - f.realDt * 4);
    }
    camera.lookAt(lookAt);
  }

  const v3 = new THREE.Vector3();
  function toOverlay(p: Vec2, h = 0) {
    v3.set(p.x, h, p.y).project(camera);
    return { x: ((v3.x + 1) / 2) * size.width, y: ((1 - v3.y) / 2) * size.height, visible: v3.z < 1 && v3.z > -1 };
  }
  function place(el: HTMLDivElement, p: Vec2, h: number, dy = 0) {
    const o = toOverlay(p, h);
    if (!o.visible || o.x < -60 || o.x > size.width + 60 || o.y < -40 || o.y > size.height + 40) {
      el.style.display = "none";
      return;
    }
    el.style.transform = `translate(${o.x}px, ${o.y + dy}px) translate(-50%, -50%)`;
  }

  // ── BUILD: 조각·범위·연계 ──
  function syncBuildPieces(f: Frame3D) {
    const key = JSON.stringify([f.layout.map((p) => [p.uid, p.type, Math.round(p.pos.x), Math.round(p.pos.y), p.facing.x.toFixed(2), p.facing.y.toFixed(2)]), f.movingUid]);
    if (key === piecesKey) return;
    piecesKey = key;
    disposeGroup(pieceGroup);
    for (const p of f.layout) pieceGroup.add(pieceMesh(p.type, p.pos, p.facing, p.uid === f.movingUid ? 0.3 : 1));
  }

  function syncOverlays(f: Frame3D) {
    const g = f.ghost;
    const key = JSON.stringify([
      f.view,
      f.selectedUid,
      f.movingUid,
      g ? [g.type, Math.round(g.pos.x), Math.round(g.pos.y), g.ok, g.facing.x.toFixed(2), g.facing.y.toFixed(2)] : null,
      f.links.map((l) => [l.a, l.b, l.reaction]),
      piecesKey,
    ]);
    if (key === overlayKey) return;
    overlayKey = key;
    disposeGroup(overlayGroup);
    const all = f.view === "overview";
    // 범위
    for (const p of f.layout) {
      if (p.uid === f.movingUid) continue;
      const strong = p.uid === f.selectedUid;
      if (!all && !strong) continue;
      const area = effectArea(p);
      if (area) overlayGroup.add(areaMesh(area, ROLE_HEX[pieceDef(p.type).role], strong ? 0.18 : 0.07));
    }
    // 궤적
    const shown = f.layout.filter((p) => p.uid !== f.movingUid);
    const ghostPiece = g ? { uid: -1, type: g.type, pos: g.pos, facing: g.facing } : null;
    for (const t of trajectories(map, ghostPiece ? [...shown, ghostPiece] : shown)) {
      const strong = t.uid === -1 || t.uid === f.selectedUid;
      if (!all && !strong) continue;
      overlayGroup.add(arrowOnFloor(t.from, t.to, 0xffcc3d, strong ? 0.95 : 0.55));
    }
    // 연계 선
    const focus = g ? -1 : f.selectedUid;
    for (const l of f.links) {
      const strong = focus !== null && (l.a === focus || l.b === focus);
      if (!all && !strong) continue;
      if (l.reaction === "fall" && l.label === "🕳 낙하") continue;
      const c = l.warn ? 0x9aa3b8 : l.reaction === "hold" ? 0xffcc3d : REACTION_COLOR[l.reaction as ReactionId];
      overlayGroup.add(ribbon(l.from, l.to, strong ? 6 : 4, c, strong ? 1 : 0.6, true));
    }
    // 고스트
    if (g) {
      const area = effectArea(g);
      const c = g.ok ? ROLE_HEX[pieceDef(g.type).role] : 0xff3b3b;
      if (area) overlayGroup.add(areaMesh(area, c, 0.2));
      overlayGroup.add(pieceMesh(g.type, g.pos, g.facing, 0.75, g.ok ? undefined : 0xff3b3b));
      const marker = new THREE.Mesh(new THREE.RingGeometry(24, 28, 32), basic(g.ok ? 0xffffff : 0xff3b3b, 0.9));
      marker.rotation.x = -Math.PI / 2;
      marker.position.set(g.pos.x, 1.6, g.pos.y);
      overlayGroup.add(marker);
    }
  }

  function buildLabels(f: Frame3D) {
    const all = f.view === "overview";
    const g = f.ghost;
    const focus = g ? -1 : f.selectedUid;
    for (const l of f.links) {
      const strong = focus !== null && (l.a === focus || l.b === focus);
      if (!all && !strong) continue;
      const c = l.warn ? 0x9aa3b8 : l.reaction === "hold" ? 0xffcc3d : REACTION_COLOR[l.reaction as ReactionId];
      const el = labels.get(l.label, `lbl ${strong ? "lbl-strong" : ""}`);
      el.style.color = hex(c);
      place(el, { x: (l.from.x + l.to.x) / 2, y: (l.from.y + l.to.y) / 2 }, 8);
    }
    const shown = f.layout.filter((p) => p.uid !== f.movingUid);
    const ghostPiece = g ? { uid: -1, type: g.type, pos: g.pos, facing: g.facing } : null;
    for (const t of trajectories(map, ghostPiece ? [...shown, ghostPiece] : shown)) {
      const strong = t.uid === -1 || t.uid === f.selectedUid;
      if ((!all && !strong) || t.end === "none") continue;
      const el = labels.get(t.end === "pit" ? "낙하" : "벽꿍", "lbl");
      el.style.color = hex(t.end === "pit" ? REACTION_COLOR.fall : REACTION_COLOR.wallSlam);
      place(el, t.to, 10, -10);
    }
    if (g && !g.ok && g.reason) {
      const el = labels.get(g.reason, "lbl lbl-strong");
      el.style.color = "#ff5e5e";
      place(el, g.pos, 50);
    }
    if (all) {
      for (const p of f.layout) {
        if (p.uid === f.movingUid) continue;
        const el = labels.get(pieceDef(p.type).name, "lbl lbl-name");
        el.style.color = "#e8ecff";
        place(el, p.pos, 50);
      }
    }
  }

  // ── WAVE: 함정·몬스터·모험가·지형 ──
  function syncWavePieces(w: World) {
    if (wavePiecesFor === w) return;
    wavePiecesFor = w;
    piecesKey = "";
    disposeGroup(pieceGroup);
    trapMeshes.clear();
    monsterMeshes.clear();
    for (const t of w.traps) {
      const m = pieceMesh(t.type, t.pos, t.facing);
      trapMeshes.set(t.id, m);
      pieceGroup.add(m);
    }
    for (const mo of w.monsters) {
      const m = pieceMesh(mo.type, mo.pos, { x: 1, y: 0 });
      monsterMeshes.set(mo.id, m);
      pieceGroup.add(m);
    }
    for (const [, e] of advMeshes) entityGroup.remove(e.group);
    advMeshes.clear();
    for (const [, m] of terrainMeshes) terrainGroup.remove(m);
    terrainMeshes.clear();
  }

  function trapVisual(t: Trap, obj: THREE.Object3D) {
    const ready = !t.disarmed && !t.spent && (t.cooldown <= 0 || t.type === "pit");
    obj.visible = !(t.type === "mine" && t.spent) && !(t.type === "bait" && t.spent && t.active <= 0);
    obj.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.scale.setScalar(1);
    });
    const s = t.type === "crusher" && t.cooldown > TRAPS.crusher.cooldown - 0.3 ? 1.25 : 1;
    obj.scale.set(s, ready ? 1 : 0.85, s);
  }

  function drawWave(f: Frame3D) {
    const w = f.world!;
    syncWavePieces(w);
    for (const t of w.traps) {
      const obj = trapMeshes.get(t.id);
      if (obj) trapVisual(t, obj);
      if (t.type === "bait" && t.active > 0) {
        const el = labels.get("💰 줍는 중!", "lbl lbl-strong");
        el.style.color = "#ffd23d";
        place(el, t.pos, 46);
      }
      if (t.disarmed) {
        const el = labels.get("해체됨", "lbl");
        el.style.color = "#b48cff";
        place(el, t.pos, 30);
      }
      if (t.type === "waterPipe" && t.cooldown > TRAPS.waterPipe.cooldown - 0.4) {
        const c = pipePondCenter(t);
        fx.push({ kind: "flash", pos: c, color: 0x6fb0ff, radius: 40, age: 0, life: 0.15 });
      }
      if (t.type === "flameTurret" && t.active > 0 && Math.random() < 0.3) {
        const area = effectArea(t);
        if (area && area.shape === "cone") fx.push({ kind: "flash", pos: { x: area.o.x + area.dir.x * 45, y: area.o.y + area.dir.y * 45 }, color: 0xff7a3d, radius: 34, age: 0, life: 0.2 });
      }
    }
    // 버튼 번호 표시
    for (const b of f.buttons) {
      const t = w.traps.find((x) => x.id === b.trapId);
      if (!t) continue;
      const el = labels.get(`${b.index + 1}`, `trap-badge ${b.hot ? "trap-badge-hot" : ""}`);
      el.style.background = BUTTON_COLORS[b.index % BUTTON_COLORS.length];
      place(el, t.pos, 62);
    }
    for (const mo of w.monsters) {
      const obj = monsterMeshes.get(mo.id);
      if (!obj) continue;
      obj.visible = mo.alive;
      if (mo.alive && mo.hp < mo.maxHp) hpBar(mo.pos, 54, mo.hp / mo.maxHp, "#5fd17a");
    }
    // 지형
    const seen = new Set<number>();
    for (const t of w.terrain) {
      if (t.kind === "pit") continue;
      seen.add(t.id);
      let m = terrainMeshes.get(t.id);
      if (!m) {
        const color = t.kind === "water" ? 0x2f7dff : t.kind === "oil" ? 0x3a2a10 : t.kind === "poisonCloud" ? 0x6fcf3f : 0xc8d0e0;
        const opacity = t.kind === "water" ? 0.45 : t.kind === "oil" ? 0.7 : 0.35;
        m = new THREE.Mesh(new THREE.CircleGeometry(t.radius, 36), new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false }));
        m.rotation.x = -Math.PI / 2;
        m.position.set(t.pos.x, t.kind === "steam" || t.kind === "poisonCloud" ? 14 : 0.9, t.pos.y);
        terrainMeshes.set(t.id, m);
        terrainGroup.add(m);
      }
      const fade = Math.min(1, t.remaining / 1.2);
      (m.material as THREE.MeshBasicMaterial).opacity = (t.kind === "water" ? 0.45 : t.kind === "oil" ? 0.7 : 0.35) * fade;
    }
    for (const [id, m] of terrainMeshes) {
      if (!seen.has(id)) {
        terrainGroup.remove(m);
        m.geometry.dispose();
        (m.material as THREE.Material).dispose();
        terrainMeshes.delete(id);
      }
    }
    // 모험가
    for (const a of w.adventurers) {
      let e = advMeshes.get(a.id);
      const gone = !a.alive || a.leaked;
      if (!e) {
        if (gone) continue;
        const group = new THREE.Group();
        const body = new THREE.Mesh(a.isBoss ? GEO.boss : GEO.capsule, new THREE.MeshLambertMaterial({ color: ADV_COLOR[a.type] ?? 0xffffff }));
        body.position.y = a.isBoss ? 25 : 16;
        const stun = new THREE.Mesh(GEO.stunRing, basic(0xffe066));
        stun.rotation.x = Math.PI / 2;
        stun.position.y = a.isBoss ? 56 : 38;
        group.add(body, stun);
        let crown: THREE.Mesh | undefined;
        if (a.isBoss) {
          crown = new THREE.Mesh(GEO.crown, lambert(0xffd23d, { emissive: 0x553300 }));
          crown.position.y = 60;
          group.add(crown);
        }
        if (a.traits.length) {
          const tr = new THREE.Mesh(GEO.stunRing, basic(0xffcc3d));
          tr.rotation.x = Math.PI / 2;
          tr.position.y = 2;
          tr.scale.setScalar(a.isBoss ? 1.6 : 1.1);
          group.add(tr);
        }
        e = { group, body, stun, crown };
        advMeshes.set(a.id, e);
        entityGroup.add(group);
      }
      if (gone) {
        e.group.visible = false;
        continue;
      }
      const prev = f.prevPos?.get(a.id);
      const p = prev ? { x: prev.x + (a.pos.x - prev.x) * f.alpha, y: prev.y + (a.pos.y - prev.y) * f.alpha } : a.pos;
      e.group.visible = true;
      e.group.position.set(p.x, 0, p.y);
      // 밀침·튕김: 살짝 떠오르며 진행 방향으로 기울어짐, 끝나면 착지 먼지
      const forced = !!a.forced;
      if (forced) {
        const fdir = a.forced!.dir;
        e.group.position.y = 10 + Math.min(10, a.forced!.remaining * 0.1);
        e.group.rotation.set(fdir.y * 0.5, 0, -fdir.x * 0.5);
      } else {
        e.group.rotation.set(0, 0, 0);
        if (wasForced.get(a.id)) {
          fx.push({ kind: "ring", pos: { ...a.pos }, color: 0xc8c0b0, radius: 24, age: 0, life: 0.35 });
          burst(a.pos, 0x8a8070, 4, 70, 4);
        }
      }
      wasForced.set(a.id, forced);
      if (prev) lastPos.set(a.id, prev);
      const mat = e.body.material as THREE.MeshLambertMaterial;
      const frozen = (a.status.frozen ?? 0) > 0;
      const wet = (a.status.wet ?? 0) > 0;
      const oil = (a.status.oil ?? 0) > 0;
      const burn = (a.status.burn ?? 0) > 0;
      mat.color.setHex(frozen ? 0xaee8ff : ADV_COLOR[a.type] ?? 0xffffff);
      const fl = hitFlash.get(a.id) ?? 0;
      if (fl > 0) hitFlash.set(a.id, fl - f.realDt);
      mat.emissive.setHex(fl > 0 ? 0xffffff : burn ? 0x772200 : wet ? 0x10306a : oil ? 0x2a1a00 : 0x000000);
      const sq = fl > 0 ? 1 + fl * 2.5 : 1;
      e.body.scale.set(sq, 1 / sq, sq);
      const down = (a.status.knockdown ?? 0) > 0;
      e.body.rotation.z = down ? Math.PI / 2 : 0;
      e.body.position.y = down ? 10 : a.isBoss ? 25 : 16;
      e.stun.visible = (a.status.stun ?? 0) > 0 || (a.status.root ?? 0) > 0;
      (e.stun.material as THREE.MeshBasicMaterial).color.setHex((a.status.root ?? 0) > 0 ? 0xffffff : 0xffe066);
      e.stun.rotation.z += f.realDt * 6;
      if (a.hp < a.maxHp) hpBar(p, a.isBoss ? 78 : 48, a.hp / a.maxHp, a.isBoss ? "#ff4d5e" : "#ff6b6b", a.isBoss ? 44 : 22);
      if (wet || oil) {
        const el = labels.get(wet ? "💧" : "🛢", "lbl lbl-icon");
        place(el, p, a.isBoss ? 70 : 50, -12);
      }
    }
    // 조준
    if (f.aimPoint) {
      overlayKey = "";
      disposeGroup(overlayGroup);
      overlayGroup.add(areaMesh({ shape: "circle", c: f.aimPoint, r: f.powerRadius }, 0x6fb0ff, 0.25));
    } else if (overlayGroup.children.length && wavePiecesFor) {
      disposeGroup(overlayGroup);
    }
  }

  function hpBar(p: Vec2, h: number, ratio: number, color: string, w = 22) {
    const el = labels.get(`<i style="width:${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%;background:${color}"></i>`, "hpbar");
    el.style.width = `${w}px`;
    place(el, p, h);
  }

  // ── 이펙트 ──
  function stepFx(dt: number) {
    for (const e of fx) {
      e.age += dt;
      const k = Math.min(1, e.age / e.life);
      if (e.kind === "text") {
        const el = labels.get(e.text!, "fx-text");
        el.style.color = hex(e.color);
        el.style.fontSize = `${e.size ?? 16}px`;
        place(el, e.pos, 40 + k * 26);
        if (el.style.display !== "none") {
          const pop = k < 0.12 ? 0.6 + (k / 0.12) * 0.6 : 1.2 - Math.min(0.2, (k - 0.12));
          el.style.transform += ` scale(${pop})`;
          el.style.opacity = `${k > 0.7 ? 1 - (k - 0.7) / 0.3 : 1}`;
        }
        continue;
      }
      if (!e.obj) {
        if (e.kind === "ring") {
          const m = new THREE.Mesh(GEO.ring, new THREE.MeshBasicMaterial({ color: e.color, transparent: true, depthWrite: false }));
          m.rotation.x = Math.PI / 2;
          m.position.set(e.pos.x, 6, e.pos.y);
          e.obj = m;
        } else if (e.kind === "flash") {
          const m = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ color: e.color, transparent: true, depthWrite: false }));
          m.position.set(e.pos.x, 14, e.pos.y);
          e.obj = m;
        } else if (e.kind === "arc" && e.to) {
          const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(e.pos.x, 20, e.pos.y), new THREE.Vector3((e.pos.x + e.to.x) / 2 + 6, 34, (e.pos.y + e.to.y) / 2 - 6), new THREE.Vector3(e.to.x, 20, e.to.y)]);
          e.obj = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: e.color, transparent: true }));
        }
        if (e.obj) fxGroup.add(e.obj);
      }
      const o = e.obj as THREE.Mesh | undefined;
      if (!o) continue;
      const mat = o.material as THREE.MeshBasicMaterial;
      if (e.kind === "ring") {
        const r = (e.radius ?? 30) * (0.3 + k * 0.9);
        o.scale.set(r, r, r * 1.5);
        mat.opacity = 1 - k;
      } else if (e.kind === "flash") {
        o.scale.setScalar((e.radius ?? 30) * (0.5 + k * 0.6));
        mat.opacity = 0.55 * (1 - k);
      } else mat.opacity = 1 - k;
    }
    const keep: Fx[] = [];
    for (const e of fx) {
      if (e.age < e.life) keep.push(e);
      else if (e.obj) {
        fxGroup.remove(e.obj);
        const m = e.obj as THREE.Mesh;
        if (m.geometry && m.geometry !== GEO.ring) m.geometry.dispose();
        (m.material as THREE.Material).dispose();
      }
    }
    fx = keep;
  }

  const ray = new THREE.Raycaster();
  const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const hit = new THREE.Vector3();

  return {
    map,
    pick(clientX, clientY) {
      const rect = renderer.domElement.getBoundingClientRect();
      const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
      const ny = -(((clientY - rect.top) / rect.height) * 2 - 1);
      ray.setFromCamera(new THREE.Vector2(nx, ny), camera);
      if (!ray.ray.intersectPlane(floorPlane, hit)) return null;
      return { x: hit.x, y: hit.z };
    },
    toOverlay,
    moveOwner(pos, jx, jy, yaw, dt) {
      if (Math.hypot(jx, jy) < 0.05) return pos;
      // 조이스틱 위 = 카메라가 보는 방향
      const fwd = { x: Math.cos(yaw), y: Math.sin(yaw) };
      const right = { x: -fwd.y, y: fwd.x };
      const vx = fwd.x * -jy + right.x * jx;
      const vy = fwd.y * -jy + right.y * jx;
      let next = { x: pos.x + vx * OWNER_SPEED * dt, y: pos.y + vy * OWNER_SPEED * dt };
      // 통로 안에 머물기 (중심선에서 폭/2 - 12)
      const pr = project(map, next);
      const lim = map.def.width / 2 - 12;
      const s = Math.max(10, Math.min(map.routes[pr.route].totalLength - 10, pr.s));
      if (Math.abs(pr.offset) > lim || s !== pr.s) next = floorPoint(map, s, Math.max(-lim, Math.min(lim, pr.offset)), pr.route);
      return next;
    },
    pushEvents(events, w) {
      const find = (id: number) => w.adventurers.find((a) => a.id === id);
      for (const e of events) {
        if (e.type === "reaction") {
          const targets = e.targets.map(find).filter(Boolean) as Adventurer[];
          if (!targets.length) continue;
          const c = REACTION_COLOR[e.reaction];
          const cx = targets.reduce((s, a) => s + a.pos.x, 0) / targets.length;
          const cy = targets.reduce((s, a) => s + a.pos.y, 0) / targets.length;
          const chain = e.reaction === "evaporate" ? "" : e.chain >= 2 ? ` x${e.chain}` : "";
          const many = targets.length >= 3 ? ` ${targets.length}명` : "";
          fx.push({ kind: "text", pos: { x: cx, y: cy }, color: c, text: `${REACTION_NAME[e.reaction]}${chain}${many}`, size: 16 + Math.min(12, e.chain * 2), age: 0, life: 1.3 });
          fx.push({ kind: "flash", pos: { x: cx, y: cy }, color: c, radius: 26 + targets.length * 6, age: 0, life: 0.35 });
          for (const a of targets) fx.push({ kind: "ring", pos: { ...a.pos }, color: c, radius: 26, age: 0, life: 0.5 });
          if (e.reaction === "electrocute") for (let i = 1; i < targets.length; i++) fx.push({ kind: "arc", pos: { ...targets[0].pos }, to: { ...targets[i].pos }, color: c, age: 0, life: 0.45 });
          if (e.reaction !== "evaporate") {
            burst({ x: cx, y: cy }, c, 8 + Math.min(6, targets.length * 2), 150 + Math.min(120, e.chain * 15));
            kick(0.3 + Math.min(0.9, e.chain * 0.09));
          }
        } else if (e.type === "damage") {
          if (e.amount >= 3) hitFlash.set(e.target, 0.1);
        } else if (e.type === "death") {
          const a = find(e.target);
          if (!a) continue;
          fx.push({ kind: "ring", pos: { ...a.pos }, color: 0xffffff, radius: 20, age: 0, life: 0.45 });
          // 처치: 맞은 방향(밀리던 방향, 없으면 진행 반대쪽)으로 빙글 돌며 날아간다
          const ent = advMeshes.get(a.id);
          if (ent) {
            const body = ent.body.clone();
            body.material = (ent.body.material as THREE.Material).clone();
            (body.material as THREE.MeshLambertMaterial).emissive.setHex(0x444444);
            const holder = new THREE.Group();
            holder.add(body);
            holder.position.set(a.pos.x, 0, a.pos.y);
            fxGroup.add(holder);
            let dir = a.forced ? a.forced.dir : null;
            if (!dir) {
              const prev = lastPos.get(a.id);
              const mx = prev ? a.pos.x - prev.x : 0;
              const my = prev ? a.pos.y - prev.y : 0;
              const l = Math.hypot(mx, my);
              const ang = Math.random() * Math.PI * 2;
              dir = l > 0.01 ? { x: -mx / l, y: -my / l } : { x: Math.cos(ang), y: Math.sin(ang) };
            }
            const sp = a.isBoss ? 90 : 170;
            flyers.push({ obj: holder, vx: dir.x * sp, vy: a.isBoss ? 120 : 220, vz: dir.y * sp, spin: a.isBoss ? 4 : 11, age: 0, life: 0.75, gravity: 600 });
          }
          burst(a.pos, ADV_COLOR[a.type] ?? 0xffffff, 6, 120, 16);
        } else if (e.type === "leak") {
          fx.push({ kind: "flash", pos: corePos, color: 0xff3b3b, radius: 60, age: 0, life: 0.6 });
          kick(0.35);
          fx.push({ kind: "text", pos: corePos, color: 0xff5e5e, text: `코어 -${e.coreDamage}`, size: 18, age: 0, life: 1.1 });
        } else if (e.type === "trap") {
          const tr = w.traps.find((t) => t.id === e.trap);
          if (!tr) continue;
          if (e.note === "해체됨") fx.push({ kind: "text", pos: { ...tr.pos }, color: 0xb48cff, text: "해체!", size: 16, age: 0, life: 1.2 });
          else if (e.note === "헛방") fx.push({ kind: "text", pos: { ...tr.pos }, color: 0x9aa3b8, text: "헛방", size: 14, age: 0, life: 0.8 });
          else if (e.note?.startsWith("폭발")) {
            fx.push({ kind: "flash", pos: { ...tr.pos }, color: 0xff6b3d, radius: TRAPS.mine.radius, age: 0, life: 0.45 });
            fx.push({ kind: "text", pos: { ...tr.pos }, color: 0xffb36b, text: e.note.replace("폭발 ", "💥 "), size: 16, age: 0, life: 1.1 });
            burst(tr.pos, 0xff8a3d, 14, 220, 8);
            kick(0.9);
          } else if (tr.type === "coil") {
            fx.push({ kind: "ring", pos: { ...tr.pos }, color: 0x7fd4ff, radius: TRAPS.coil.radius, age: 0, life: 0.3 });
            kick(0.25);
          } else if (tr.type === "crusher" || tr.type === "spring") {
            fx.push({ kind: "ring", pos: { ...tr.pos }, color: 0xffcc3d, radius: 36, age: 0, life: 0.35 });
            if (tr.type === "crusher") {
              // 판이 쾅: 판 앞에 먼지 · 파편
              const front = { x: tr.pos.x + tr.facing.x * 30, y: tr.pos.y + tr.facing.y * 30 };
              burst(front, 0xb0a080, 8, 120, 20);
            }
            kick(0.45);
          } else if (tr.type === "bait") {
            fx.push({ kind: "text", pos: { ...tr.pos }, color: 0xffd23d, text: "💰 금화다!", size: 15, age: 0, life: 1.1 });
            burst(tr.pos, 0xffd23d, 8, 90, 10);
          }
        } else if (e.type === "heal") {
          const a = find(e.source);
          if (a) {
            fx.push({ kind: "ring", pos: { ...a.pos }, color: 0x8dff9a, radius: 80, age: 0, life: 0.6 });
            if (e.cleansed) fx.push({ kind: "text", pos: { ...a.pos }, color: 0x8dff9a, text: "정화", size: 13, age: 0, life: 0.9 });
          }
        } else if (e.type === "shot") {
          const a = find(e.from);
          const m = w.monsters.find((x) => x.id === e.to);
          if (a && m) fx.push({ kind: "arc", pos: { ...a.pos }, to: { ...m.pos }, color: 0xc8f0a0, age: 0, life: 0.2 });
        } else if (e.type === "power") {
          fx.push({ kind: "ring", pos: e.pos, color: 0x6fb0ff, radius: 110, age: 0, life: 0.6 });
        }
      }
    },
    clearFx() {
      for (const e of fx) if (e.obj) fxGroup.remove(e.obj);
      fx = [];
      for (const p of flyers) fxGroup.remove(p.obj);
      flyers = [];
      hitFlash.clear();
      wasForced.clear();
      lastPos.clear();
    },
    frame(f) {
      labels.begin();
      const wave = !!f.world;
      if (wave) {
        drawWave(f);
        ownerMesh.visible = false;
        installRing.visible = false;
        pathGroup.visible = false;
      } else {
        if (wavePiecesFor) {
          wavePiecesFor = null;
          for (const [, e] of advMeshes) entityGroup.remove(e.group);
          advMeshes.clear();
          for (const [, m] of terrainMeshes) terrainGroup.remove(m);
          terrainMeshes.clear();
          overlayKey = "";
        }
        syncBuildPieces(f);
        syncOverlays(f);
        buildLabels(f);
        ownerMesh.visible = true;
        ownerMesh.position.set(f.owner.x, 0, f.owner.y);
        ownerMesh.rotation.y = -f.ownerYaw;
        installRing.visible = f.view === "owner" && !!f.ghost;
        installRing.position.set(f.owner.x, 1.4, f.owner.y);
        pathGroup.visible = true;
        const rp = f.routePlan;
        routeDash.forEach((m, ri) => {
          const on = !rp || map.routes.length < 2 || ri === rp.pick || (rp.split && ri === rp.other);
          m.color.setHex(on && rp && map.routes.length > 1 ? 0xffd23d : 0x9fb0ff);
          m.opacity = on ? (rp && map.routes.length > 1 ? 0.75 : 0.35) : 0.12;
        });
        if (rp && map.routes.length > 1 && f.view === "overview") {
          map.routes.forEach((r, ri) => {
            const on = ri === rp.pick || (rp.split && ri === rp.other);
            const el = labels.get(on ? `${r.name} · 파티 예상 ▶` : r.name, `lbl ${on ? "lbl-strong" : ""}`);
            el.style.color = on ? "#ffd23d" : "#7f8bb8";
            place(el, routeLabelAt[ri], 4);
          });
        }
      }
      stepFx(f.realDt);
      stepFlyers(f.realDt);
      setCamera(f);
      labels.end();
      renderer.render(scene, camera);
    },
    destroy() {
      labels.destroy();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
