import { create } from "zustand";
import { WATER_LORD } from "@/game/data/owners";
import { TRAPS } from "@/game/data/traps";
import { MONSTERS } from "@/game/data/units";
import { hashSeed, nextRandom } from "@/game/sim/rng";
import { WAVES_PER_STRATUM, type PlacedPiece, type WaveResult } from "@/game/sim/wave";
import type { PieceId, ReactionId, Vec2 } from "@/game/sim/types";
import { pieceCost } from "@/game/placement";

/** 전역 씬 머신 (SPEC §1.3). URL 라우팅 없음 */
export type Scene = "TITLE" | "BUILD" | "WAVE" | "REWARD" | "SHOP" | "RUN_RESULT";

export const START_CORE = 15;
export const CAPACITY_STRATUM1 = 7;
export const REROLL_COST = 25;

/** 2단계 슬라이스 보상 풀 (SPEC §14.1: 함정 8 + 몬스터 3) */
export const REWARD_POOL: PieceId[] = ["waterPipe", "oilBarrel", "crusher", "spring", "pit", "bait", "coil", "flameTurret", "mine", "slime", "ogre", "spider"];

export interface Card {
  uid: number;
  type: PieceId;
}

export interface RunState {
  seed: string;
  rngState: number;
  core: number;
  gold: number;
  /** 런 전체 웨이브 순번 w (지층 1: 0~3) */
  wave: number;
  capacity: number;
  cards: Card[];
  layout: PlacedPiece[];
  nextUid: number;
  rewardChoices: PieceId[];
  rerollUsed: boolean;
  results: WaveResult[];
  bestChain: number;
  discovered: ReactionId[];
  outcome: "win" | "lose" | null;
}

/** 전투 중 HUD 값 (컨트롤러가 갱신) */
export interface LiveHud {
  chain: number;
  core: number;
  gold: number;
  powerCd: number;
  left: number;
  total: number;
}

interface GameState {
  scene: Scene;
  /** 설정: 수동 함정도 자동 발동 (SPEC §6.2) */
  autoFire: boolean;
  setAutoFire: (v: boolean) => void;
  run: RunState | null;
  live: LiveHud;
  go: (scene: Scene) => void;
  startRun: () => void;
  placeCard: (cardUid: number, pos: Vec2, facing: Vec2) => void;
  movePiece: (uid: number, pos: Vec2, facing: Vec2) => void;
  removePiece: (uid: number) => void;
  rotatePiece: (uid: number) => void;
  beginWave: () => void;
  finishWave: (result: WaveResult) => void;
  pickReward: (type: PieceId | null) => void;
  reroll: () => void;
  setLive: (live: Partial<LiveHud>) => void;
}

function rollRewards(rng: { rngState: number }, exclude: PieceId[] = []): PieceId[] {
  // 역할 3분류를 고르게: 세팅 · 이동 · 기폭 한 장씩 (SPEC §5.1)
  const byRole = (role: string) => REWARD_POOL.filter((t) => (t in TRAPS ? TRAPS[t as keyof typeof TRAPS].role : MONSTERS[t as keyof typeof MONSTERS].role) === role);
  const out: PieceId[] = [];
  for (const role of ["setup", "move", "detonate"]) {
    let pool = byRole(role).filter((t) => !exclude.includes(t));
    if (!pool.length) pool = byRole(role);
    out.push(pool[Math.floor(nextRandom(rng) * pool.length)]);
  }
  return out;
}

export function usedCapacity(run: RunState): number {
  return run.layout.reduce((s, p) => s + pieceCost(p.type), 0);
}

const EMPTY_LIVE: LiveHud = { chain: 0, core: START_CORE, gold: 0, powerCd: 0, left: 0, total: 0 };

export const useGame = create<GameState>((set, get) => ({
  scene: "TITLE",
  autoFire: false,
  setAutoFire: (v) => {
    try {
      localStorage.setItem("come-on:autoFire", v ? "1" : "0");
    } catch {}
    set({ autoFire: v });
  },
  run: null,
  live: EMPTY_LIVE,
  go: (scene) => set({ scene }),

  startRun: () => {
    let autoFire = get().autoFire;
    try {
      autoFire = localStorage.getItem("come-on:autoFire") === "1";
    } catch {}
    // 런 시드는 sim 밖(여기)에서 정한다. 이후 모든 뽑기는 시드 RNG
    const seed = `run-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
    const cards = WATER_LORD.starter.map((type, i) => ({ uid: i + 1, type }));
    set({
      scene: "BUILD",
      autoFire,
      live: EMPTY_LIVE,
      run: {
        seed,
        rngState: hashSeed(seed),
        core: START_CORE,
        gold: 0,
        wave: 0,
        capacity: CAPACITY_STRATUM1,
        cards,
        layout: [],
        nextUid: cards.length + 1,
        rewardChoices: [],
        rerollUsed: false,
        results: [],
        bestChain: 0,
        discovered: [],
        outcome: null,
      },
    });
  },

  placeCard: (cardUid, pos, facing) => {
    const run = get().run;
    if (!run) return;
    const card = run.cards.find((c) => c.uid === cardUid);
    if (!card || run.layout.some((p) => p.uid === cardUid)) return;
    if (usedCapacity(run) + pieceCost(card.type) > run.capacity) return;
    set({ run: { ...run, layout: [...run.layout, { uid: card.uid, type: card.type, pos, facing }] } });
  },
  movePiece: (uid, pos, facing) => {
    const run = get().run;
    if (!run) return;
    set({ run: { ...run, layout: run.layout.map((p) => (p.uid === uid ? { ...p, pos, facing } : p)) } });
  },
  removePiece: (uid) => {
    const run = get().run;
    if (!run) return;
    set({ run: { ...run, layout: run.layout.filter((p) => p.uid !== uid) } });
  },
  rotatePiece: (uid) => {
    const run = get().run;
    if (!run) return;
    // 스프링: 45° 씩 회전
    const rot = (v: Vec2): Vec2 => {
      const c = Math.SQRT1_2;
      return { x: v.x * c - v.y * c, y: v.x * c + v.y * c };
    };
    set({ run: { ...run, layout: run.layout.map((p) => (p.uid === uid ? { ...p, facing: rot(p.facing) } : p)) } });
  },

  beginWave: () => set({ scene: "WAVE" }),

  finishWave: (result) => {
    const run = get().run;
    if (!run) return;
    const core = run.core - result.coreDamage;
    const discovered = [...run.discovered];
    for (const k of Object.keys(result.reactions) as ReactionId[]) if (!discovered.includes(k)) discovered.push(k);
    const base: RunState = {
      ...run,
      core,
      gold: run.gold + result.gold,
      results: [...run.results, result],
      bestChain: Math.max(run.bestChain, result.maxChain),
      discovered,
    };
    if (core <= 0) {
      set({ run: { ...base, core: Math.max(0, core), outcome: "lose" }, scene: "RUN_RESULT" });
      return;
    }
    if (run.wave >= WAVES_PER_STRATUM - 1) {
      set({ run: { ...base, outcome: "win" }, scene: "RUN_RESULT" });
      return;
    }
    const rng = { rngState: run.rngState };
    const rewardChoices = rollRewards(rng);
    set({ run: { ...base, rngState: rng.rngState, rewardChoices, rerollUsed: false }, scene: "REWARD" });
  },

  pickReward: (type) => {
    const run = get().run;
    if (!run) return;
    const cards = type ? [...run.cards, { uid: run.nextUid, type }] : run.cards;
    set({ run: { ...run, cards, nextUid: run.nextUid + 1, wave: run.wave + 1, rewardChoices: [] }, scene: "BUILD" });
  },

  reroll: () => {
    const run = get().run;
    if (!run || run.rerollUsed || run.gold < REROLL_COST) return;
    const rng = { rngState: run.rngState };
    const rewardChoices = rollRewards(rng, run.rewardChoices);
    set({ run: { ...run, gold: run.gold - REROLL_COST, rngState: rng.rngState, rewardChoices, rerollUsed: true } });
  },

  setLive: (live) => set({ live: { ...get().live, ...live } }),
}));
