/**
 * 경로 그래프: 통로 중심선을 따라가는 진행도(progress) 기반 내비게이션.
 * 격자는 쓰지 않는다 (SPEC §0.4). 화면·배치에 노출되는 것은 연속 좌표뿐.
 */
import {
  add,
  closestPointOnSegment,
  corridorPolygon,
  distance,
  filletPolyline,
  leftNormal,
  normalize,
  pointInPolygon,
  resamplePolyline,
  scale,
  sub,
  type Vec2,
} from "@/lib/geometry";
import type { MapDef, MapRuntime } from "./types";

export function buildMap(def: MapDef): MapRuntime {
  const filleted = filletPolyline(def.path, def.filletRadius);
  const center = resamplePolyline(filleted, 8);
  const cum: number[] = [0];
  for (let i = 1; i < center.length; i++) cum.push(cum[i - 1] + distance(center[i - 1], center[i]));
  const polygon = corridorPolygon(center, def.width);
  const n = center.length;
  const walls: [Vec2, Vec2][] = [];
  // 왼쪽 벽: polygon[0..n-1], 오른쪽 벽: polygon[n..2n-1] (역방향). 입구·출구 끝은 열려 있다.
  for (let i = 0; i < n - 1; i++) walls.push([polygon[i], polygon[i + 1]]);
  for (let i = n; i < 2 * n - 1; i++) walls.push([polygon[i], polygon[i + 1]]);
  return { def, center, cum, totalLength: cum[cum.length - 1], polygon, walls };
}

function segmentIndexAt(map: MapRuntime, s: number): number {
  const { cum } = map;
  if (s <= 0) return 0;
  if (s >= map.totalLength) return cum.length - 2;
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** 진행도 s 의 중심선 위 점 */
export function pointAt(map: MapRuntime, s: number): Vec2 {
  const i = segmentIndexAt(map, s);
  const a = map.center[i];
  const b = map.center[i + 1];
  const segLen = map.cum[i + 1] - map.cum[i];
  const t = segLen === 0 ? 0 : Math.min(1, Math.max(0, (s - map.cum[i]) / segLen));
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** 진행 방향 단위 벡터 */
export function tangentAt(map: MapRuntime, s: number): Vec2 {
  const i = segmentIndexAt(map, s);
  return normalize(sub(map.center[i + 1], map.center[i]));
}

/** 진행 방향 왼쪽 법선 (화면 좌표계, 오른쪽으로 진행하면 위쪽) */
export function normalAt(map: MapRuntime, s: number): Vec2 {
  return leftNormal(tangentAt(map, s));
}

/** 점을 중심선에 투영: 진행도와 법선 방향 오프셋 */
export function project(map: MapRuntime, p: Vec2): { s: number; offset: number } {
  let best = Infinity;
  let bestS = 0;
  let bestOffset = 0;
  for (let i = 0; i < map.center.length - 1; i++) {
    const a = map.center[i];
    const b = map.center[i + 1];
    const q = closestPointOnSegment(p, a, b);
    const d = distance(p, q);
    if (d < best) {
      best = d;
      bestS = map.cum[i] + distance(a, q);
      const n = leftNormal(normalize(sub(b, a)));
      bestOffset = (p.x - q.x) * n.x + (p.y - q.y) * n.y;
    }
  }
  return { s: bestS, offset: bestOffset };
}

/** 진행도 s, 법선 오프셋 위치 (FLOOR 배치 도우미) */
export function floorPoint(map: MapRuntime, s: number, offset = 0): Vec2 {
  return add(pointAt(map, s), scale(normalAt(map, s), offset));
}

/** 벽 위 앵커와 통로 안쪽 방향 (WALL 배치 도우미). side: left = 진행 방향 왼쪽 벽 */
export function wallAnchor(map: MapRuntime, s: number, side: "left" | "right"): { pos: Vec2; facing: Vec2 } {
  const n = normalAt(map, s);
  const sign = side === "left" ? 1 : -1;
  const pos = add(pointAt(map, s), scale(n, (sign * map.def.width) / 2));
  return { pos, facing: scale(n, -sign) };
}

export function insideCorridor(map: MapRuntime, p: Vec2): boolean {
  return pointInPolygon(p, map.polygon);
}

/** 가장 가까운 벽까지 거리와 그 점 */
export function nearestWall(map: MapRuntime, p: Vec2): { dist: number; point: Vec2 } {
  let best = Infinity;
  let point = p;
  for (const [a, b] of map.walls) {
    const q = closestPointOnSegment(p, a, b);
    const d = distance(p, q);
    if (d < best) {
      best = d;
      point = q;
    }
  }
  return { dist: best, point };
}
