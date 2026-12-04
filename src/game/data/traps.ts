/**
 * 함정 12종 정의 (SPEC §5.2, ★1 초기값). 데이터만 둔다 — 동작은 src/game/sim/tick.ts.
 */
import type { TrapId, Zone } from "@/game/sim/types";

export type Role = "setup" | "move" | "detonate";
export type Rarity = "common" | "rare" | "elite";

export interface TrapDef {
  id: TrapId;
  name: string;
  role: Role;
  zones: Zone[];
  cost: number;
  rarity: Rarity;
  /** 쿨다운 초. 0 = 상시, Infinity = 웨이브당 1회 */
  cooldown: number;
  /** 감지 반경 (이 안에 적이 들어오면 발동). 밟는 함정은 작다 */
  triggerRadius: number;
  /** 효과 반경·사거리 */
  radius: number;
  /** 부채꼴 함정의 반각(도) */
  coneHalfAngle?: number;
  /** 효과 지속 초 (웅덩이·장판·구름·분사·끌어당김) */
  duration?: number;
  damage?: number;
  /** 밀침·튕김 거리 */
  pushDistance?: number;
  /** 지뢰 신관 등 발동 지연 */
  fuse?: number;
  summary: string;
}

export const TRAPS: Record<TrapId, TrapDef> = {
  waterPipe: {
    id: "waterPipe", name: "급수관", role: "setup", zones: ["WALL"], cost: 1, rarity: "common",
    cooldown: 10, triggerRadius: 120, radius: 70, duration: 8,
    summary: "앞쪽 반경 70 물웅덩이 8초",
  },
  oilBarrel: {
    id: "oilBarrel", name: "기름통", role: "setup", zones: ["FLOOR"], cost: 1, rarity: "common",
    cooldown: 14, triggerRadius: 16, radius: 60, duration: 12,
    summary: "밟으면 반경 60 기름 장판 12초",
  },
  frostVent: {
    id: "frostVent", name: "냉기 분사구", role: "setup", zones: ["WALL"], cost: 2, rarity: "rare",
    cooldown: 8, triggerRadius: 85, radius: 85, coneHalfAngle: 50, duration: 2,
    summary: "부채꼴 85 냉기 2초",
  },
  poisonShroom: {
    id: "poisonShroom", name: "독버섯", role: "setup", zones: ["FLOOR"], cost: 1, rarity: "rare",
    cooldown: 12, triggerRadius: 16, radius: 64, duration: 6,
    summary: "밟으면 반경 64 독구름 6초",
  },
  crusher: {
    id: "crusher", name: "압착 벽", role: "move", zones: ["WALL"], cost: 2, rarity: "common",
    cooldown: 6, triggerRadius: 12, radius: 28, damage: 15, pushDistance: 120,
    summary: "통로 가로 방향 밀침 120px + 15",
  },
  spring: {
    id: "spring", name: "스프링 발판", role: "move", zones: ["FLOOR"], cost: 1, rarity: "common",
    cooldown: 5, triggerRadius: 14, radius: 14, pushDistance: 150,
    summary: "지정 방향으로 150px 튕김",
  },
  vortex: {
    id: "vortex", name: "소용돌이 토템", role: "move", zones: ["FLOOR"], cost: 2, rarity: "rare",
    cooldown: 9, triggerRadius: 90, radius: 90, duration: 2,
    summary: "반경 90 적을 중심으로 2초 끌어당김",
  },
  pit: {
    id: "pit", name: "구덩이", role: "move", zones: ["FLOOR"], cost: 2, rarity: "common",
    cooldown: 0, triggerRadius: 0, radius: 28,
    summary: "지름 56. 강제 이동으로만 빠진다",
  },
  coil: {
    id: "coil", name: "전기 코일", role: "detonate", zones: ["WALL", "FLOOR"], cost: 2, rarity: "common",
    cooldown: 2, triggerRadius: 80, radius: 80, damage: 20,
    summary: "반경 80 안 1명 방전 20 (전기)",
  },
  flameTurret: {
    id: "flameTurret", name: "화염 포탑", role: "detonate", zones: ["WALL"], cost: 2, rarity: "common",
    cooldown: 0, triggerRadius: 85, radius: 85, coneHalfAngle: 45, damage: 12,
    summary: "부채꼴 85 화염 초당 12 (불)",
  },
  mine: {
    id: "mine", name: "지뢰", role: "detonate", zones: ["FLOOR"], cost: 1, rarity: "common",
    cooldown: Infinity, triggerRadius: 14, radius: 58, damage: 50, fuse: 0.5,
    summary: "반경 58 폭발 50 (충격) + 밀집 보너스",
  },
  rockfall: {
    id: "rockfall", name: "낙석", role: "detonate", zones: ["AIR"], cost: 2, rarity: "elite",
    cooldown: 7, triggerRadius: 40, radius: 24, damage: 70, fuse: 0.8,
    summary: "0.8초 예고 후 낙하 70 (충격)",
  },
  bait: {
    id: "bait", name: "금화 미끼", role: "move", zones: ["FLOOR"], cost: 1, rarity: "common",
    cooldown: Infinity, triggerRadius: 26, radius: 60, duration: 1.5,
    summary: "갈림길에서 파티를 끈다 · 줍는 1.5초 동안 반경 60 전원 멈춤",
  },
};
