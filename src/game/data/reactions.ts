/**
 * 반응 10종 표 (SPEC §4.2) — 이름·조건·수치. 판정 로직은 src/game/sim/reactions.ts.
 */
import type { ReactionId, StatusKind } from "@/game/sim/types";

export interface ReactionDef {
  id: ReactionId;
  name: string;
  condition: string;
  effect: string;
  /** 상쇄 반응(배치 실수 경고용) */
  counter?: boolean;
}

export const REACTION_TABLE: ReactionDef[] = [
  { id: "electrocute", name: "감전", condition: "젖음 + 전기 피해", effect: "피해 ×2.5, 같은 웅덩이·60px 안 젖은 적 전파, 0.6초 기절, 젖음 소모" },
  { id: "ignite", name: "발화", condition: "기름(상태·장판) + 불", effect: "장판 전체 폭발 40 + 화상, 장판 소모" },
  { id: "freeze", name: "빙결", condition: "젖음 + 냉기", effect: "2초 정지" },
  { id: "shatter", name: "파쇄", condition: "빙결 중 충격 피해", effect: "피해 ×2, 빙결 해제" },
  { id: "gasExplosion", name: "가스 폭발", condition: "독구름 + 불", effect: "구름 범위 폭발 60, 남은 독 피해 즉시" },
  { id: "evaporate", name: "증발", condition: "젖음 + 불", effect: "젖음 제거, 증기 4초", counter: true },
  { id: "fall", name: "낙하", condition: "강제 이동 중 구덩이 진입", effect: "일반 즉사 · 특성 40% · 보스 10% + 3초 정지" },
  { id: "wallSlam", name: "벽꿍", condition: "밀침이 벽에 막힘", effect: "남은 거리 × 0.6 피해 + 0.8초 기절" },
  { id: "bowling", name: "볼링", condition: "날아간 적이 다른 적과 충돌", effect: "둘 다 남은 거리 × 0.3 + 0.5초 넘어짐, 맞은 적도 밀려남" },
  { id: "weakpoint", name: "약점 공략", condition: "정지 상태 적에게 낙석·몬스터 공격", effect: "피해 ×1.5 (빙결은 파쇄 우선)" },
];

export const REACTION_NAME: Record<ReactionId, string> = Object.fromEntries(
  REACTION_TABLE.map((r) => [r.id, r.name]),
) as Record<ReactionId, string>;

/** 반응·상태 수치 (SPEC §4.1~4.3 초기값) */
export const TUNING = {
  status: {
    wet: 6,
    oil: 8,
    cold: 3,
    poison: 5,
    burn: 3,
  } satisfies Partial<Record<StatusKind, number>>,
  oilSlow: 0.2,
  coldSlow: 0.4,
  poisonDps: 4,
  burnDps: 8,

  electrocute: { mult: 2.5, spread: 60, stun: 0.6 },
  ignite: { damage: 40 },
  freeze: { duration: 2 },
  shatter: { mult: 2 },
  gasExplosion: { damage: 60 },
  evaporate: { steam: 4 },
  fall: { traitPct: 0.4, bossPct: 0.1, bossStun: 3 },
  wallSlam: { perPx: 0.6, stun: 0.8, spikeMult: 2 },
  bowling: { perPx: 0.3, knockdown: 0.5, transfer: 0.8, keep: 0.5 },
  weakpoint: { mult: 1.5 },

  /** 밀집 보너스: 폭발형 함정이 한 번에 맞힌 적 1명당 +15% (최대 +120%) — 첫 1명은 기준 */
  crowd: { perTarget: 0.15, max: 1.2 },
  chain: { window: 1.5, perStep: 0.1, max: 1, goldPerStep: 0.05 },

  /** 강제 이동 속도 px/s */
  pushSpeed: 420,
  flingSpeed: 520,
  pullSpeed: 110,
} as const;
