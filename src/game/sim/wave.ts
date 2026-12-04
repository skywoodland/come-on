/**
 * 웨이브: 구성(스폰 계획) + 진행. 결정적 — 같은 시드·배치·입력이면 같은 결과.
 *
 * 난이도 곡선 (SPEC §9, 위협 단계 0):
 *   enemyHp  = baseHp  * (1 + 0.2 * w)
 *   enemyAtk = baseAtk * (1 + 0.12 * w)
 *   waveSize = 6 + w,  traitCount = floor(w / 3)
 * w = 런 전체 웨이브 순번 (지층 1은 0~3). 지층 보스는 체력 고정(SPEC §7 표 값).
 */
import { normalize, type Vec2 } from "@/lib/geometry";
import { TRAPS } from "@/game/data/traps";
import { exclusiveRoute, floorPoint } from "./nav";
import { hashSeed, nextRandom } from "./rng";
import { step } from "./tick";
import { createWorld, placeMonster, placeTrap, spawnAdventurer } from "./world";
import type { AdventurerId, AdventurerTrait, MapDef, MapRuntime, MonsterId, PieceId, ReactionId, TrapId, World } from "./types";

export const WAVES_PER_STRATUM = 4;

export interface SpawnEntry {
  at: number; // 초
  type: AdventurerId;
  lane: number;
  traits: AdventurerTrait[];
  boss: boolean;
  hpScale: number;
  atkScale: number;
  /** 등장 순번 (분산 성향의 갈래 나누기용) */
  order: number;
}

/** 파티 성향 (SPEC §7.1) */
export type Temper = "rush" | "greedy" | "cautious" | "split";
export const TEMPER_INFO: Record<Temper, { name: string; desc: string }> = {
  rush: { name: "돌격", desc: "가장 짧은 길로" },
  greedy: { name: "탐욕", desc: "금화가 있는 길로" },
  cautious: { name: "신중", desc: "함정이 적은 길로" },
  split: { name: "분산", desc: "두 갈래로 반씩" },
};
const TEMPER_WEIGHT: Record<Exclude<Temper, "split">, { len: number; danger: number; bait: number }> = {
  rush: { len: 3, danger: 0.3, bait: 0.5 },
  greedy: { len: 0.5, danger: 0.3, bait: 4 },
  cautious: { len: 0.5, danger: 1.5, bait: 1 },
};

export interface WavePlan {
  w: number; // 런 전체 순번
  boss: boolean;
  temper: Temper;
  entries: SpawnEntry[];
}

/** 배치된 조각 (BUILD 결과). facing 은 WALL 조각의 안쪽 방향 / 스프링 방향 */
export interface PlacedPiece {
  uid: number;
  type: PieceId;
  pos: Vec2;
  facing: Vec2;
}

export function isTrap(type: PieceId): type is TrapId {
  return type in TRAPS;
}

/** 지층 1 모험가 구성 (전사·궁수·사제·도적). 앞줄 전사, 가운데 원거리·사제 */
const STRATUM1_MIX: Record<number, Partial<Record<AdventurerId, number>>> = {
  0: { warrior: 5, archer: 1 },
  1: { warrior: 4, archer: 1, priest: 1, rogue: 1 },
  2: { warrior: 4, archer: 2, priest: 1, rogue: 1 },
  3: { warrior: 4, archer: 2, priest: 1, rogue: 1 }, // + 기사단장
};
const ORDER: AdventurerId[] = ["warrior", "rogue", "archer", "priest"];
const TRAIT_POOL: AdventurerTrait[] = ["sturdy", "fireproof"];

const LANES = [-30, 0, 30];
/** 지층 보스가 차지하는 웨이브 인원 몫 */
const BOSS_SLOTS = 3;
const ROW_GAP = 0.7;
const GROUP = 6;
const GROUP_GAP = 4;

export function planWave(w: number, seed: number | string): WavePlan {
  const rng = { rngState: hashSeed(`${seed}:plan:${w}`) };
  const local = w % WAVES_PER_STRATUM;
  const boss = local === WAVES_PER_STRATUM - 1;
  const mix = STRATUM1_MIX[Math.min(local, 3)];
  const types: AdventurerId[] = [];
  for (const t of ORDER) for (let i = 0; i < (mix[t] ?? 0); i++) types.push(t);
  // waveSize = 6 + w. 보스 웨이브는 보스가 3자리를 차지한다 (호위 6 + w - 3)
  const size = 6 + w - (boss ? BOSS_SLOTS : 0);
  while (types.length < size) types.splice(0, 0, "warrior");
  types.length = size;

  const hpScale = 1 + 0.2 * w;
  const atkScale = 1 + 0.12 * w;
  const traitCount = Math.floor(w / 3);
  // 특성 보유자는 뒤쪽에서 고른다 (결정적)
  const traitIdx = new Set<number>();
  while (traitIdx.size < Math.min(traitCount, types.length)) traitIdx.add(Math.floor(nextRandom(rng) * types.length));

  const entries: SpawnEntry[] = [];
  let t = 0;
  types.forEach((type, i) => {
    const inGroup = i % GROUP;
    if (i > 0 && inGroup === 0) t += GROUP_GAP;
    else if (i > 0 && inGroup % LANES.length === 0) t += ROW_GAP;
    const traits = traitIdx.has(i) ? [TRAIT_POOL[Math.floor(nextRandom(rng) * TRAIT_POOL.length)]] : [];
    entries.push({ at: t, type, lane: LANES[inGroup % LANES.length], traits, boss: false, hpScale, atkScale, order: i });
  });
  if (boss) {
    // 기사단장: 두 번째 무리 맨 앞
    const at = GROUP_GAP + 0.01;
    entries.push({ at, type: "commander", lane: 0, traits: [], boss: true, hpScale: 1, atkScale: 1, order: 0 });
    entries.sort((a, b) => a.at - b.at);
  }
  // 파티 성향: 첫 웨이브는 분산 없음 (SPEC §7.1)
  const tempers: Temper[] = local === 0 ? ["rush", "greedy", "cautious"] : ["rush", "greedy", "cautious", "split"];
  const temper = tempers[Math.floor(nextRandom(rng) * tempers.length)];
  return { w, boss, temper, entries };
}

export interface RouteScore {
  route: number;
  length: number;
  danger: number;
  bait: number;
  score: number;
}

/** 갈림길 선택 (SPEC §7.1): 개장 순간 배치 기준, 결정적 */
export function chooseRoutes(map: MapRuntime, layout: PlacedPiece[], temper: Temper): { pick: number; other: number; scores: RouteScore[] } {
  const n = map.routes.length;
  const danger = new Array(n).fill(0);
  const bait = new Array(n).fill(0);
  for (const p of layout) {
    const r = exclusiveRoute(map, p.pos);
    if (r === null) continue;
    if (p.type === "bait") bait[r]++;
    else danger[r]++;
  }
  const wt = TEMPER_WEIGHT[temper === "split" ? "cautious" : temper];
  const scores = map.routes.map((r, i) => ({
    route: i,
    length: r.totalLength,
    danger: danger[i],
    bait: bait[i],
    score: -wt.len * (r.totalLength / 100) - wt.danger * danger[i] + wt.bait * bait[i],
  }));
  let pick = 0;
  for (const s of scores) if (s.score > scores[pick].score + 1e-9) pick = s.route;
  let other = pick === 0 ? Math.min(1, n - 1) : 0;
  for (const s of scores) if (s.route !== pick && s.score > scores[other].score + 1e-9) other = s.route;
  return { pick, other, scores };
}

/** 스폰 항목이 걸을 경로 */
export function routeForEntry(choice: { pick: number; other: number }, temper: Temper, e: SpawnEntry): number {
  if (temper === "split" && !e.boss) return e.order % 2 === 0 ? choice.pick : choice.other;
  return choice.pick;
}

export interface WaveRun {
  world: World;
  plan: WavePlan;
  pending: SpawnEntry[];
  done: boolean;
  choice: { pick: number; other: number; scores: RouteScore[] };
}

/** 배치 → 웨이브 월드. 몬스터는 완전 회복, 함정은 재장전된 상태로 시작 (SPEC §1.2) */
export function startWave(mapDef: MapDef, layout: PlacedPiece[], plan: WavePlan, seed: number | string, coreHp: number, manual = false): WaveRun {
  const world = createWorld(mapDef, `${seed}:wave:${plan.w}`);
  world.coreHp = coreHp;
  world.manual = manual;
  for (const p of [...layout].sort((a, b) => a.uid - b.uid)) {
    if (isTrap(p.type)) placeTrap(world, p.type, p.pos, normalize(p.facing));
    else placeMonster(world, p.type as MonsterId, p.pos);
  }
  const choice = chooseRoutes(world.map, layout, plan.temper);
  return { world, plan, pending: [...plan.entries], done: false, choice };
}

export function stepWave(run: WaveRun): void {
  if (run.done) return;
  const w = run.world;
  while (run.pending.length && run.pending[0].at <= w.time + 1e-9) {
    const s = run.pending.shift()!;
    const route = routeForEntry(run.choice, run.plan.temper, s);
    spawnAdventurer(w, s.type, floorPoint(w.map, 2, s.lane, route), {
      route,
      traits: s.traits,
      isBoss: s.boss,
      hpScale: s.hpScale,
      atkScale: s.atkScale,
    });
  }
  step(w);
  if (run.pending.length === 0 && w.adventurers.every((a) => !a.alive || a.leaked)) run.done = true;
  // 안전장치: 3분이 지나면 남은 모험가는 통과 처리
  if (!run.done && w.time > 180) run.done = true;
}

export interface WaveResult {
  kills: number;
  leaks: number;
  coreDamage: number;
  gold: number;
  maxChain: number;
  reactions: Partial<Record<ReactionId, number>>;
  grade: "S" | "A" | "B" | "C";
  bossKilled: boolean;
}

export function waveResult(run: WaveRun): WaveResult {
  const w = run.world;
  const reactions: Partial<Record<ReactionId, number>> = {};
  let kills = 0;
  let leaks = 0;
  let coreDamage = 0;
  for (const e of w.events) {
    if (e.type === "reaction") reactions[e.reaction] = (reactions[e.reaction] ?? 0) + 1;
    else if (e.type === "death") kills++;
    else if (e.type === "leak") {
      leaks++;
      coreDamage += e.coreDamage;
    }
  }
  // 3분 안전장치로 끝났으면 남은 인원은 통과
  for (const a of w.adventurers) {
    if (a.alive && !a.leaked) {
      leaks++;
      coreDamage += a.isBoss ? 10 : a.traits.length ? 2 : 1;
    }
  }
  const variety = Object.keys(reactions).filter((k) => k !== "evaporate").length;
  // 등급: 통과 수 · 최고 연쇄 · 반응 다양성 (SPEC §11)
  let score = 0;
  score += leaks === 0 ? 2 : leaks <= 2 ? 1 : 0;
  score += w.chain.max >= 5 ? 2 : w.chain.max >= 3 ? 1 : 0;
  score += variety >= 3 ? 1 : 0;
  const grade = score >= 5 ? "S" : score >= 4 ? "A" : score >= 2 ? "B" : "C";
  const bossKilled = w.adventurers.some((a) => a.isBoss && !a.alive);
  return { kills, leaks, coreDamage, gold: Math.round(w.gold), maxChain: w.chain.max, reactions, grade, bossKilled };
}
