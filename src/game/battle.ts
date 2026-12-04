/**
 * 전투 진행기 (클라이언트). 결정적 sim 을 고정 30Hz 로 돌리고, 렌더 보간·배속·슬로모션·조준 시간 감속을 맡는다.
 * 시간 배율은 "실제 시간 → 틱 수" 변환에만 쓰이므로 sim 결과(결정성)에 영향이 없다.
 */
import { DT } from "@/game/sim/world";
import { castPower, fireTrap } from "@/game/sim/tick";
import { planWave, startWave, stepWave, waveResult, type PlacedPiece, type WavePlan, type WaveRun, type WaveResult } from "@/game/sim/wave";
import type { MapDef, SimEvent, Vec2 } from "@/game/sim/types";

const MAX_STEPS_PER_FRAME = 8;

export class Battle {
  run: WaveRun;
  readonly preview: boolean;
  speed: 1 | 2 = 1;
  paused = false;
  aiming = false;
  /** 함정 버튼을 누르고 있는 동안 시간 0.5배 (SPEC §6.2) */
  holding = false;
  /** 플레이어 입력 기록 (틱, 함정 id) — 리플레이·데일리 검증용 */
  inputs: { tick: number; trap?: number; power?: Vec2 }[] = [];
  acc = 0;
  prevPos = new Map<number, Vec2>();
  private cursor = 0;
  /** 슬로모션 남은 실제 시간과 배율 */
  slowLeft = 0;
  slowFactor = 1;
  /** 10+ 연쇄 줌인 (0~1, 실제 시간으로 감소) */
  rage = 0;
  ended = false;
  /** 히트스톱 남은 실제 시간 (SPEC §13.3). 화면만 멈추고 sim 결정성에는 영향 없음 */
  hitstop = 0;

  constructor(mapDef: MapDef, layout: PlacedPiece[], w: number, seed: string, core: number, preview = false, manual = true) {
    this.preview = preview;
    const real = planWave(w, seed);
    const plan: WavePlan = preview
      ? {
          w,
          boss: false,
          // 다음 웨이브와 같은 성향으로 길을 고른다 (분산이면 둘로 나뉨)
          temper: real.temper,
          // 허수아비 3명: 죽지 않을 만큼 단단하게 (낙하는 그대로 보여 준다)
          entries: [-30, 0, 30].map((lane) => ({ at: 0, type: "warrior", lane, traits: [], boss: false, hpScale: 40, atkScale: 0, order: lane === 0 ? 1 : 0 })),
        }
      : real;
    this.run = startWave(mapDef, layout, plan, preview ? `${seed}:preview` : seed, core, manual);
  }

  get world() {
    return this.run.world;
  }

  get timeScale(): number {
    if (this.paused || this.hitstop > 0) return 0;
    let s = this.speed;
    if (this.slowLeft > 0) s *= this.slowFactor;
    if (this.aiming) s *= 0.3;
    else if (this.holding) s *= 0.5;
    return s;
  }

  /** 실제 경과 시간만큼 진행하고 새로 생긴 이벤트를 돌려준다 */
  update(realDt: number): SimEvent[] {
    const dt = Math.min(realDt, 0.1);
    this.slowLeft = Math.max(0, this.slowLeft - dt);
    this.hitstop = Math.max(0, this.hitstop - dt);
    this.rage = Math.max(0, this.rage - dt * 1.2);
    if (this.run.done) return this.drain();
    this.acc += dt * this.timeScale;
    let n = 0;
    while (this.acc >= DT && n < MAX_STEPS_PER_FRAME && !this.run.done) {
      this.prevPos.clear();
      for (const a of this.world.adventurers) this.prevPos.set(a.id, { ...a.pos });
      stepWave(this.run);
      this.acc -= DT;
      n++;
      if (this.world.coreHp <= 0 && !this.preview) this.run.done = true;
    }
    if (n === MAX_STEPS_PER_FRAME) this.acc = Math.min(this.acc, DT);
    const events = this.drain();
    for (const e of events) {
      if (e.type === "death") this.stop(0.04);
      if (e.type !== "reaction" || e.reaction === "evaporate") continue;
      this.stop(e.chain >= 3 ? 0.1 : 0.05);
      // 연쇄 연출 (SPEC §4.3): 3~4 슬로모션 0.4초, 10+ 0.6초 + 줌인
      if (e.chain >= 10) {
        this.slowLeft = 0.6;
        this.slowFactor = 0.3;
        this.rage = 1;
      } else if (e.chain >= 3 && e.chain <= 4) {
        this.slowLeft = Math.max(this.slowLeft, 0.4);
        this.slowFactor = 0.3;
      }
    }
    return events;
  }

  stop(sec: number): void {
    this.hitstop = Math.max(this.hitstop, sec);
  }

  private drain(): SimEvent[] {
    const ev = this.world.events;
    const out = ev.slice(this.cursor);
    this.cursor = ev.length;
    return out;
  }

  get alpha(): number {
    return Math.max(0, Math.min(1, this.acc / DT));
  }

  cast(pos: Vec2): boolean {
    const ok = castPower(this.world, pos);
    if (ok) this.inputs.push({ tick: this.world.tick, power: { ...pos } });
    return ok;
  }

  fire(trapId: number): boolean {
    const ok = fireTrap(this.world, trapId);
    if (ok) {
      this.inputs.push({ tick: this.world.tick, trap: trapId });
      this.stop(0.06);
    }
    return ok;
  }

  result(): WaveResult {
    return waveResult(this.run);
  }
}
