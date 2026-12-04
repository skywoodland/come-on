/**
 * 배치 규칙 (SPEC §6): 구역 스냅 · 클램핑 · 빈자리 찾기 · 경로 차단 거부 · 연계 미리보기(§6.1).
 * 순수 함수만 둔다 (렌더·UI 가 같이 쓴다). 격자 없음 — 연속 좌표.
 */
import { distance, distanceToSegment, normalize, raySegment, type Vec2 } from "@/lib/geometry";
import { TRAPS } from "@/game/data/traps";
import { MONSTERS, OGRE_SLAM_DISTANCE } from "@/game/data/units";
import { ADVENTURER_RADIUS } from "@/game/data/units";
import { floorPoint, nearestWall, normalAt, project, routeLength, wallAnchor } from "@/game/sim/nav";
import { isTrap, type PlacedPiece } from "@/game/sim/wave";
import type { MapRuntime, PieceId, ReactionId } from "@/game/sim/types";

export const SNAP_SEARCH = 96; // 겹치면 이 반경 안 가장 가까운 빈자리로 (SPEC §2)
const END_MARGIN = 70; // 입구·코어 바로 앞에는 놓지 않는다

export type PlaceZone = "FLOOR" | "WALL";

export function pieceName(type: PieceId): string {
  return isTrap(type) ? TRAPS[type].name : MONSTERS[type].name;
}
export function pieceDef(type: PieceId) {
  return isTrap(type) ? TRAPS[type] : MONSTERS[type];
}
export function pieceCost(type: PieceId): number {
  return pieceDef(type).cost;
}

/** 배치 footprint 반경 (SPEC §6: ≤ 28) */
export function footprint(type: PieceId): number {
  if (type === "pit") return TRAPS.pit.radius;
  if (type === "ogre") return 22;
  return 18;
}

export function zoneOf(type: PieceId, pos: Vec2, map: MapRuntime): PlaceZone {
  const zones = pieceDef(type).zones;
  if (zones.includes("FLOOR") && zones.includes("WALL")) {
    const { offset } = project(map, pos);
    return Math.abs(offset) > map.def.width / 2 - 4 ? "WALL" : "FLOOR";
  }
  return zones.includes("WALL") ? "WALL" : "FLOOR";
}

export interface Candidate {
  type: PieceId;
  pos: Vec2;
  facing: Vec2;
  zone: PlaceZone;
  ok: boolean;
  reason?: string;
  /** 겹쳐서 빈자리로 옮겨졌는지 */
  nudged: boolean;
}

/** 손가락 위치(월드) → 구역에 맞게 스냅한 위치 (겹침은 아직 검사 안 함) */
function rawSnap(map: MapRuntime, type: PieceId, p: Vec2, facingHint?: Vec2): { pos: Vec2; facing: Vec2; zone: PlaceZone } {
  const half = map.def.width / 2;
  const pr = project(map, p);
  const r = pr.route;
  const s = Math.max(END_MARGIN, Math.min(routeLength(map, r) - END_MARGIN, pr.s));
  const zones = pieceDef(type).zones;
  const both = zones.includes("FLOOR") && zones.includes("WALL");
  // 전기 코일처럼 둘 다 되는 조각: 벽 가까이(가장자리 18px)면 벽, 아니면 바닥
  const wantWall = zones.includes("WALL") && (!both || Math.abs(pr.offset) > half - 18);
  if (wantWall) {
    const a = wallAnchor(map, s, pr.offset >= 0 ? "left" : "right", r);
    return { pos: a.pos, facing: a.facing, zone: "WALL" };
  }
  const fp = footprint(type);
  const off = Math.max(-(half - fp), Math.min(half - fp, pr.offset));
  const pos = floorPoint(map, s, off, r);
  let facing = facingHint ?? { x: 1, y: 0 };
  if (!facingHint) {
    // 스프링 기본 방향: 통로를 가로질러 먼 벽 쪽 (벽꿍)
    const n = normalAt(map, s, r);
    facing = off > 0 ? { x: -n.x, y: -n.y } : n;
  }
  return { pos, facing: normalize(facing), zone: "FLOOR" };
}

function overlaps(map: MapRuntime, type: PieceId, pos: Vec2, zone: PlaceZone, layout: PlacedPiece[], ignoreUid?: number): boolean {
  for (const o of layout) {
    if (o.uid === ignoreUid) continue;
    if (zoneOf(o.type, o.pos, map) !== zone) continue;
    const min = zone === "WALL" ? 40 : footprint(type) + footprint(o.type);
    if (distance(o.pos, pos) < min) return true;
  }
  return false;
}

/**
 * 구덩이가 통로를 완전히 막는지: 진행 방향 단면마다 모험가가 지나갈 틈이 남는지 본다.
 * (모험가 AI 의 구덩이 회피 여유와 같은 기준)
 */
export function blocksPath(map: MapRuntime, layout: PlacedPiece[], extra?: { pos: Vec2; type: PieceId }): boolean {
  const pits = layout.filter((p) => p.type === "pit").map((p) => p.pos);
  if (extra?.type === "pit") pits.push(extra.pos);
  if (pits.length < 2 && !extra) return false;
  const half = map.def.width / 2 - ADVENTURER_RADIUS;
  // 단면 검사는 그 구덩이가 놓인 경로 기준 (다른 경로 구덩이는 각자 따로)
  const routeOf = pits.map((p) => project(map, p).route);
  const pr = pits.map((p, i) => ({ ...project(map, p, routeOf[i]), i }));
  const r = TRAPS.pit.radius;
  const pad = ADVENTURER_RADIUS + 4;
  for (const c of pr) {
    for (let s = c.s - r; s <= c.s + r; s += 4) {
      const blocked: [number, number][] = [];
      for (const q of pr) {
        if (routeOf[q.i] !== routeOf[c.i]) continue;
        const ds = Math.abs(s - q.s);
        if (ds >= r) continue;
        const hc = Math.sqrt(r * r - ds * ds);
        blocked.push([q.offset - hc - pad, q.offset + hc + pad]);
      }
      blocked.sort((a, b) => a[0] - b[0]);
      let cursor = -half;
      let free = false;
      for (const [lo, hi] of blocked) {
        if (lo > cursor + 1) {
          free = true;
          break;
        }
        cursor = Math.max(cursor, hi);
      }
      if (!free && cursor < half - 1) free = true;
      if (!free) return true;
    }
  }
  return false;
}

/**
 * 놓일 자리 계산: 구역 스냅 → 겹치면 96px 안 가장 가까운 빈자리 → 경로 차단 검사.
 * ignoreUid: 옮기는 중인 자기 자신.
 */
export function snapPiece(
  map: MapRuntime,
  type: PieceId,
  p: Vec2,
  layout: PlacedPiece[],
  ignoreUid?: number,
  facingHint?: Vec2,
): Candidate {
  const first = rawSnap(map, type, p, facingHint);
  const others = layout.filter((o) => o.uid !== ignoreUid);
  // 갈림길 근처: 한 경로의 벽 자리가 다른 갈래 통로 안이면 실제 벽이 아니다
  const good = (c: { pos: Vec2; zone: PlaceZone }) =>
    (c.zone !== "WALL" || nearestWall(map, c.pos).dist < 3) &&
    !overlaps(map, type, c.pos, c.zone, others) && !(type === "pit" && blocksPath(map, others, { pos: c.pos, type }));

  if (good(first)) return { type, ...first, ok: true, nudged: false };

  // 빈자리 찾기: 손가락 주변을 링으로 훑어 스냅 후 가장 가까운 유효 자리
  let best: ReturnType<typeof rawSnap> | null = null;
  let bestD = Infinity;
  for (let rad = 8; rad <= SNAP_SEARCH; rad += 8) {
    const n = Math.max(8, Math.round(rad / 4));
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * Math.PI * 2;
      const q = { x: first.pos.x + Math.cos(ang) * rad, y: first.pos.y + Math.sin(ang) * rad };
      const c = rawSnap(map, type, q, facingHint);
      if (c.zone !== first.zone && pieceDef(type).zones.length === 1) continue;
      const d = distance(c.pos, first.pos);
      if (d > SNAP_SEARCH || d >= bestD) continue;
      if (good(c)) {
        best = c;
        bestD = d;
      }
    }
    if (best) break;
  }
  if (best) return { type, ...best, ok: true, nudged: true };
  const reason = type === "pit" && blocksPath(map, others, { pos: first.pos, type }) ? "길을 완전히 막아요" : "놓을 자리가 없어요";
  return { type, ...first, ok: false, reason, nudged: false };
}

// ───────────────────────── 범위 (렌더·미리보기 공용) ─────────────────────────

export type Area =
  | { shape: "circle"; c: Vec2; r: number }
  | { shape: "cone"; o: Vec2; dir: Vec2; r: number; half: number };

/** 급수관 웅덩이 중심 (sim/tick.ts pipePondCenter 와 같은 식) */
export function pondCenter(pos: Vec2, facing: Vec2): Vec2 {
  const r = TRAPS.waterPipe.radius;
  return { x: pos.x + facing.x * r * 0.85, y: pos.y + facing.y * r * 0.85 };
}

/** 조각의 주 효과 범위 */
export function effectArea(p: { type: PieceId; pos: Vec2; facing: Vec2 }): Area | null {
  switch (p.type) {
    case "waterPipe":
      return { shape: "circle", c: pondCenter(p.pos, p.facing), r: TRAPS.waterPipe.radius };
    case "oilBarrel":
    case "poisonShroom":
    case "coil":
    case "mine":
    case "vortex":
    case "pit":
    case "rockfall":
    case "bait":
      return { shape: "circle", c: p.pos, r: TRAPS[p.type].radius };
    case "flameTurret":
    case "frostVent":
      return { shape: "cone", o: p.pos, dir: p.facing, r: TRAPS[p.type].radius, half: TRAPS[p.type].coneHalfAngle! };
    case "slime":
      return { shape: "circle", c: p.pos, r: 50 };
    case "spider":
      return { shape: "circle", c: p.pos, r: MONSTERS.spider.engageRange };
    case "ogre":
      return { shape: "circle", c: p.pos, r: MONSTERS.ogre.engageRange };
    default:
      return null;
  }
}

function areaCenter(a: Area): Vec2 {
  if (a.shape === "circle") return a.c;
  return { x: a.o.x + a.dir.x * a.r * 0.55, y: a.o.y + a.dir.y * a.r * 0.55 };
}

/** 두 범위가 실제로 겹치는지 (여유 overlap px 이상) — 부채꼴은 샘플 점으로 근사 */
function areasOverlap(a: Area, b: Area, overlap = 8): boolean {
  const samples = (x: Area): { c: Vec2; r: number }[] => {
    if (x.shape === "circle") return [{ c: x.c, r: x.r }];
    const out: { c: Vec2; r: number }[] = [];
    for (const t of [0.35, 0.65, 0.9]) out.push({ c: { x: x.o.x + x.dir.x * x.r * t, y: x.o.y + x.dir.y * x.r * t }, r: x.r * Math.tan((x.half * Math.PI) / 180) * t * 0.9 });
    return out;
  };
  for (const p of samples(a)) for (const q of samples(b)) if (distance(p.c, q.c) < p.r + q.r - overlap) return true;
  return false;
}

// ───────────────────────── 연계 미리보기 (SPEC §6.1) ─────────────────────────

export interface ComboLink {
  a: number; // uid
  b: number;
  from: Vec2;
  to: Vec2;
  reaction: ReactionId | "hold";
  label: string;
  warn: boolean;
}

export interface Trajectory {
  uid: number;
  from: Vec2;
  to: Vec2;
  end: "wall" | "pit" | "none";
  pitUid?: number;
}

type Tagged = PlacedPiece & { area: Area | null };

const WET: PieceId[] = ["waterPipe", "slime"];
const ELECTRIC: PieceId[] = ["coil"];
const FIRE: PieceId[] = ["flameTurret"];
const OIL: PieceId[] = ["oilBarrel"];
const HOLD: PieceId[] = ["spider", "slime", "ogre"];

/** 밀침·튕김 궤적: 벽/구덩이에서 멈추는 지점 */
export function trajectories(map: MapRuntime, layout: PlacedPiece[]): Trajectory[] {
  const out: Trajectory[] = [];
  const pits = layout.filter((p) => p.type === "pit");
  for (const p of layout) {
    let from: Vec2;
    let dist: number;
    if (p.type === "spring") {
      from = p.pos;
      dist = TRAPS.spring.pushDistance!;
    } else if (p.type === "crusher") {
      // 판 바로 앞(모험가 반경)에서 출발
      from = { x: p.pos.x + p.facing.x * ADVENTURER_RADIUS, y: p.pos.y + p.facing.y * ADVENTURER_RADIUS };
      dist = TRAPS.crusher.pushDistance! + 30; // 통로 가운데를 걷던 적 기준 (대략)
    } else continue;
    const dir = normalize(p.facing);
    // 벽까지
    let wallT = Infinity;
    for (const [a, b] of map.walls) {
      const t = raySegment(from, dir, a, b);
      if (t !== null && t > 2 && t < wallT) wallT = t;
    }
    // 구덩이: 궤적 선분과 구덩이 원
    let pitT = Infinity;
    let pitUid: number | undefined;
    for (const q of pits) {
      const to = { x: from.x + dir.x * dist, y: from.y + dir.y * dist };
      if (distanceToSegment(q.pos, from, to) < TRAPS.pit.radius) {
        const t = (q.pos.x - from.x) * dir.x + (q.pos.y - from.y) * dir.y;
        if (t > 0 && t < pitT) {
          pitT = t;
          pitUid = q.uid;
        }
      }
    }
    const stopWall = wallT - ADVENTURER_RADIUS;
    let end: Trajectory["end"] = "none";
    let len = dist;
    if (pitT < Math.min(dist, stopWall)) {
      end = "pit";
      len = pitT;
    } else if (stopWall < dist) {
      end = "wall";
      len = Math.max(0, stopWall);
    }
    out.push({ uid: p.uid, from, to: { x: from.x + dir.x * len, y: from.y + dir.y * len }, end, pitUid });
  }
  return out;
}

/** 배치 전체의 연계 선. 같은 쌍은 한 번만 */
export function comboLinks(map: MapRuntime, layout: PlacedPiece[]): ComboLink[] {
  const tagged: Tagged[] = layout.map((p) => ({ ...p, area: effectArea(p) }));
  const links: ComboLink[] = [];
  const add = (a: Tagged, b: Tagged, reaction: ComboLink["reaction"], label: string, warn = false) => {
    if (!a.area || !b.area) return;
    links.push({ a: a.uid, b: b.uid, from: areaCenter(a.area), to: areaCenter(b.area), reaction, label, warn });
  };
  for (const a of tagged) {
    for (const b of tagged) {
      if (a.uid === b.uid || !a.area || !b.area) continue;
      // 순서 고정: a 가 세팅 쪽
      if (WET.includes(a.type) && ELECTRIC.includes(b.type) && areasOverlap(a.area, b.area)) add(a, b, "electrocute", "💧⚡ 감전");
      if (OIL.includes(a.type) && FIRE.includes(b.type) && areasOverlap(a.area, b.area)) add(a, b, "ignite", "🛢🔥 발화");
      if (WET.includes(a.type) && FIRE.includes(b.type) && areasOverlap(a.area, b.area, 0)) add(a, b, "evaporate", "⚠ 증발(상쇄)", true);
      // 묶어 두기 → 밀기/폭발: 몬스터가 붙잡은 적을 함정 범위에 둔다
      if (HOLD.includes(a.type) && (b.type === "crusher" || b.type === "spring" || b.type === "mine")) {
        const reach = a.type === "spider" ? MONSTERS.spider.engageRange : MONSTERS[a.type as "slime" | "ogre"].engageRange + 30;
        const target = b.type === "crusher" ? { x: b.pos.x + b.facing.x * 40, y: b.pos.y + b.facing.y * 40 } : b.pos;
        if (distance(a.pos, target) <= reach) add(a, b, "hold", b.type === "mine" ? "✋💣 묶고 폭발" : "✋➜ 묶고 밀기");
      }
      // 금화 미끼로 세워 두기 → 밀기/폭발/방전
      if (a.type === "bait" && (b.type === "crusher" || b.type === "spring" || b.type === "mine" || b.type === "coil")) {
        const target = b.type === "crusher" ? { x: b.pos.x + b.facing.x * 40, y: b.pos.y + b.facing.y * 40 } : b.pos;
        const reach = TRAPS.bait.radius + (b.type === "coil" ? TRAPS.coil.radius - 20 : b.type === "mine" ? TRAPS.mine.radius - 20 : 10);
        if (distance(a.pos, target) <= reach) add(a, b, "hold", b.type === "mine" ? "💰💣 세우고 폭발" : b.type === "coil" ? "💰⚡ 세우고 방전" : "💰➜ 세우고 밀기");
      }
      // 오우거 강타 → 구덩이
      if (a.type === "ogre" && b.type === "pit" && distance(a.pos, b.pos) <= OGRE_SLAM_DISTANCE + MONSTERS.ogre.engageRange) add(a, b, "fall", "👊🕳 낙하");
    }
  }
  // 이동 궤적 → 구덩이
  for (const t of trajectories(map, layout)) {
    if (t.end !== "pit" || t.pitUid === undefined) continue;
    const a = tagged.find((x) => x.uid === t.uid)!;
    links.push({ a: a.uid, b: t.pitUid, from: t.from, to: t.to, reaction: "fall", label: "🕳 낙하", warn: false });
  }
  return links;
}
