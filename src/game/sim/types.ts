/**
 * 시뮬레이션 공용 타입.
 * 이 폴더(src/game/sim)는 결정적이어야 한다: Math.random·Date·브라우저 API·Pixi·React import 금지.
 */
import type { Polygon, Vec2 } from "@/lib/geometry";

export type { Vec2 };

/** 피해 속성. 반응 판정은 속성으로만 한다 (확률 없음). */
export type DamageKind =
  | "physical" // 몬스터·모험가 일반 공격
  | "electric"
  | "fire"
  | "impact" // 충격: 밀침·낙석·폭발
  | "poison"
  | "true"; // 반응/지형 고정 피해 (추가 반응 없음)

/** 모험가 상태 (SPEC §4.1) */
export type StatusKind =
  | "wet"
  | "oil"
  | "cold"
  | "poison"
  | "burn"
  | "stun" // 기절
  | "frozen" // 빙결
  | "root" // 속박(거미줄)
  | "knockdown"; // 넘어짐(볼링)

/** 이동·공격 불가 상태 */
export const DISABLE_STATUSES: readonly StatusKind[] = ["stun", "frozen", "root", "knockdown"];

export type ReactionId =
  | "electrocute" // 감전
  | "ignite" // 발화
  | "freeze" // 빙결
  | "shatter" // 파쇄
  | "gasExplosion" // 가스 폭발
  | "evaporate" // 증발
  | "fall" // 낙하
  | "wallSlam" // 벽꿍
  | "bowling" // 볼링
  | "weakpoint"; // 약점 공략

export type Zone = "FLOOR" | "WALL" | "AIR" | "WALL_SPAN";

export type TrapId =
  | "waterPipe"
  | "oilBarrel"
  | "frostVent"
  | "poisonShroom"
  | "crusher"
  | "spring"
  | "vortex"
  | "pit"
  | "coil"
  | "flameTurret"
  | "mine"
  | "rockfall"
  | "bait"; // 금화 미끼

export type MonsterId = "slime" | "ogre" | "spider" | "goblinArsonist" | "iceSpirit" | "imp";

/** 배치 가능한 조각 = 함정 + 몬스터 */
export type PieceId = TrapId | MonsterId;

export type AdventurerId = "warrior" | "archer" | "priest" | "rogue" | "knight" | "mage" | "commander";

export type AdventurerTrait = "greedy" | "coward" | "waterproof" | "fireproof" | "sturdy";

/** 강제 이동 (밀침·튕김). 걷기와 별개로 처리되며, 이 동안 구덩이에 빠질 수 있다. */
export interface ForcedMove {
  dir: Vec2; // 단위 벡터
  remaining: number; // 남은 거리 px
  speed: number; // px/s
  kind: "push" | "fling" | "bowled";
  /** 이번 강제 이동에서 이미 볼링으로 부딪힌 상대 (중복 충돌 방지) */
  hit: number[];
}

export interface Adventurer {
  id: number;
  type: AdventurerId;
  pos: Vec2;
  radius: number;
  hp: number;
  maxHp: number;
  atk: number;
  speed: number;
  traits: AdventurerTrait[];
  isBoss: boolean;
  /** 밀침 거리 배율 (중갑 -50% → 0.5, 보스 면역 → 0) */
  pushScale: number;
  /** 통로 중심선 기준 진행 위치(px)와 선호 차선(중심선에서의 법선 오프셋) */
  progress: number;
  lane: number;
  status: Partial<Record<StatusKind, number>>; // 남은 초
  forced: ForcedMove | null;
  /** 끌어당김(소용돌이) 중심. 매 틱 갱신, 걷기 대신 끌려간다 */
  pull: { center: Vec2; speed: number } | null;
  engagedWith: number | null; // 저지한 몬스터 id
  attackTimer: number;
  /** 사제 회복·도적 해체 등 특수 행동 타이머 */
  abilityTimer: number;
  /** 도적: 이번 웨이브 해체를 이미 썼는지 / 해체 중인 함정 */
  disarmUsed: boolean;
  disarming: { trap: number; left: number } | null;
  /** 걷는 경로 (MapRuntime.routes 인덱스). 갈림길에서 개장 순간 정해진다 */
  route: number;
  /** 금화 미끼 줍기로 멈춰 있는 남은 초 */
  loot: number;
  /** 처치 골드 (연쇄 보너스 전) */
  bounty: number;
  alive: boolean;
  leaked: boolean;
}

export interface Monster {
  id: number;
  type: MonsterId;
  pos: Vec2;
  radius: number;
  hp: number;
  maxHp: number;
  atk: number;
  blockCount: number;
  engageRange: number;
  attackInterval: number;
  attackTimer: number;
  hitCount: number;
  /** 특수 능력 쿨다운 (거미줄 등) */
  abilityTimer: number;
  alive: boolean;
}

/** 배치된 함정. WALL 계열은 facing(통로 안쪽 방향)을 가진다. */
export interface Trap {
  id: number;
  type: TrapId;
  pos: Vec2;
  facing: Vec2; // 단위 벡터. FLOOR 조각은 스프링 방향 등 지정 방향
  cooldown: number; // 남은 쿨다운 초
  /** 지속 효과(냉기 분사 2초, 소용돌이 2초 등) 남은 시간 */
  active: number;
  /** 지뢰 등 웨이브당 1회 */
  spent: boolean;
  /** 지뢰 신관 남은 시간 (-1 = 대기) */
  fuse: number;
  /** 도적에게 해체됨 (이번 웨이브 동안 작동 안 함) */
  disarmed: boolean;
}

export type TerrainKind = "water" | "oil" | "poisonCloud" | "steam" | "pit";

export interface Terrain {
  id: number;
  kind: TerrainKind;
  pos: Vec2;
  radius: number;
  remaining: number; // Infinity = 상시 (구덩이)
  /** 독구름이 남은 시간 동안 줄 독 피해 계산용 등 */
  sourceTrap: number | null;
}

export interface MapDef {
  id: string;
  name: string;
  /** 통로 중심선 (입구 → 코어). filletPolyline 적용 전 꺾인 선. 경로 0 */
  path: Vec2[];
  /** 갈래 경로 (경로 1, 2 …). 같은 입구·코어를 공유하고 중간에서 갈라졌다 합류한다 (SPEC §2.1) */
  branches?: { name: string; path: Vec2[] }[];
  /** 경로 0 이름 (갈래가 있을 때 "위쪽 길" 등) */
  mainName?: string;
  width: number;
  filletRadius: number;
}

/** 경로 하나: 조밀한 중심선과 통로 다각형 */
export interface RouteRuntime {
  name: string;
  center: Vec2[];
  cum: number[];
  totalLength: number;
  polygon: Polygon;
  /** 경로 0에서 갈라지는/합류하는 진행도 (경로 0 자신은 -1) */
  forkS: number;
  mergeS: number;
}

/** 런타임 맵: 경로들 · 벽 선분(통로 합집합의 경계). center/cum/totalLength/polygon 은 경로 0 */
export interface MapRuntime {
  def: MapDef;
  routes: RouteRuntime[];
  center: Vec2[]; // 조밀한 중심선
  cum: number[]; // 중심선 누적 길이
  totalLength: number;
  polygon: Polygon;
  walls: [Vec2, Vec2][];
}

export type SimEvent =
  | {
      t: number; // tick
      type: "reaction";
      reaction: ReactionId;
      targets: number[];
      damage: number; // 대표 피해(1인 기준)
      chain: number;
      source: string;
    }
  | { t: number; type: "damage"; target: number; amount: number; kind: DamageKind; source: string }
  | { t: number; type: "death"; target: number; cause: string }
  | { t: number; type: "leak"; target: number; coreDamage: number }
  | { t: number; type: "trap"; trap: number; trapType: TrapId; note?: string }
  | { t: number; type: "status"; target: number; status: StatusKind; source: string }
  | { t: number; type: "heal"; source: number; targets: number[]; cleansed: number }
  | { t: number; type: "shot"; from: number; to: number; kind: "arrow" }
  | { t: number; type: "power"; pos: Vec2 }
  | { t: number; type: "monsterDeath"; target: number };

export interface ChainState {
  count: number;
  timer: number; // 남은 연쇄 유지 시간
  max: number;
}

export interface World {
  tick: number;
  time: number; // 초
  seed: number;
  rngState: number;
  map: MapRuntime;
  adventurers: Adventurer[];
  monsters: Monster[];
  traps: Trap[];
  terrain: Terrain[];
  coreHp: number;
  chain: ChainState;
  events: SimEvent[];
  nextId: number;
  /** 지금 처리 중인 반응 연쇄 깊이 (반응이 반응을 부를 때 무한 재귀 방지) */
  reactionDepth: number;
  /** 이번 웨이브에서 번 골드 (처치 × 연쇄 보너스) */
  gold: number;
  /** 주인 권능 남은 쿨다운 초 */
  powerCooldown: number;
  /** 수동 함정을 플레이어 입력으로만 발동 (false = 자동 발동 설정·헤드리스 검증) */
  manual: boolean;
}
