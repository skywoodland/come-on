/**
 * 모험가·몬스터 AI (SPEC §5.3, §7).
 * - 모험가: 중심선을 따라 코어로 걷고, 보이는 구덩이는 차선을 바꿔 돌아간다. 저지당하면 저지한 몬스터를 친다.
 * - 몬스터: 사거리 안 모험가를 붙잡아 저지하고 공격. 오우거 강타·거미줄·슬라임 물 튀김.
 * - 궁수 원거리 사격, 사제 회복·정화, 도적 해체.
 * 아직 없음: 특성(탐욕·겁쟁이)·독구름/불타는 장판 회피 (docs/PROGRESS.md).
 */
import { distance } from "@/lib/geometry";
import { TUNING } from "@/game/data/reactions";
import { ADVENTURERS, OGRE_SLAM_DISTANCE, OGRE_SLAM_EVERY, PRIEST, RANGED_INTERVAL, ROGUE, SPIDER_WEB } from "@/game/data/units";
import { TRAPS } from "@/game/data/traps";
import { floorPoint, project, routeLength } from "./nav";
import { startForced } from "./physics";
import { applyStatus, dealDamage, hasStatus, isDisabled } from "./reactions";
import { emit } from "./world";
import type { Adventurer, Monster, World } from "./types";

const LOOKAHEAD = 28;
const PIT_MARGIN = 6;

function speedFactor(a: Adventurer): number {
  let f = 1;
  if (hasStatus(a, "oil")) f *= 1 - TUNING.oilSlow;
  if (hasStatus(a, "cold")) f *= 1 - TUNING.coldSlow;
  return f;
}

/** 앞쪽 구덩이를 피하는 차선 계산 (걸어서는 절대 빠지지 않게) */
function laneAvoidingPits(world: World, a: Adventurer): number {
  const half = world.map.def.width / 2 - a.radius;
  let lane = a.lane;
  for (const t of world.terrain) {
    if (t.kind !== "pit") continue;
    const p = project(world.map, t.pos, a.route);
    if (p.s < a.progress - t.radius - 10 || p.s > a.progress + 110) continue;
    const clear = t.radius + a.radius + PIT_MARGIN;
    if (Math.abs(lane - p.offset) >= clear) continue;
    const prefer = lane >= p.offset ? 1 : -1;
    const candidate = p.offset + prefer * clear;
    lane = Math.abs(candidate) <= half ? candidate : p.offset - prefer * clear;
  }
  return Math.max(-half, Math.min(half, lane));
}

/** 앞쪽 금화 미끼로 차선을 튼다 (SPEC §5.2 #13) */
function laneTowardBait(world: World, a: Adventurer, lane: number): number {
  const half = world.map.def.width / 2 - a.radius;
  for (const t of world.traps) {
    if (t.type !== "bait" || t.spent || t.disarmed) continue;
    const p = project(world.map, t.pos, a.route);
    if (Math.abs(p.offset) > half + 10 || p.s < a.progress - 10 || p.s > a.progress + BAIT_LURE) continue;
    return Math.max(-half, Math.min(half, p.offset));
  }
  return lane;
}

const BAIT_LURE = TRAPS.bait.radius * 2.4;

function inSteam(world: World, p: { x: number; y: number }): boolean {
  return world.terrain.some((t) => t.kind === "steam" && t.remaining > 0 && distance(t.pos, p) <= t.radius);
}

/** 사제: 주변 회복 + 상태 1개 정화 (젖음·기름 우선) */
function priestPulse(world: World, a: Adventurer): void {
  const allies = world.adventurers.filter((o) => o.alive && !o.leaked && distance(o.pos, a.pos) <= PRIEST.radius);
  let cleansed = 0;
  for (const o of allies) {
    o.hp = Math.min(o.maxHp, o.hp + PRIEST.heal);
    for (const s of PRIEST.cleanseOrder) {
      if (hasStatus(o, s)) {
        delete o.status[s];
        cleansed++;
        break;
      }
    }
  }
  emit(world, { t: world.tick, type: "heal", source: a.id, targets: allies.map((o) => o.id), cleansed });
}

/** 도적: 손닿는 매복형 함정 해체 시작 (웨이브당 1회) */
function rogueLookForTrap(world: World, a: Adventurer): boolean {
  if (a.disarmUsed) return false;
  const targets: readonly string[] = ROGUE.targets;
  const trap = world.traps.find(
    (t) => targets.includes(t.type) && !t.disarmed && !t.spent && t.fuse < 0 && distance(t.pos, a.pos) <= ROGUE.reach,
  );
  if (!trap) return false;
  a.disarmUsed = true;
  a.disarming = { trap: trap.id, left: ROGUE.time };
  emit(world, { t: world.tick, type: "trap", trap: trap.id, trapType: trap.type, note: "해체 시도" });
  return true;
}

export function stepAdventurer(world: World, a: Adventurer, dt: number): void {
  a.attackTimer = Math.max(0, a.attackTimer - dt);
  a.abilityTimer = Math.max(0, a.abilityTimer - dt);
  if (a.forced || a.pull || isDisabled(a)) {
    a.disarming = null; // 끊기면 해체 실패 (기회는 이미 씀)
    return;
  }
  // 금화 줍기: 제자리 (정지 상태가 아니라 정화로 풀리지 않는다)
  if (a.loot > 0) {
    a.loot = Math.max(0, a.loot - dt);
    return;
  }

  // 사제 회복·정화
  if (a.type === "priest" && a.abilityTimer <= 0) {
    a.abilityTimer = PRIEST.interval;
    priestPulse(world, a);
  }

  // 도적 해체 중: 제자리
  if (a.disarming) {
    a.disarming.left -= dt;
    if (a.disarming.left <= 0) {
      const trap = world.traps.find((t) => t.id === a.disarming!.trap);
      a.disarming = null;
      if (trap && !trap.spent && trap.fuse < 0) {
        trap.disarmed = true;
        emit(world, { t: world.tick, type: "trap", trap: trap.id, trapType: trap.type, note: "해체됨" });
      }
    }
    return;
  }
  if (a.type === "rogue" && a.engagedWith === null && rogueLookForTrap(world, a)) return;

  // 원거리: 걸으면서 사거리 안 몬스터 사격 (증기 안에서는 불가)
  const range = ADVENTURERS[a.type].range;
  if (range && a.engagedWith === null && a.attackTimer <= 0 && !inSteam(world, a.pos)) {
    let best: Monster | undefined;
    let bestD = range;
    for (const m of world.monsters) {
      if (!m.alive) continue;
      const d = distance(m.pos, a.pos);
      if (d <= bestD) {
        best = m;
        bestD = d;
      }
    }
    if (best) {
      a.attackTimer = RANGED_INTERVAL;
      emit(world, { t: world.tick, type: "shot", from: a.id, to: best.id, kind: "arrow" });
      hitMonster(world, best, a.atk);
    }
  }

  // 저지당함 → 저지한 몬스터 공격
  if (a.engagedWith !== null) {
    const m = world.monsters.find((x) => x.id === a.engagedWith);
    if (m && m.alive) {
      if (a.attackTimer <= 0) {
        a.attackTimer = 1;
        hitMonster(world, m, a.atk);
      }
      return;
    }
    a.engagedWith = null;
  }

  const map = world.map;
  const lane = laneAvoidingPits(world, { ...a, lane: laneTowardBait(world, a, a.lane) });
  const target = floorPoint(map, a.progress + LOOKAHEAD, lane, a.route);
  const dx = target.x - a.pos.x;
  const dy = target.y - a.pos.y;
  const d = Math.hypot(dx, dy);
  const step = Math.min(d, a.speed * speedFactor(a) * dt);
  if (d > 1e-6) a.pos = { x: a.pos.x + (dx / d) * step, y: a.pos.y + (dy / d) * step };

  // 걸어서는 구덩이에 들어가지 않는다 (가장자리로 밀어냄)
  for (const t of world.terrain) {
    if (t.kind !== "pit") continue;
    const pd = distance(a.pos, t.pos);
    const min = t.radius + a.radius;
    if (pd < min) {
      const l = pd || 1;
      a.pos = { x: t.pos.x + ((a.pos.x - t.pos.x) / l) * min, y: t.pos.y + ((a.pos.y - t.pos.y) / l) * min };
    }
  }
}

/** 진행도 갱신과 코어 도달 판정 */
export function updateProgress(world: World, a: Adventurer): void {
  if (!a.alive || a.leaked) return;
  a.progress = project(world.map, a.pos, a.route).s;
  if (a.progress >= routeLength(world.map, a.route) - 12) {
    a.leaked = true;
    const coreDamage = a.isBoss ? 10 : a.traits.length > 0 ? 2 : 1;
    world.coreHp -= coreDamage;
    emit(world, { t: world.tick, type: "leak", target: a.id, coreDamage });
  }
}

function hitMonster(world: World, m: Monster, amount: number): void {
  m.hp -= amount;
  if (m.type === "slime") {
    for (const a of world.adventurers) {
      if (a.alive && !a.leaked && distance(a.pos, m.pos) <= 50) applyStatus(world, a, "wet", TUNING.status.wet, "슬라임");
    }
  }
  if (m.hp <= 0 && m.alive) {
    m.alive = false;
    emit(world, { t: world.tick, type: "monsterDeath", target: m.id });
    for (const a of world.adventurers) if (a.engagedWith === m.id) a.engagedWith = null;
  }
}

export function stepMonster(world: World, m: Monster, dt: number): void {
  if (!m.alive) return;
  m.attackTimer = Math.max(0, m.attackTimer - dt);
  m.abilityTimer = Math.max(0, m.abilityTimer - dt);
  const live = world.adventurers.filter((a) => a.alive && !a.leaked);

  // 저지: 붙잡을 자리가 남아 있으면 사거리 안 모험가를 붙잡는다
  if (m.blockCount > 0) {
    let engaged = live.filter((a) => a.engagedWith === m.id).length;
    for (const a of live) {
      if (engaged >= m.blockCount) break;
      if (a.engagedWith !== null || a.forced || a.pull) continue;
      if (distance(a.pos, m.pos) <= m.engageRange) {
        a.engagedWith = m.id;
        engaged++;
      }
    }
  }

  // 거미: 거미줄 속박
  if (m.type === "spider" && m.abilityTimer <= 0) {
    const target = nearest(live.filter((a) => !hasStatus(a, "root")), m, m.engageRange);
    if (target) {
      applyStatus(world, target, "root", SPIDER_WEB.root, "거미줄");
      m.abilityTimer = SPIDER_WEB.cooldown;
    }
  }

  // 공격: 저지 중인 적 우선, 없으면 근접 사거리 안 가장 가까운 적
  if (m.attackTimer > 0) return;
  const engagedTargets = live.filter((a) => a.engagedWith === m.id);
  const reach = Math.max(m.engageRange, m.radius + 26);
  const slamTurn = m.type === "ogre" && (m.hitCount + 1) % OGRE_SLAM_EVERY === 0;
  // 강타 차례에는 얼어 있는 적을 노린다 (파쇄) — 결정적 규칙
  const frozenTarget = slamTurn ? nearest(live.filter((a) => hasStatus(a, "frozen")), m, reach) : undefined;
  const target = frozenTarget ?? engagedTargets[0] ?? nearest(live, m, m.radius + 26);
  if (!target) return;
  m.attackTimer = m.attackInterval;
  m.hitCount++;

  if (slamTurn) {
    // 강타: 충격 피해 + 오우거 반대 방향 밀침
    const dir = { x: target.pos.x - m.pos.x, y: target.pos.y - m.pos.y };
    dealDamage(world, target, m.atk, "impact", "오우거 강타", { strike: true });
    if (target.alive) startForced(target, dir, OGRE_SLAM_DISTANCE, "push");
    return;
  }
  dealDamage(world, target, m.atk, "physical", m.type, { strike: true });
}

function nearest(list: Adventurer[], m: Monster, range: number): Adventurer | undefined {
  let best: Adventurer | undefined;
  let bestD = range;
  for (const a of list) {
    const d = distance(a.pos, m.pos);
    if (d <= bestD) {
      best = a;
      bestD = d;
    }
  }
  return best;
}
