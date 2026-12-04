/**
 * 몬스터 6종 (SPEC §5.3) · 모험가 (SPEC §7) 정의. 데이터만.
 */
import type { AdventurerId, MonsterId, Zone } from "@/game/sim/types";
import type { Rarity, Role } from "./traps";

export interface MonsterDef {
  id: MonsterId;
  name: string;
  role: Role;
  zones: Zone[];
  cost: number;
  rarity: Rarity;
  hp: number;
  atk: number;
  radius: number;
  /** 동시에 저지하는 모험가 수 */
  blockCount: number;
  /** 이 거리 안의 모험가를 붙잡아 저지한다 */
  engageRange: number;
  attackInterval: number;
  summary: string;
}

export const MONSTERS: Record<MonsterId, MonsterDef> = {
  slime: { id: "slime", name: "슬라임", role: "setup", zones: ["FLOOR"], cost: 1, rarity: "common", hp: 300, atk: 6, radius: 16, blockCount: 2, engageRange: 40, attackInterval: 1, summary: "맞을 때마다 주변 50에 물 튀김. 저지 2명" },
  ogre: { id: "ogre", name: "오우거", role: "move", zones: ["FLOOR"], cost: 2, rarity: "common", hp: 420, atk: 30, radius: 20, blockCount: 1, engageRange: 48, attackInterval: 0.8, summary: "3타마다 강타: 밀침 90px (충격)" },
  spider: { id: "spider", name: "거미", role: "move", zones: ["WALL"], cost: 1, rarity: "common", hp: 160, atk: 12, radius: 14, blockCount: 0, engageRange: 90, attackInterval: 1, summary: "거미줄 1.5초 속박, 쿨 6초" },
  goblinArsonist: { id: "goblinArsonist", name: "고블린 방화범", role: "detonate", zones: ["FLOOR"], cost: 1, rarity: "rare", hp: 140, atk: 10, radius: 14, blockCount: 1, engageRange: 40, attackInterval: 1.2, summary: "원거리 화염병 (불)" },
  iceSpirit: { id: "iceSpirit", name: "얼음 정령", role: "setup", zones: ["AIR"], cost: 2, rarity: "rare", hp: 180, atk: 10, radius: 14, blockCount: 0, engageRange: 0, attackInterval: 1.2, summary: "원거리 냉기 탄" },
  imp: { id: "imp", name: "임프", role: "move", zones: ["AIR"], cost: 2, rarity: "elite", hp: 150, atk: 8, radius: 14, blockCount: 0, engageRange: 0, attackInterval: 1, summary: "12초마다 적 1명을 구덩이·물웅덩이로 던짐" },
};

export const OGRE_SLAM_EVERY = 3;
export const OGRE_SLAM_DISTANCE = 90;
export const SPIDER_WEB = { root: 1.5, cooldown: 6 };

export interface AdventurerDef {
  id: AdventurerId;
  name: string;
  hp: number;
  atk: number;
  speed: number;
  /** 밀침 거리 배율 */
  pushScale: number;
  /** 원거리 사거리 (없으면 근접) */
  range?: number;
  /** 첫 특수 행동까지 지연 초 (사제 회복) */
  abilityDelay?: number;
  summary: string;
}

export const ADVENTURERS: Record<AdventurerId, AdventurerDef> = {
  warrior: { id: "warrior", name: "전사", hp: 120, atk: 12, speed: 44, pushScale: 1, summary: "근접 기본" },
  archer: { id: "archer", name: "궁수", hp: 70, atk: 14, speed: 46, pushScale: 1, range: 130, summary: "원거리, 공중 몬스터 우선" },
  priest: { id: "priest", name: "사제", hp: 80, atk: 8, speed: 40, pushScale: 1, abilityDelay: 3, summary: "6초마다 주변 회복 20 + 상태 1개 정화" },
  rogue: { id: "rogue", name: "도적", hp: 75, atk: 16, speed: 58, pushScale: 1, summary: "매복형 함정 1개 해체 (웨이브당 1회)" },
  knight: { id: "knight", name: "중갑 기사", hp: 260, atk: 18, speed: 36, pushScale: 0.5, summary: "밀침 거리 -50%" },
  mage: { id: "mage", name: "마법사", hp: 75, atk: 22, speed: 40, pushScale: 1, range: 130, summary: "원거리 화염" },
  commander: { id: "commander", name: "기사단장", hp: 1400, atk: 30, speed: 30, pushScale: 0, summary: "밀침 면역, 정지 지속 2배, 주변 아군 받는 피해 -20%" },
};

/** 사제: 6초마다 주변 회복 + 상태 1개 정화 (젖음·기름 우선) */
export const PRIEST = { interval: 6, radius: 80, heal: 20, cleanseOrder: ["wet", "oil", "poison", "burn", "cold"] as const };
/** 도적: 매복형 함정 1개 해체 (웨이브당 1회) */
export const ROGUE = { reach: 36, time: 1.0, targets: ["mine", "oilBarrel", "poisonShroom", "spring"] as const };
/** 원거리 공격 간격 */
export const RANGED_INTERVAL = 1.2;
/** 기사단장: 정지 지속 배율, 오라 반경·피해 감소 */
export const COMMANDER = { stopScale: 2, auraRadius: 90, auraReduce: 0.2 };
/** 처치 골드 (SPEC §3: 연쇄 N이면 +5% × N) */
export const GOLD = { normal: 3, trait: 6, boss: 40 };

export const ADVENTURER_RADIUS = 10;
