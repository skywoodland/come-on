/**
 * 강제 이동 물리: 밀침 · 튕김 · 끌어당김 · 구덩이 낙하 · 벽꿍 · 볼링 (SPEC §4.1, §4.2 #7~9).
 * 강제 이동은 작은 하위 스텝(≤4px)으로 쪼개 충돌을 놓치지 않는다. 순회 순서는 id 순이라 결정적이다.
 */
import { distance, type Vec2 } from "@/lib/geometry";
import { TUNING } from "@/game/data/reactions";
import { floorPoint, nearestWall, project } from "./nav";
import { reactBowling, reactFall, reactWallSlam } from "./reactions";
import type { Adventurer, ForcedMove, Terrain, World } from "./types";

const SUBSTEP = 4;

/** 밀침·튕김 시작. 대상의 밀침 배율(중갑·보스)을 적용한다 */
export function startForced(
  a: Adventurer,
  dir: Vec2,
  dist: number,
  kind: ForcedMove["kind"],
  speed = kind === "push" ? TUNING.pushSpeed : TUNING.flingSpeed,
  alreadyHit: number[] = [],
): boolean {
  if (!a.alive || a.leaked) return false;
  const d = dist * a.pushScale;
  if (d <= 0.5) return false;
  const l = Math.hypot(dir.x, dir.y) || 1;
  a.forced = { dir: { x: dir.x / l, y: dir.y / l }, remaining: d, speed, kind, hit: [...alreadyHit] };
  a.pull = null;
  a.engagedWith = null;
  return true;
}

function pitAt(world: World, p: Vec2): Terrain | undefined {
  return world.terrain.find((t) => t.kind === "pit" && distance(t.pos, p) < t.radius);
}

/** 강제 이동 1틱 */
export function stepForced(world: World, a: Adventurer, dt: number): void {
  const f = a.forced;
  if (!f) return;
  let budget = Math.min(f.remaining, f.speed * dt);
  const source = f.kind === "push" ? "밀침" : f.kind === "fling" ? "튕김" : "볼링";
  while (budget > 1e-6 && a.forced === f && a.alive) {
    const step = Math.min(SUBSTEP, budget);
    const next = { x: a.pos.x + f.dir.x * step, y: a.pos.y + f.dir.y * step };

    // 벽꿍: 다음 위치가 벽에 닿으면 멈추고 남은 거리로 피해
    const wall = nearestWall(world.map, next);
    const towardWall = (wall.point.x - a.pos.x) * f.dir.x + (wall.point.y - a.pos.y) * f.dir.y > 0;
    if (wall.dist < a.radius && towardWall) {
      const remaining = f.remaining;
      a.forced = null;
      reactWallSlam(world, a, remaining, source);
      return;
    }
    a.pos = next;
    f.remaining -= step;
    budget -= step;

    // 낙하: 강제 이동 중 구덩이 진입 (중심이 구덩이 안)
    const pit = pitAt(world, a.pos);
    if (pit) {
      reactFall(world, a, pit, source);
      return;
    }

    // 볼링: 다른 모험가와 충돌
    for (const o of world.adventurers) {
      if (o === a || !o.alive || o.leaked || f.hit.includes(o.id)) continue;
      if (distance(o.pos, a.pos) >= a.radius + o.radius) continue;
      f.hit.push(o.id);
      const remaining = f.remaining;
      reactBowling(world, a, o, remaining, source);
      if (o.alive) startForced(o, f.dir, remaining * TUNING.bowling.transfer, "bowled", TUNING.flingSpeed, [a.id, ...f.hit]);
      f.remaining = remaining * TUNING.bowling.keep;
      budget = Math.min(budget, f.remaining);
      if (!a.alive) return;
    }
  }
  if (a.forced === f && f.remaining <= 1e-6) a.forced = null;
}

/** 끌어당김(소용돌이) 1틱. 끌려가는 것도 강제 이동이라 구덩이에 빠질 수 있다 */
export function stepPull(world: World, a: Adventurer, dt: number): void {
  const p = a.pull;
  if (!p) return;
  const d = distance(a.pos, p.center);
  if (d < 6) return;
  const step = Math.min(d - 4, p.speed * dt);
  a.pos = { x: a.pos.x + ((p.center.x - a.pos.x) / d) * step, y: a.pos.y + ((p.center.y - a.pos.y) / d) * step };
  const pit = pitAt(world, a.pos);
  if (pit) reactFall(world, a, pit, "끌어당김");
}

/** 걷기 중 겹침 해소 (강제 이동 중인 개체는 제외 — 볼링 판정을 방해하지 않게) */
export function separate(world: World): void {
  const list = world.adventurers.filter((a) => a.alive && !a.leaked && !a.forced);
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i];
      const b = list[j];
      const min = (a.radius + b.radius) * 0.9;
      const dx = b.pos.x - a.pos.x;
      const dy = b.pos.y - a.pos.y;
      const d = Math.hypot(dx, dy);
      if (d >= min) continue;
      const nx = d > 1e-6 ? dx / d : 1;
      const ny = d > 1e-6 ? dy / d : 0;
      const push = (min - d) / 2;
      a.pos = { x: a.pos.x - nx * push, y: a.pos.y - ny * push };
      b.pos = { x: b.pos.x + nx * push, y: b.pos.y + ny * push };
    }
  }
}

/** 통로 밖으로 나가지 않게 법선 오프셋을 잘라 낸다 */
export function keepInside(world: World, a: Adventurer): void {
  // 다른 경로 통로 안이면 그대로 둔다 (갈림길 근처에서 밀려난 경우)
  const own = project(world.map, a.pos, a.route);
  const limit = world.map.def.width / 2 - a.radius;
  if (Math.abs(own.offset) <= limit) return;
  const near = project(world.map, a.pos);
  if (near.route !== a.route && Math.abs(near.offset) <= limit) return;
  a.pos = floorPoint(world.map, own.s, Math.sign(own.offset) * limit, a.route);
}
