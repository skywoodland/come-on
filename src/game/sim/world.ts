/**
 * 월드 생성과 개체 배치. 모든 배열은 생성(id) 순서를 유지해 순회 순서가 결정적이다.
 */
import { normalize, type Vec2 } from "@/lib/geometry";
import { TRAPS } from "@/game/data/traps";
import { ADVENTURER_RADIUS, ADVENTURERS, GOLD, MONSTERS } from "@/game/data/units";
import { buildMap, project } from "./nav";
import { hashSeed } from "./rng";
import type {
  Adventurer,
  AdventurerId,
  AdventurerTrait,
  MapDef,
  Monster,
  MonsterId,
  SimEvent,
  Terrain,
  TerrainKind,
  Trap,
  TrapId,
  World,
} from "./types";

export const TICK_HZ = 30;
export const DT = 1 / TICK_HZ;
export const START_CORE_HP = 15;

export function createWorld(mapDef: MapDef, seed: number | string): World {
  const s = hashSeed(seed);
  return {
    tick: 0,
    time: 0,
    seed: s,
    rngState: s,
    map: buildMap(mapDef),
    adventurers: [],
    monsters: [],
    traps: [],
    terrain: [],
    coreHp: START_CORE_HP,
    chain: { count: 0, timer: 0, max: 0 },
    events: [],
    nextId: 1,
    reactionDepth: 0,
    gold: 0,
    powerCooldown: 0,
    manual: false,
  };
}

export function emit(world: World, event: SimEvent): void {
  world.events.push(event);
}

export function placeTrap(world: World, type: TrapId, pos: Vec2, facing: Vec2 = { x: 1, y: 0 }): Trap {
  const trap: Trap = {
    id: world.nextId++,
    type,
    pos: { ...pos },
    facing: normalize(facing),
    cooldown: 0,
    active: 0,
    spent: false,
    fuse: -1,
    disarmed: false,
  };
  world.traps.push(trap);
  // 구덩이는 함정이자 상시 지형
  if (type === "pit") addTerrain(world, "pit", pos, TRAPS.pit.radius, Infinity, trap.id);
  return trap;
}

export function placeMonster(world: World, type: MonsterId, pos: Vec2): Monster {
  const def = MONSTERS[type];
  const m: Monster = {
    id: world.nextId++,
    type,
    pos: { ...pos },
    radius: def.radius,
    hp: def.hp,
    maxHp: def.hp,
    atk: def.atk,
    blockCount: def.blockCount,
    engageRange: def.engageRange,
    attackInterval: def.attackInterval,
    attackTimer: 0,
    hitCount: 0,
    abilityTimer: 0,
    alive: true,
  };
  world.monsters.push(m);
  return m;
}

export interface SpawnOptions {
  traits?: AdventurerTrait[];
  isBoss?: boolean;
  hpScale?: number;
  atkScale?: number;
  /** 걸을 경로 (갈림길 맵). 기본 0 */
  route?: number;
}

export function spawnAdventurer(world: World, type: AdventurerId, pos: Vec2, opts: SpawnOptions = {}): Adventurer {
  const def = ADVENTURERS[type];
  const traits = opts.traits ?? [];
  const hp = Math.round(def.hp * (opts.hpScale ?? 1));
  const route = Math.min(opts.route ?? 0, world.map.routes.length - 1);
  const { s, offset } = project(world.map, pos, route);
  let pushScale = def.pushScale;
  if (traits.includes("sturdy")) pushScale *= 0.5;
  if (opts.isBoss) pushScale = 0;
  const a: Adventurer = {
    id: world.nextId++,
    type,
    pos: { ...pos },
    radius: ADVENTURER_RADIUS,
    hp,
    maxHp: hp,
    atk: Math.round(def.atk * (opts.atkScale ?? 1)),
    speed: def.speed,
    traits,
    isBoss: opts.isBoss ?? false,
    pushScale,
    progress: s,
    lane: offset,
    status: {},
    forced: null,
    pull: null,
    engagedWith: null,
    attackTimer: 0,
    abilityTimer: def.abilityDelay ?? 0,
    route,
    loot: 0,
    disarmUsed: false,
    disarming: null,
    bounty: opts.isBoss ? GOLD.boss : traits.length > 0 ? GOLD.trait : GOLD.normal,
    alive: true,
    leaked: false,
  };
  world.adventurers.push(a);
  return a;
}

export function addTerrain(
  world: World,
  kind: TerrainKind,
  pos: Vec2,
  radius: number,
  duration: number,
  sourceTrap: number | null = null,
): Terrain {
  const t: Terrain = { id: world.nextId++, kind, pos: { ...pos }, radius, remaining: duration, sourceTrap };
  world.terrain.push(t);
  return t;
}

export function liveAdventurers(world: World): Adventurer[] {
  return world.adventurers.filter((a) => a.alive && !a.leaked);
}

export function findAdventurer(world: World, id: number): Adventurer | undefined {
  return world.adventurers.find((a) => a.id === id);
}
