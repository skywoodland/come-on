/**
 * 시드 RNG (mulberry32). 상태는 World.rngState 하나의 32비트 정수라 저장·리플레이가 쉽다.
 * 전투 판정에는 확률을 쓰지 않는다 (SPEC §0.3 읽히는 인과). RNG는 웨이브 구성·보상 뽑기·연출용.
 */
import type { World } from "./types";

export function hashSeed(input: string | number): number {
  const s = String(input);
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** 다음 난수 [0, 1). world.rngState 를 전진시킨다 */
export function nextRandom(world: Pick<World, "rngState">): number {
  let t = (world.rngState = (world.rngState + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function randomInt(world: Pick<World, "rngState">, minInclusive: number, maxInclusive: number): number {
  return minInclusive + Math.floor(nextRandom(world) * (maxInclusive - minInclusive + 1));
}

export function pick<T>(world: Pick<World, "rngState">, items: readonly T[]): T {
  return items[Math.floor(nextRandom(world) * items.length)];
}
