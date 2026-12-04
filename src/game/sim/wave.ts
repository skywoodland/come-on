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
import { floorPoint } from "./nav";
import { hashSeed, nextRandom } from "./rng";
import { step } from "./tick";
import { createWorld, placeMonster, placeTrap, spawnAdventurer } from "./world";
import type { AdventurerId, AdventurerTrait, MapDef, MonsterId, PieceId, ReactionId, TrapId, World } from "./types";

export const WAVES_PER_STRATUM = 4;

export interface SpawnEntry {
  at: number; // 초
  type: AdventurerId;
  lane: number;
  traits: AdventurerTrait[];
  boss: boolean;
  hpScale: number;
  atkScale: number;
}

export interface WavePlan {
  w: number; // 런 전체 순번
  boss: boolean;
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
    entries.push({ at: t, type, lane: LANES[inGroup % LANES.length], traits, boss: false, hpScale, atkScale });
  });
  if (boss) {
    // 기사단장: 두 번째 무리 맨 앞
    const at = GROUP_GAP + 0.01;
    entries.push({ at, type: "commander", lane: 0, traits: [], boss: true, hpScale: 1, atkScale: 1 });
    entries.sort((a, b) => a.at - b.at);
  }
  return { w, boss, entries };
}

export interface WaveRun {
  world: World;
  plan: WavePlan;
  pending: SpawnEntry[];
  done: boolean;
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
  return { world, plan, pending: [...plan.entries], done: false };
}

export function stepWave(run: WaveRun): void {
  if (run.done) return;
  const w = run.world;
  while (run.pending.length && run.pending[0].at <= w.time + 1e-9) {
    const s = run.pending.shift()!;
    spawnAdventurer(w, s.type, floorPoint(w.map, 2, s.lane), {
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
