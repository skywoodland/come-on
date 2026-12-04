/**
 * 맵 정의. 월드 1200 x 520, 입구 왼쪽 → 코어 오른쪽 (SPEC §2).
 * 중심선을 원호로 둥글린 뒤 ±폭/2 로 통로를 만든다 (src/lib/geometry.ts).
 */
import type { MapDef } from "@/game/sim/types";

export const WORLD_W = 1200;
export const WORLD_H = 520;

/** 지층 1 맵 */
export const MAP_STRATUM1: MapDef = {
  id: "stratum1",
  name: "지층 1 · 젖은 회랑",
  path: [
    { x: -20, y: 150 },
    { x: 300, y: 150 },
    { x: 440, y: 330 },
    { x: 760, y: 330 },
    { x: 900, y: 170 },
    { x: 1220, y: 170 },
  ],
  width: 120,
  filletRadius: 70,
};

/** 레시피 검증용 직선 시험장 (y = 260, 폭 120 → 벽 y 200 / 320) */
export const MAP_TESTBED: MapDef = {
  id: "testbed",
  name: "시험장",
  path: [
    { x: -20, y: 260 },
    { x: 1220, y: 260 },
  ],
  width: 120,
  filletRadius: 60,
};

export const MAPS: Record<string, MapDef> = {
  [MAP_STRATUM1.id]: MAP_STRATUM1,
  [MAP_TESTBED.id]: MAP_TESTBED,
};
