/**
 * 2D 기하 유틸 — 맵 생성/검증과 이후 배치·전투 엔진이 공용으로 사용
 */

export type Vec2 = { x: number; y: number };
export type Polygon = Vec2[];

export const vec = (x: number, y: number): Vec2 => ({ x, y });
export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec2, s: number): Vec2 => ({ x: a.x * s, y: a.y * s });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const length = (a: Vec2): number => Math.hypot(a.x, a.y);
export const distance = (a: Vec2, b: Vec2): number => Math.hypot(a.x - b.x, a.y - b.y);
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

export function normalize(a: Vec2): Vec2 {
  const l = length(a);
  return l === 0 ? { x: 0, y: 0 } : { x: a.x / l, y: a.y / l };
}

/** 화면 좌표계(y 아래) 기준 진행 방향의 왼쪽 법선 */
export const leftNormal = (dir: Vec2): Vec2 => ({ x: dir.y, y: -dir.x });

/** 선분 위 최근접점 */
export function closestPointOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const ab = sub(b, a);
  const len2 = dot(ab, ab);
  if (len2 === 0) return a;
  const t = Math.min(1, Math.max(0, dot(sub(p, a), ab) / len2));
  return lerp(a, b, t);
}

export function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  return distance(p, closestPointOnSegment(p, a, b));
}

/** even-odd 규칙 점-다각형 포함 판정 */
export function pointInPolygon(p: Vec2, poly: Polygon): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** 선분 교차 (끝점 접촉 제외한 진교차) */
export function segmentsIntersect(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const d1 = cross(sub(b, a), sub(c, a));
  const d2 = cross(sub(b, a), sub(d, a));
  const d3 = cross(sub(d, c), sub(a, c));
  const d4 = cross(sub(d, c), sub(b, c));
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/** 광선(origin + t*dir, t ≥ 0)과 선분의 교차 t. 없으면 null. dir 은 단위 벡터일 필요 없음 */
export function raySegment(origin: Vec2, dir: Vec2, a: Vec2, b: Vec2): number | null {
  const ab = sub(b, a);
  const denom = cross(dir, ab);
  if (Math.abs(denom) < 1e-12) return null;
  const ao = sub(a, origin);
  const t = cross(ao, ab) / denom;
  const u = cross(ao, dir) / denom;
  if (t < 0 || u < 0 || u > 1) return null;
  return t;
}

/** 다각형 자기 교차 여부 (인접하지 않은 변끼리) */
export function isSimplePolygon(poly: Polygon): boolean {
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsIntersect(a, b, poly[j], poly[(j + 1) % n])) return false;
    }
  }
  return true;
}

/**
 * 꺾인 선의 각 내부 꼭짓점을 반경 radius 의 원호로 둥글린 조밀한 중심선을 만든다.
 * 곡률 반경이 radius 로 보장되므로 radius ≥ 통로 폭/2 이면 안쪽 벽이 자기 교차하지 않는다.
 */
export function filletPolyline(points: Vec2[], radius: number, arcStep = 6): Vec2[] {
  if (points.length < 3) return points.map((p) => ({ ...p }));
  const n = points.length;
  const turns: number[] = new Array(n).fill(0);
  const tangents: number[] = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    const d1 = normalize(sub(points[i], points[i - 1]));
    const d2 = normalize(sub(points[i + 1], points[i]));
    turns[i] = Math.atan2(cross(d1, d2), dot(d1, d2));
    tangents[i] = radius * Math.tan(Math.abs(turns[i]) / 2);
  }
  // 각 변은 양 끝 원호의 접선 길이 합을 수용해야 한다
  for (let i = 0; i < n - 1; i++) {
    const need = tangents[i] + tangents[i + 1];
    const have = distance(points[i], points[i + 1]);
    if (need > have + 1e-6) {
      throw new Error(
        `fillet radius ${radius} too large on edge (${points[i].x},${points[i].y})→(${points[i + 1].x},${points[i + 1].y}): needs ${need.toFixed(1)} > ${have.toFixed(1)}`,
      );
    }
  }
  const out: Vec2[] = [{ ...points[0] }];
  for (let i = 1; i < n - 1; i++) {
    const prev = points[i - 1];
    const cur = points[i];
    const next = points[i + 1];
    const d1 = normalize(sub(cur, prev));
    const d2 = normalize(sub(next, cur));
    const turn = turns[i];
    if (Math.abs(turn) < 1e-6) {
      out.push({ ...cur });
      continue;
    }
    const tangentLen = tangents[i];
    const start = sub(cur, scale(d1, tangentLen));
    // 회전 방향 쪽 법선으로 원 중심
    const perp = { x: -d1.y, y: d1.x };
    const side = dot(perp, d2) >= 0 ? perp : scale(perp, -1);
    const center = add(start, scale(side, radius));
    const a0 = Math.atan2(start.y - center.y, start.x - center.x);
    const steps = Math.max(2, Math.ceil((Math.abs(turn) * radius) / arcStep));
    for (let s = 0; s <= steps; s++) {
      const a = a0 + (turn * s) / steps;
      out.push({ x: center.x + Math.cos(a) * radius, y: center.y + Math.sin(a) * radius });
    }
  }
  out.push({ ...points[points.length - 1] });
  // 중복점 제거
  return out.filter((p, i) => i === 0 || distance(p, out[i - 1]) > 1e-6);
}

/** 중심선을 ±width/2 로 마이터 오프셋해 통로 다각형을 만든다. [왼쪽 정방향..., 오른쪽 역방향...] */
export function corridorPolygon(center: Vec2[], width: number): Polygon {
  const half = width / 2;
  const left: Vec2[] = [];
  const right: Vec2[] = [];
  for (let i = 0; i < center.length; i++) {
    const dPrev = i > 0 ? normalize(sub(center[i], center[i - 1])) : null;
    const dNext = i < center.length - 1 ? normalize(sub(center[i + 1], center[i])) : null;
    const nPrev = dPrev ? leftNormal(dPrev) : null;
    const nNext = dNext ? leftNormal(dNext) : null;
    let offset: Vec2;
    if (nPrev && nNext) {
      const bis = normalize(add(nPrev, nNext));
      const cosHalf = dot(bis, nNext);
      offset = scale(bis, half / Math.max(cosHalf, 0.2));
    } else {
      offset = scale((nPrev ?? nNext)!, half);
    }
    left.push(add(center[i], offset));
    right.push(sub(center[i], offset));
  }
  return [...left, ...right.reverse()];
}

/** 꺾인 선을 일정 간격으로 재샘플 */
export function resamplePolyline(points: Vec2[], step: number): Vec2[] {
  const out: Vec2[] = [{ ...points[0] }];
  let carry = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const segLen = distance(a, b);
    let t = step - carry;
    while (t <= segLen) {
      out.push(lerp(a, b, t / segLen));
      t += step;
    }
    carry = segLen - (t - step);
  }
  const last = points[points.length - 1];
  if (distance(out[out.length - 1], last) > 1e-6) out.push({ ...last });
  return out;
}

export const round1 = (p: Vec2): Vec2 => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 });
