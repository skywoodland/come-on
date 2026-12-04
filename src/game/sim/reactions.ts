/**
 * 반응 규칙 테이블과 피해 파이프라인 (SPEC §4.2·4.3).
 *
 * 모든 피해는 dealDamage() 하나를 거친다. 여기서 대상의 상태 × 피해 속성으로 반응을 결정적으로 판정한다.
 * 물리(physics.ts)가 판정하는 낙하·벽꿍·볼링도 결과 처리는 이 파일의 react*() 함수가 맡아
 * 연쇄 카운트·배율이 한 곳에서 계산되게 한다.
 */
import { distance, type Vec2 } from "@/lib/geometry";
import { TUNING } from "@/game/data/reactions";
import { COMMANDER } from "@/game/data/units";
import { addTerrain, emit, liveAdventurers } from "./world";
import type { Adventurer, DamageKind, ReactionId, StatusKind, Terrain, World } from "./types";
import { DISABLE_STATUSES } from "./types";

/** 반응이 반응을 부를 때 허용하는 최대 깊이 (무한 재귀 방지) */
const MAX_REACTION_DEPTH = 6;

// ───────────────────────── 연쇄 ─────────────────────────

/** 반응 1회를 연쇄에 기록하고, 이번 반응에 적용할 피해 배율을 돌려준다 */
function bumpChain(world: World): { chain: number; mult: number } {
  const c = world.chain;
  c.count = c.timer > 0 ? c.count + 1 : 1;
  c.timer = TUNING.chain.window;
  c.max = Math.max(c.max, c.count);
  const mult = 1 + Math.min(TUNING.chain.max, TUNING.chain.perStep * (c.count - 1));
  return { chain: c.count, mult };
}

function record(world: World, reaction: ReactionId, targets: number[], damage: number, chain: number, source: string) {
  emit(world, { t: world.tick, type: "reaction", reaction, targets, damage: Math.round(damage * 10) / 10, chain, source });
}

// ───────────────────────── 상태 ─────────────────────────

export function hasStatus(a: Adventurer, s: StatusKind): boolean {
  return (a.status[s] ?? 0) > 0;
}

export function isDisabled(a: Adventurer): boolean {
  return DISABLE_STATUSES.some((s) => hasStatus(a, s));
}

export function clearStatus(a: Adventurer, s: StatusKind): void {
  delete a.status[s];
}

/** 상태 부여. 젖음+냉기 → 빙결 반응은 여기서 판정한다. */
export function applyStatus(world: World, a: Adventurer, s: StatusKind, duration: number, source: string): void {
  if (!a.alive) return;
  if (s === "wet" && a.traits.includes("waterproof")) return;
  // 얼어 있는 동안에는 물·냉기가 더 붙지 않는다 (빙결 반복 방지)
  if ((s === "wet" || s === "cold") && hasStatus(a, "frozen")) return;
  const fresh = !hasStatus(a, s);
  a.status[s] = Math.max(a.status[s] ?? 0, duration);
  if (fresh && (s === "wet" || s === "oil" || s === "poison" || s === "root")) {
    emit(world, { t: world.tick, type: "status", target: a.id, status: s, source });
  }
  // 빙결: 젖음 + 냉기
  if ((s === "cold" && hasStatus(a, "wet")) || (s === "wet" && hasStatus(a, "cold"))) {
    const { chain } = bumpChain(world);
    clearStatus(a, "wet");
    clearStatus(a, "cold");
    a.status.frozen = Math.max(a.status.frozen ?? 0, TUNING.freeze.duration);
    a.forced = null;
    a.pull = null;
    record(world, "freeze", [a.id], 0, chain, source);
  }
}

// ───────────────────────── 피해 ─────────────────────────

export interface DamageOptions {
  /** 몬스터·낙석 공격 (약점 공략 대상) */
  strike?: boolean;
  /** 지속 피해 등: 로그를 남기지 않음 */
  silent?: boolean;
  /** 반응 판정 생략 (반응이 주는 피해 자체) */
  raw?: boolean;
}

/** 모든 피해의 단일 입구. 반환값은 실제로 준 피해 */
export function dealDamage(
  world: World,
  a: Adventurer,
  amount: number,
  kind: DamageKind,
  source: string,
  opts: DamageOptions = {},
): number {
  if (!a.alive || a.leaked || amount <= 0) return 0;

  if (!opts.raw && world.reactionDepth < MAX_REACTION_DEPTH) {
    // 1. 감전: 젖음 + 전기
    if (kind === "electric" && hasStatus(a, "wet")) return electrocute(world, a, amount, source);

    if (kind === "fire") {
      // 6. 증발: 젖음 + 불 (상쇄 반응)
      // 상쇄 반응은 연쇄를 잇지 않는다 (연쇄 수 부풀리기 방지)
      if (hasStatus(a, "wet")) {
        clearStatus(a, "wet");
        addTerrain(world, "steam", a.pos, 40, TUNING.evaporate.steam);
        record(world, "evaporate", [a.id], 0, world.chain.count, source);
      }
      // 2. 발화: 기름 상태 + 불 (서 있는 장판도 함께 폭발)
      if (hasStatus(a, "oil")) {
        clearStatus(a, "oil");
        const slick = world.terrain.find((t) => t.kind === "oil" && t.remaining > 0 && distance(t.pos, a.pos) <= t.radius);
        if (slick) igniteSlick(world, slick, source);
        else igniteSingle(world, a, source);
      }
    }

    // 4. 파쇄: 빙결 중 충격 / 10. 약점 공략: 정지 상태에 몬스터·낙석 공격
    if (hasStatus(a, "frozen") && kind === "impact") {
      const { chain, mult } = bumpChain(world);
      clearStatus(a, "frozen");
      const dmg = amount * TUNING.shatter.mult * mult;
      record(world, "shatter", [a.id], dmg, chain, source);
      return applyRaw(world, a, dmg, kind, source, opts.silent);
    }
    if (opts.strike && isDisabled(a)) {
      const { chain, mult } = bumpChain(world);
      const dmg = amount * TUNING.weakpoint.mult * mult;
      record(world, "weakpoint", [a.id], dmg, chain, source);
      return applyRaw(world, a, dmg, kind, source, opts.silent);
    }
  }

  let dmg = amount;
  if (kind === "fire" && a.traits.includes("fireproof")) dmg *= 0.3;
  if (kind === "fire" && a.alive) a.status.burn = Math.max(a.status.burn ?? 0, TUNING.status.burn);
  return applyRaw(world, a, dmg, kind, source, opts.silent);
}

function applyRaw(world: World, a: Adventurer, amount: number, kind: DamageKind, source: string, silent = false): number {
  if (!a.alive) return 0;
  // 기사단장 오라: 주변 아군 받는 피해 -20%
  if (!a.isBoss && world.adventurers.some((b) => b.isBoss && b.alive && !b.leaked && distance(b.pos, a.pos) <= COMMANDER.auraRadius)) {
    amount *= 1 - COMMANDER.auraReduce;
  }
  const dealt = Math.min(a.hp, amount);
  a.hp -= amount;
  if (!silent) emit(world, { t: world.tick, type: "damage", target: a.id, amount: Math.round(amount * 10) / 10, kind, source });
  if (a.hp <= 0) kill(world, a, source);
  return dealt;
}

export function kill(world: World, a: Adventurer, cause: string): void {
  if (!a.alive) return;
  a.alive = false;
  a.hp = 0;
  a.forced = null;
  a.pull = null;
  a.engagedWith = null;
  // 처치 골드: 연쇄 N이면 +5% × N (SPEC §4.3)
  world.gold += a.bounty * (1 + TUNING.chain.goldPerStep * world.chain.count);
  emit(world, { t: world.tick, type: "death", target: a.id, cause });
}

/** 반응이 주는 피해: 반응 판정을 다시 하지 않지만 파쇄(충격)처럼 반응을 부를 수 있는 건 깊이 제한 안에서 허용 */
function withDepth<T>(world: World, fn: () => T): T {
  world.reactionDepth++;
  try {
    return fn();
  } finally {
    world.reactionDepth--;
  }
}

// ───────────────────────── 반응 1: 감전 ─────────────────────────

function electrocute(world: World, target: Adventurer, base: number, source: string): number {
  const { chain, mult } = bumpChain(world);
  const dmg = base * TUNING.electrocute.mult * mult;
  const ponds = world.terrain.filter((t) => t.kind === "water" && t.remaining > 0 && distance(t.pos, target.pos) <= t.radius);
  const victims = liveAdventurers(world).filter((o) => {
    if (o === target) return true;
    if (!hasStatus(o, "wet")) return false;
    if (distance(o.pos, target.pos) <= TUNING.electrocute.spread) return true;
    return ponds.some((p) => distance(p.pos, o.pos) <= p.radius);
  });
  record(world, "electrocute", victims.map((v) => v.id), dmg, chain, source);
  let dealt = 0;
  withDepth(world, () => {
    for (const v of victims) {
      clearStatus(v, "wet");
      v.status.stun = Math.max(v.status.stun ?? 0, TUNING.electrocute.stun);
      dealt += applyRaw(world, v, dmg, "electric", source);
    }
  });
  return dealt;
}

// ───────────────────────── 반응 2·5: 발화 · 가스 폭발 ─────────────────────────

function igniteSingle(world: World, a: Adventurer, source: string) {
  const { chain, mult } = bumpChain(world);
  const dmg = TUNING.ignite.damage * mult;
  record(world, "ignite", [a.id], dmg, chain, source);
  withDepth(world, () => {
    a.status.burn = Math.max(a.status.burn ?? 0, TUNING.status.burn);
    dealDamage(world, a, dmg, "impact", "발화", { raw: false });
  });
}

/** 기름 장판 전체 폭발 */
export function igniteSlick(world: World, slick: Terrain, source: string): void {
  if (slick.remaining <= 0) return;
  slick.remaining = 0; // 장판 소모
  const { chain, mult } = bumpChain(world);
  const dmg = TUNING.ignite.damage * mult;
  const victims = liveAdventurers(world).filter((a) => distance(a.pos, slick.pos) <= slick.radius + a.radius);
  record(world, "ignite", victims.map((v) => v.id), dmg, chain, source);
  withDepth(world, () => {
    for (const v of victims) {
      clearStatus(v, "oil");
      v.status.burn = Math.max(v.status.burn ?? 0, TUNING.status.burn);
      dealDamage(world, v, dmg, "impact", "발화");
    }
    igniteOverlapping(world, slick.pos, slick.radius, "발화");
  });
}

/** 독구름 폭발 */
export function explodeCloud(world: World, cloud: Terrain, source: string): void {
  if (cloud.remaining <= 0) return;
  cloud.remaining = 0;
  const { chain, mult } = bumpChain(world);
  const dmg = TUNING.gasExplosion.damage * mult;
  const victims = liveAdventurers(world).filter((a) => distance(a.pos, cloud.pos) <= cloud.radius + a.radius);
  record(world, "gasExplosion", victims.map((v) => v.id), dmg, chain, source);
  withDepth(world, () => {
    for (const v of victims) {
      // 남은 독 피해 즉시 전부
      const poisonLeft = (v.status.poison ?? 0) * TUNING.poisonDps;
      clearStatus(v, "poison");
      dealDamage(world, v, dmg + poisonLeft, "impact", "가스 폭발");
    }
    igniteOverlapping(world, cloud.pos, cloud.radius, "가스 폭발");
  });
}

/** 불·폭발이 닿은 범위와 겹치는 가연성 지형(기름 장판·독구름)을 연쇄 점화 */
export function igniteOverlapping(world: World, center: Vec2, radius: number, source: string): void {
  if (world.reactionDepth >= MAX_REACTION_DEPTH) return;
  for (const t of world.terrain) {
    if (t.remaining <= 0) continue;
    if (distance(t.pos, center) > t.radius + radius) continue;
    if (t.kind === "oil") igniteSlick(world, t, source);
    else if (t.kind === "poisonCloud") explodeCloud(world, t, source);
  }
}

// ───────────────────────── 폭발형 함정 (밀집 보너스) ─────────────────────────

/** 폭발형 함정: 맞은 적 1명당 +15% (첫 1명 제외, 최대 +120%) */
export function crowdExplosion(
  world: World,
  center: Vec2,
  radius: number,
  base: number,
  kind: DamageKind,
  source: string,
): { hits: number; bonus: number } {
  const victims = liveAdventurers(world).filter((a) => distance(a.pos, center) <= radius + a.radius);
  const bonus = Math.min(TUNING.crowd.max, TUNING.crowd.perTarget * Math.max(0, victims.length - 1));
  for (const v of victims) dealDamage(world, v, base * (1 + bonus), kind, source);
  return { hits: victims.length, bonus };
}

// ───────────────────────── 반응 7·8·9: 물리가 판정, 결과는 여기서 ─────────────────────────

export function reactFall(world: World, a: Adventurer, pit: Terrain, source: string): void {
  const { chain, mult } = bumpChain(world);
  a.forced = null;
  a.pull = null;
  if (a.isBoss) {
    const dmg = a.maxHp * TUNING.fall.bossPct * mult;
    record(world, "fall", [a.id], dmg, chain, source);
    a.status.stun = Math.max(a.status.stun ?? 0, TUNING.fall.bossStun);
    withDepth(world, () => applyRaw(world, a, dmg, "true", "낙하"));
    climbOut(a, pit);
  } else if (a.traits.length > 0) {
    const dmg = a.maxHp * TUNING.fall.traitPct * mult;
    record(world, "fall", [a.id], dmg, chain, source);
    withDepth(world, () => applyRaw(world, a, dmg, "true", "낙하"));
    climbOut(a, pit);
  } else {
    record(world, "fall", [a.id], a.hp, chain, source);
    kill(world, a, "낙하");
  }
}

function climbOut(a: Adventurer, pit: Terrain) {
  if (!a.alive) return;
  const dx = a.pos.x - pit.pos.x;
  const dy = a.pos.y - pit.pos.y;
  const l = Math.hypot(dx, dy) || 1;
  const r = pit.radius + a.radius + 1;
  a.pos = { x: pit.pos.x + (dx / l) * r, y: pit.pos.y + (dy / l) * r };
}

export function reactWallSlam(world: World, a: Adventurer, remaining: number, source: string, spiked = false): void {
  const { chain, mult } = bumpChain(world);
  let dmg = remaining * TUNING.wallSlam.perPx * mult;
  if (spiked) dmg *= TUNING.wallSlam.spikeMult;
  record(world, "wallSlam", [a.id], dmg, chain, source);
  a.status.stun = Math.max(a.status.stun ?? 0, TUNING.wallSlam.stun);
  withDepth(world, () => dealDamage(world, a, dmg, "impact", "벽꿍"));
}

export function reactBowling(world: World, flier: Adventurer, hit: Adventurer, remaining: number, source: string): void {
  const { chain, mult } = bumpChain(world);
  const dmg = remaining * TUNING.bowling.perPx * mult;
  record(world, "bowling", [flier.id, hit.id], dmg, chain, source);
  withDepth(world, () => {
    for (const v of [flier, hit]) {
      v.status.knockdown = Math.max(v.status.knockdown ?? 0, TUNING.bowling.knockdown);
      dealDamage(world, v, dmg, "impact", "볼링");
    }
  });
}
