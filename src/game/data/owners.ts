/**
 * 던전 주인 (SPEC §8). 2단계 슬라이스는 물의 군주만.
 */
import type { PieceId } from "@/game/sim/types";

export type { PieceId };

export interface OwnerDef {
  id: string;
  name: string;
  starter: PieceId[];
  power: { name: string; radius: number; duration: number; cooldown: number; summary: string };
}

export const WATER_LORD: OwnerDef = {
  id: "waterLord",
  name: "물의 군주",
  starter: ["waterPipe", "coil", "slime", "bait"],
  // 폭우: 반경 100 물웅덩이 (지속은 급수관 웅덩이와 같은 8초)
  power: { name: "폭우", radius: 100, duration: 8, cooldown: 20, summary: "반경 100 물웅덩이" },
};
