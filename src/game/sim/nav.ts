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
import type { MapDef, MapRuntime, RouteRuntime } from "./types";

function buildRoute(name: string, path: Vec2[], def: MapDef): RouteRuntime {
  const filleted = filletPolyline(path, def.filletRadius);
  const center = resamplePolyline(filleted, 8);
  const cum: number[] = [0];
  for (let i = 1; i < center.length; i++) cum.push(cum[i - 1] + distance(center[i - 1], center[i]));
  return { name, center, cum, totalLength: cum[cum.length - 1], polygon: corridorPolygon(center, def.width), forkS: -1, mergeS: -1 };
}

/** 경로 위 점 p 를 경로 r 에 투영 */
function projectRoute(r: RouteRuntime, p: Vec2): { s: number; offset: number; dist: number } {
  let best = Infinity;
  let bestS = 0;
  let bestOffset = 0;
  for (let i = 0; i < r.center.length - 1; i++) {
    const a = r.center[i];
    const b = r.center[i + 1];
    const q = closestPointOnSegment(p, a, b);
    const d = distance(p, q);
    if (d < best) {
      best = d;
      bestS = r.cum[i] + distance(a, q);
      const n = leftNormal(normalize(sub(b, a)));
      bestOffset = (p.x - q.x) * n.x + (p.y - q.y) * n.y;
    }
  }
  return { s: bestS, offset: bestOffset, dist: best };
}

export function buildMap(def: MapDef): MapRuntime {
  const routes = [buildRoute(def.mainName ?? "기본 길", def.path, def), ...(def.branches ?? []).map((b) => buildRoute(b.name, b.path, def))];
  const half = def.width / 2;
  // 갈래가 경로 0에서 떨어지는/다시 붙는 진행도
  for (let r = 1; r < routes.length; r++) {
    const route = routes[r];
    let fork = -1;
    let merge = -1;
    for (let i = 0; i < route.center.length; i++) {
      const off = projectRoute(routes[0], route.center[i]).dist > 2;
      if (off && fork < 0) fork = route.cum[i];
      if (off) merge = route.cum[i];
    }
    route.forkS = fork;
    route.mergeS = merge;
  }
  // 벽: 각 경로의 좌·우 벽 중 다른 경로 통로 안쪽에 들어간 선분을 뺀다 (= 합집합의 경계). 입구·출구 끝은 열려 있다
  const walls: [Vec2, Vec2][] = [];
  const seen = new Set<string>();
  routes.forEach((route, ri) => {
    const poly = route.polygon;
    const n = route.center.length;
    const segs: [Vec2, Vec2][] = [];
    for (let i = 0; i < n - 1; i++) segs.push([poly[i], poly[i + 1]]);
    for (let i = n; i < 2 * n - 1; i++) segs.push([poly[i], poly[i + 1]]);
    for (const [a, b] of segs) {
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const covered = routes.some((o, oi) => {
        if (oi === ri) return false;
        const pr = projectRoute(o, mid);
        return pr.dist < half - 1 && pr.s > 1 && pr.s < o.totalLength - 1;
      });
      if (covered) continue;
      const key = [a, b].map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).sort().join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      walls.push([a, b]);
    }
  });
  const r0 = routes[0];
  return { def, routes, center: r0.center, cum: r0.cum, totalLength: r0.totalLength, polygon: r0.polygon, walls };
}

function segmentIndexAt(route: RouteRuntime, s: number): number {
  const { cum } = route;
  if (s <= 0) return 0;
  if (s >= route.totalLength) return cum.length - 2;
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
export function pointAt(map: MapRuntime, s: number, route = 0): Vec2 {
  const r = map.routes[route] ?? map.routes[0];
  const i = segmentIndexAt(r, s);
  const a = r.center[i];
  const b = r.center[i + 1];
  const segLen = r.cum[i + 1] - r.cum[i];
  const t = segLen === 0 ? 0 : Math.min(1, Math.max(0, (s - r.cum[i]) / segLen));
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/** 진행 방향 단위 벡터 */
export function tangentAt(map: MapRuntime, s: number, route = 0): Vec2 {
  const r = map.routes[route] ?? map.routes[0];
  const i = segmentIndexAt(r, s);
  return normalize(sub(r.center[i + 1], r.center[i]));
}

/** 경로 길이 */
export function routeLength(map: MapRuntime, route = 0): number {
  return (map.routes[route] ?? map.routes[0]).totalLength;
}

/** 진행 방향 왼쪽 법선 (화면 좌표계, 오른쪽으로 진행하면 위쪽) */
export function normalAt(map: MapRuntime, s: number, route = 0): Vec2 {
  return leftNormal(tangentAt(map, s, route));
}

/**
 * 점을 중심선에 투영: 진행도와 법선 방향 오프셋.
 * route 를 주면 그 경로에, 안 주면 가장 가까운 경로에 투영한다 (동점이면 번호가 작은 경로).
 */
export function project(map: MapRuntime, p: Vec2, route?: number): { s: number; offset: number; route: number } {
  if (route !== undefined) {
    const pr = projectRoute(map.routes[route] ?? map.routes[0], p);
    return { s: pr.s, offset: pr.offset, route };
  }
  let best = { s: 0, offset: 0, dist: Infinity };
  let bestR = 0;
  map.routes.forEach((r, i) => {
    const pr = projectRoute(r, p);
    if (pr.dist < best.dist - 1e-6) {
      best = pr;
      bestR = i;
    }
  });
  return { s: best.s, offset: best.offset, route: bestR };
}

/** 점이 경로 r 에만 있는(다른 경로 통로 밖인) 갈래 구간인가 */
export function exclusiveRoute(map: MapRuntime, p: Vec2): number | null {
  const lim = map.def.width / 2 + 4;
  const inside = map.routes.map((r) => {
    const pr = projectRoute(r, p);
    return pr.dist <= lim && pr.s > 1 && pr.s < r.totalLength - 1;
  });
  const n = inside.filter(Boolean).length;
  return n === 1 ? inside.indexOf(true) : null;
}

/** 진행도 s, 법선 오프셋 위치 (FLOOR 배치 도우미) */
export function floorPoint(map: MapRuntime, s: number, offset = 0, route = 0): Vec2 {
  return add(pointAt(map, s, route), scale(normalAt(map, s, route), offset));
}

/** 벽 위 앵커와 통로 안쪽 방향 (WALL 배치 도우미). side: left = 진행 방향 왼쪽 벽 */
export function wallAnchor(map: MapRuntime, s: number, side: "left" | "right", route = 0): { pos: Vec2; facing: Vec2 } {
  const n = normalAt(map, s, route);
  const sign = side === "left" ? 1 : -1;
  const pos = add(pointAt(map, s, route), scale(n, (sign * map.def.width) / 2));
  return { pos, facing: scale(n, -sign) };
}

export function insideCorridor(map: MapRuntime, p: Vec2): boolean {
  return map.routes.some((r) => pointInPolygon(p, r.polygon));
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
