/**
 * 고정 30Hz 틱. step(world) 한 번 = 1/30초. 렌더는 world 를 읽기만 한다.
 *
 * 한 틱의 순서 (바꾸면 리플레이·레시피 결과가 달라지므로 신중히):
 *  1. 시간·연쇄 타이머   2. 함정   3. 지형 → 상태   4. 몬스터
 *  5. 모험가 (강제 이동 / 끌어당김 / 걷기)   6. 겹침 해소·통로 안 유지·진행도
 *  7. 상태 지속 피해·감소   8. 지형 수명
 */
import { distance, distanceToSegment, type Vec2 } from "@/lib/geometry";
import { TRAPS } from "@/game/data/traps";
import { TUNING } from "@/game/data/reactions";
import { stepAdventurer, stepMonster, updateProgress } from "./ai";
import { keepInside, separate, startForced, stepForced, stepPull } from "./physics";
import { applyStatus, crowdExplosion, dealDamage, hasStatus, igniteOverlapping } from "./reactions";
import { addTerrain, DT, emit } from "./world";
import type { Adventurer, StatusKind, Trap, TrapId, World } from "./types";
import { DISABLE_STATUSES } from "./types";
import { COMMANDER } from "@/game/data/units";
import { WATER_LORD } from "@/game/data/owners";

export function inCone(origin: Vec2, facing: Vec2, range: number, halfAngleDeg: number, p: Vec2, pad = 0): boolean {
  const dx = p.x - origin.x;
  const dy = p.y - origin.y;
  const d = Math.hypot(dx, dy);
  if (d > range + pad) return false;
  if (d <= pad) return true;
  return (dx * facing.x + dy * facing.y) / d >= Math.cos((halfAngleDeg * Math.PI) / 180);
}

/** 원(지형)이 부채꼴과 겹치는지: 중심이 부채꼴 안이거나, 부채꼴 가장자리 선분이 원에 닿음 */
export function circleTouchesCone(origin: Vec2, facing: Vec2, range: number, halfAngleDeg: number, c: Vec2, r: number): boolean {
  if (distance(origin, c) > range + r) return false;
  if (inCone(origin, facing, range, halfAngleDeg, c)) return true;
  const h = (halfAngleDeg * Math.PI) / 180;
  for (const sgn of [1, -1]) {
    const cos = Math.cos(h * sgn);
    const sin = Math.sin(h * sgn);
    const edge = { x: origin.x + (facing.x * cos - facing.y * sin) * range, y: origin.y + (facing.x * sin + facing.y * cos) * range };
    if (distanceToSegment(c, origin, edge) <= r) return true;
  }
  return false;
}

/** 급수관 웅덩이 중심: 벽에서 앞쪽으로 */
export function pipePondCenter(trap: Trap): Vec2 {
  const r = TRAPS.waterPipe.radius;
  return { x: trap.pos.x + trap.facing.x * r * 0.85, y: trap.pos.y + trap.facing.y * r * 0.85 };
}

function live(world: World): Adventurer[] {
  return world.adventurers.filter((a) => a.alive && !a.leaked);
}

function fired(world: World, trap: Trap, note?: string) {
  emit(world, { t: world.tick, type: "trap", trap: trap.id, trapType: trap.type, note });
}

function stepTrap(world: World, trap: Trap, dt: number): void {
  const def = TRAPS[trap.type];
  trap.cooldown = Math.max(0, trap.cooldown - dt);
  trap.active = Math.max(0, trap.active - dt);
  if (trap.disarmed) return;
  const advs = live(world);
  const ready = trap.cooldown <= 0;
  // 수동 함정은 플레이어 입력(fireTrap)으로만 발동 (SPEC §6.2). world.manual=false 면 예전처럼 자동
  const manual = world.manual && MANUAL_TRAPS.includes(trap.type);

  switch (trap.type) {
    case "waterPipe": {
      const c = pipePondCenter(trap);
      if (ready && advs.some((a) => distance(a.pos, c) <= def.triggerRadius)) {
        addTerrain(world, "water", c, def.radius, def.duration!, trap.id);
        trap.cooldown = def.cooldown;
        fired(world, trap);
      }
      break;
    }
    case "oilBarrel":
    case "poisonShroom": {
      if (ready && advs.some((a) => !a.forced && distance(a.pos, trap.pos) <= def.triggerRadius + a.radius)) {
        addTerrain(world, trap.type === "oilBarrel" ? "oil" : "poisonCloud", trap.pos, def.radius, def.duration!, trap.id);
        trap.cooldown = def.cooldown;
        fired(world, trap);
      }
      break;
    }
    case "frostVent": {
      const inside = advs.filter((a) => inCone(trap.pos, trap.facing, def.radius, def.coneHalfAngle!, a.pos, a.radius));
      if (ready && inside.length > 0) {
        trap.active = def.duration!;
        trap.cooldown = def.cooldown;
        fired(world, trap);
      }
      if (trap.active > 0) for (const a of inside) applyStatus(world, a, "cold", TUNING.status.cold, "냉기 분사구");
      break;
    }
    case "crusher": {
      if (!ready || manual) break;
      // 판 정면 띠: 가운데(triggerRadius)에 들어오면 발동, 판 폭(radius) 안 전원을 민다
      if (!advs.some((a) => !a.forced && crusherStrip(world, trap, a, def.triggerRadius))) break;
      fireCrusher(world, trap);
      break;
    }
    case "spring": {
      if (!ready || manual) break;
      const a = advs.find((x) => !x.forced && distance(x.pos, trap.pos) <= def.triggerRadius + x.radius);
      if (!a) break;
      trap.cooldown = def.cooldown;
      fired(world, trap);
      startForced(a, trap.facing, def.pushDistance!, "fling");
      break;
    }
    case "vortex": {
      const inside = advs.filter((a) => distance(a.pos, trap.pos) <= def.radius);
      if (ready && inside.length > 0) {
        trap.active = def.duration!;
        trap.cooldown = def.cooldown;
        fired(world, trap, `${inside.length}명`);
      }
      if (trap.active > 0) {
        for (const a of inside) if (!a.forced && !hasStatus(a, "frozen")) a.pull = { center: trap.pos, speed: TUNING.pullSpeed };
      }
      break;
    }
    case "coil": {
      if (!ready || manual) break;
      if (!advs.some((a) => distance(a.pos, trap.pos) <= def.radius)) break;
      fireCoil(world, trap);
      break;
    }
    case "flameTurret": {
      const inside = advs.filter((a) => inCone(trap.pos, trap.facing, def.radius, def.coneHalfAngle!, a.pos, a.radius));
      if (inside.length === 0) {
        trap.active = 0;
        break;
      }
      if (trap.active <= 0) fired(world, trap);
      trap.active = dt * 2;
      for (const a of inside) dealDamage(world, a, def.damage! * dt, "fire", "화염 포탑", { silent: true });
      // 불길에 닿은 가연성 지형 점화
      for (const t of world.terrain) {
        if (t.remaining <= 0 || (t.kind !== "oil" && t.kind !== "poisonCloud")) continue;
        if (circleTouchesCone(trap.pos, trap.facing, def.radius, def.coneHalfAngle!, t.pos, t.radius)) {
          igniteOverlapping(world, t.pos, 0, "화염 포탑");
        }
      }
      break;
    }
    case "mine": {
      if (trap.spent) break;
      if (trap.fuse < 0) {
        if (!manual && advs.some((a) => distance(a.pos, trap.pos) <= def.triggerRadius + a.radius)) {
          trap.fuse = def.fuse!;
          fired(world, trap, "신관 작동");
        }
        break;
      }
      trap.fuse -= dt;
      if (trap.fuse <= 0) {
        trap.spent = true;
        const { hits, bonus } = crowdExplosion(world, trap.pos, def.radius, def.damage!, "impact", "지뢰");
        fired(world, trap, `폭발 ${hits}명 +${Math.round(bonus * 100)}%`);
      }
      break;
    }
    case "rockfall": {
      if (trap.fuse < 0) {
        if (ready && !manual && advs.some((a) => distance(a.pos, trap.pos) <= def.triggerRadius)) {
          trap.fuse = def.fuse!;
          trap.cooldown = def.cooldown;
          fired(world, trap, "예고");
        }
        break;
      }
      trap.fuse -= dt;
      if (trap.fuse <= 0) {
        trap.fuse = -1;
        for (const a of live(world)) {
          if (distance(a.pos, trap.pos) <= def.radius + a.radius) dealDamage(world, a, def.damage!, "impact", "낙석", { strike: true });
        }
      }
      break;
    }
    case "bait": {
      // 금화 미끼: 처음 닿은 모험가가 줍기 시작 → 반경 안 전원 1.5초 멈춤 (웨이브당 1회)
      if (!trap.spent) {
        if (!advs.some((a) => !a.forced && distance(a.pos, trap.pos) <= def.triggerRadius + a.radius)) break;
        trap.spent = true;
        trap.active = def.duration!;
        fired(world, trap, "줍기");
      }
      if (trap.active > 0) {
        for (const a of advs) if (!a.forced && distance(a.pos, trap.pos) <= def.radius) a.loot = Math.max(a.loot, dt * 2);
      }
      break;
    }
    case "pit":
      break;
  }
}

function applyTerrain(world: World): void {
  for (const t of world.terrain) {
    if (t.remaining <= 0) continue;
    const status: StatusKind | null = t.kind === "water" ? "wet" : t.kind === "oil" ? "oil" : t.kind === "poisonCloud" ? "poison" : null;
    if (!status) continue;
    const label = t.kind === "water" ? "물웅덩이" : t.kind === "oil" ? "기름 장판" : "독구름";
    for (const a of live(world)) {
      if (distance(a.pos, t.pos) <= t.radius) applyStatus(world, a, status, TUNING.status[status as "wet" | "oil" | "poison"], label);
    }
  }
}

function tickStatuses(world: World, dt: number): void {
  for (const a of live(world)) {
    if (hasStatus(a, "poison")) dealDamage(world, a, TUNING.poisonDps * dt, "poison", "독", { silent: true, raw: true });
    if (hasStatus(a, "burn")) dealDamage(world, a, TUNING.burnDps * dt, "fire", "화상", { silent: true, raw: true });
    for (const k of Object.keys(a.status) as StatusKind[]) {
      // 기사단장: 정지 지속 2배 (절반 속도로 감소)
      const decay = a.isBoss && DISABLE_STATUSES.includes(k) ? dt / COMMANDER.stopScale : dt;
      const v = (a.status[k] ?? 0) - decay;
      if (v <= 0) delete a.status[k];
      else a.status[k] = v;
    }
  }
}

// ───────────────────────── 직접 발동 (SPEC §6.2) ─────────────────────────

/** 수동으로 발동하는 함정 (터뜨리는 함정). 세팅 함정은 항상 자동 */
export const MANUAL_TRAPS: readonly TrapId[] = ["crusher", "spring", "coil", "mine", "rockfall"];
/** 수동 스프링은 발판 위 판정을 조금 넉넉하게 (타이밍 여유) */
const MANUAL_SPRING_REACH = 24;

function crusherStrip(world: World, trap: Trap, a: Adventurer, half: number): boolean {
  const along = { x: -trap.facing.y, y: trap.facing.x };
  const rx = a.pos.x - trap.pos.x;
  const ry = a.pos.y - trap.pos.y;
  const al = Math.abs(rx * along.x + ry * along.y);
  const depth = rx * trap.facing.x + ry * trap.facing.y;
  return al <= half && depth >= 0 && depth <= world.map.def.width;
}

function fireCrusher(world: World, trap: Trap): void {
  const def = TRAPS.crusher;
  const strip = live(world).filter((a) => !a.forced && crusherStrip(world, trap, a, def.radius));
  trap.cooldown = def.cooldown;
  fired(world, trap, `${strip.length}명`);
  // 함께 밀리는 적끼리는 볼링으로 치지 않는다
  const batch = strip.map((a) => a.id);
  for (const a of strip) {
    dealDamage(world, a, def.damage!, "impact", "압착 벽");
    if (a.alive) startForced(a, trap.facing, def.pushDistance!, "push", undefined, batch);
  }
}

function coilTarget(world: World, trap: Trap): Adventurer | undefined {
  const inRange = live(world).filter((a) => distance(a.pos, trap.pos) <= TRAPS.coil.radius);
  if (inRange.length === 0) return undefined;
  // 젖은 적 우선, 그다음 가장 가까운 적 (결정적: 같은 거리면 id 순)
  const wet = inRange.filter((a) => hasStatus(a, "wet"));
  const pool = wet.length > 0 ? wet : inRange;
  let target = pool[0];
  for (const a of pool) if (distance(a.pos, trap.pos) < distance(target.pos, trap.pos)) target = a;
  return target;
}

function fireCoil(world: World, trap: Trap): void {
  const target = coilTarget(world, trap);
  trap.cooldown = TRAPS.coil.cooldown;
  fired(world, trap, target ? undefined : "헛방");
  if (target) dealDamage(world, target, TRAPS.coil.damage!, "electric", "전기 코일");
}

function springTarget(world: World, trap: Trap): Adventurer | undefined {
  let best: Adventurer | undefined;
  let bestD = MANUAL_SPRING_REACH;
  for (const a of live(world)) {
    if (a.forced) continue;
    const d = distance(a.pos, trap.pos) - a.radius;
    if (d <= bestD) {
      best = a;
      bestD = d;
    }
  }
  return best;
}

/** 지금 누르면 몇 명이 맞는지 (버튼 강조용). 0 = 헛방 */
export function manualHits(world: World, trap: Trap): number {
  if (trap.disarmed || trap.spent) return 0;
  const advs = live(world);
  switch (trap.type) {
    case "crusher":
      return advs.filter((a) => !a.forced && crusherStrip(world, trap, a, TRAPS.crusher.radius)).length;
    case "spring":
      return springTarget(world, trap) ? 1 : 0;
    case "coil":
      return coilTarget(world, trap) ? 1 + advs.filter((a) => hasStatus(a, "wet") && distance(a.pos, trap.pos) <= TRAPS.coil.radius + 60).length : 0;
    case "mine":
      return advs.filter((a) => distance(a.pos, trap.pos) <= TRAPS.mine.radius + a.radius).length;
    case "rockfall":
      return advs.filter((a) => distance(a.pos, trap.pos) <= TRAPS.rockfall.radius + a.radius + 20).length;
    default:
      return 0;
  }
}

/** 발동할 수 있는 상태인지 (쿨다운·1회용·해체·낙석 예고 중) */
export function manualReady(trap: Trap): boolean {
  if (trap.disarmed || trap.spent) return false;
  if (trap.type === "mine") return trap.fuse < 0;
  if (trap.type === "rockfall") return trap.fuse < 0 && trap.cooldown <= 0;
  return trap.cooldown <= 0;
}

/** 플레이어가 수동 함정을 발동. 발동했으면 true */
export function fireTrap(world: World, trapId: number): boolean {
  const trap = world.traps.find((t) => t.id === trapId);
  if (!trap || !MANUAL_TRAPS.includes(trap.type) || !manualReady(trap)) return false;
  switch (trap.type) {
    case "crusher":
      fireCrusher(world, trap);
      return true;
    case "spring": {
      const a = springTarget(world, trap);
      trap.cooldown = TRAPS.spring.cooldown;
      fired(world, trap, a ? undefined : "헛방");
      if (a) startForced(a, trap.facing, TRAPS.spring.pushDistance!, "fling");
      return true;
    }
    case "coil":
      fireCoil(world, trap);
      return true;
    case "mine": {
      // 원격 기폭: 신관 없이 즉시 폭발
      trap.spent = true;
      const { hits, bonus } = crowdExplosion(world, trap.pos, TRAPS.mine.radius, TRAPS.mine.damage!, "impact", "지뢰");
      fired(world, trap, `폭발 ${hits}명 +${Math.round(bonus * 100)}%`);
      return true;
    }
    case "rockfall":
      trap.fuse = TRAPS.rockfall.fuse!;
      trap.cooldown = TRAPS.rockfall.cooldown;
      fired(world, trap, "예고");
      return true;
    default:
      return false;
  }
}

/** 1틱 진행 */
export function step(world: World): void {
  const dt = DT;
  world.tick++;
  world.time = world.tick * dt;

  world.powerCooldown = Math.max(0, world.powerCooldown - dt);

  if (world.chain.timer > 0) {
    world.chain.timer = Math.max(0, world.chain.timer - dt);
    if (world.chain.timer === 0) world.chain.count = 0;
  }

  for (const a of world.adventurers) a.pull = null;
  for (const trap of world.traps) stepTrap(world, trap, dt);
  applyTerrain(world);
  for (const m of world.monsters) stepMonster(world, m, dt);

  for (const a of world.adventurers) {
    if (!a.alive || a.leaked) continue;
    if (a.forced) stepForced(world, a, dt);
    else if (a.pull) stepPull(world, a, dt);
    else stepAdventurer(world, a, dt);
  }

  separate(world);
  for (const a of world.adventurers) {
    if (!a.alive || a.leaked) continue;
    if (!a.forced) keepInside(world, a);
    updateProgress(world, a);
  }

  tickStatuses(world, dt);

  for (const t of world.terrain) if (t.remaining !== Infinity) t.remaining -= dt;
  world.terrain = world.terrain.filter((t) => t.remaining > 0);
}

/** 주인 권능: 폭우 — 지정 지점에 물웅덩이. 쿨다운 중이면 false */
export function castPower(world: World, pos: Vec2): boolean {
  if (world.powerCooldown > 0) return false;
  const p = WATER_LORD.power;
  addTerrain(world, "water", pos, p.radius, p.duration);
  world.powerCooldown = p.cooldown;
  emit(world, { t: world.tick, type: "power", pos: { ...pos } });
  return true;
}

/** n초 진행 (조기 종료 조건 선택) */
export function run(world: World, seconds: number, until?: (w: World) => boolean): void {
  const ticks = Math.round(seconds / DT);
  for (let i = 0; i < ticks; i++) {
    step(world);
    if (until?.(world)) break;
  }
}
