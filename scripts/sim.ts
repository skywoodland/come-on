/**
 * 화면 없이 시뮬레이션 검증 — `npm run sim`
 *
 * 1. SPEC §4.4 레시피 6종을 시험장 맵에 배치하고 모험가 무리를 통과시켜, 의도한 반응이 실제로 일어나는지 확인
 * 2. 같은 시드로 두 번 돌려 이벤트 로그가 완전히 같은지(결정성) 확인
 *
 * 실패가 하나라도 있으면 종료 코드 1.
 * 3. SPEC §9 난이도 기준선: 지층 1 맵에서 용량 7 배치 3종으로 4웨이브를 돌려 남은 코어를 보고 (실패로 치지 않음 — 밸런스 참고용)
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MAP_STRATUM1, MAP_TESTBED } from "../src/game/data/maps";
import { REACTION_NAME } from "../src/game/data/reactions";
import { buildMap, createWorld, fireTrap, manualHits, manualReady, DT, floorPoint, placeMonster, placeTrap, planWave, run, spawnAdventurer, startWave, step, stepWave, wallAnchor, waveResult, WAVES_PER_STRATUM } from "../src/game/sim";
import type { AdventurerId, PieceId, PlacedPiece, ReactionId, SimEvent, World } from "../src/game/sim";

// 시험장: 직선 통로, 중심 y=260, 벽 y=200(왼쪽=위) / 320(오른쪽=아래). 진행도 s = x + 20
const S = (x: number) => x + 20;

type ReactionEvent = Extract<SimEvent, { type: "reaction" }>;

interface Spawn {
  at: number; // 초
  type: AdventurerId;
  lane: number; // 중심선 법선 오프셋 (+ = 위)
  hpScale?: number;
}

/** 대열 스폰: rows × lanes, 줄 간격(초) */
function formation(count: number, lanes: number[], rowGap: number, type: AdventurerId = "warrior", hpScale = 1): Spawn[] {
  const out: Spawn[] = [];
  for (let i = 0; i < count; i++) out.push({ at: Math.floor(i / lanes.length) * rowGap, type, lane: lanes[i % lanes.length], hpScale });
  return out;
}

interface Recipe {
  name: string;
  flow: string;
  seconds: number;
  setup: (w: World) => void;
  spawns: Spawn[];
  check: (w: World, r: Report) => { pass: boolean; detail: string };
}

interface Report {
  reactions: ReactionEvent[];
  count: (id: ReactionId) => number;
  kills: number;
  leaks: number;
  maxChain: number;
  trapNotes: (trapType: string) => string[];
}

function report(w: World): Report {
  const reactions = w.events.filter((e): e is ReactionEvent => e.type === "reaction");
  return {
    reactions,
    count: (id) => reactions.filter((r) => r.reaction === id).length,
    kills: w.events.filter((e) => e.type === "death").length,
    leaks: w.events.filter((e) => e.type === "leak").length,
    maxChain: w.chain.max,
    trapNotes: (trapType) =>
      w.events.flatMap((e) => (e.type === "trap" && e.trapType === trapType && e.note ? [e.note] : [])),
  };
}

function simulate(recipe: Recipe, seed: string): World {
  const w = createWorld(MAP_TESTBED, seed);
  recipe.setup(w);
  const pending = [...recipe.spawns].sort((a, b) => a.at - b.at);
  const ticks = Math.round(recipe.seconds / DT);
  for (let i = 0; i < ticks; i++) {
    while (pending.length && pending[0].at <= w.time + 1e-9) {
      const s = pending.shift()!;
      spawnAdventurer(w, s.type, floorPoint(w.map, 2, s.lane), { hpScale: s.hpScale });
    }
    step(w);
  }
  return w;
}

const L = (w: World, x: number) => wallAnchor(w.map, S(x), "left"); // 위 벽, 아래를 향함
const R = (w: World, x: number) => wallAnchor(w.map, S(x), "right"); // 아래 벽, 위를 향함
const F = (w: World, x: number, offset = 0) => floorPoint(w.map, S(x), offset);

const recipes: Recipe[] = [
  {
    name: "감전 풀",
    flow: "급수관 → 무리가 웅덩이 통과 → 전기 코일 방전 → 전원 감전",
    seconds: 20,
    setup: (w) => {
      const pipe = L(w, 400);
      placeTrap(w, "waterPipe", pipe.pos, pipe.facing);
      const coil = R(w, 500);
      placeTrap(w, "coil", coil.pos, coil.facing);
    },
    spawns: formation(6, [30, 0, -30], 0.45),
    check: (_w, r) => {
      const shocks = r.reactions.filter((e) => e.reaction === "electrocute");
      const best = Math.max(0, ...shocks.map((e) => e.targets.length));
      return { pass: best >= 4, detail: `감전 ${shocks.length}회, 한 번에 최대 ${best}명 (기준 ≥4)` };
    },
  },
  {
    name: "낭떠러지",
    flow: "거미줄(정지) → 압착 벽 → 구덩이",
    seconds: 20,
    setup: (w) => {
      const spider = L(w, 620);
      placeMonster(w, "spider", spider.pos);
      const crusher = L(w, 560);
      placeTrap(w, "crusher", crusher.pos, crusher.facing);
      placeTrap(w, "pit", F(w, 560, -30));
    },
    spawns: formation(6, [30, 0, -30], 0.45),
    check: (w, r) => {
      const rooted = new Set(w.events.flatMap((e) => (e.type === "status" && e.status === "root" ? [e.target] : [])));
      const falls = r.reactions.filter((e) => e.reaction === "fall");
      const rootedFalls = falls.filter((e) => e.targets.some((t) => rooted.has(t))).length;
      return {
        pass: falls.length >= 1 && rootedFalls >= 1,
        detail: `낙하 ${falls.length}회 (그중 거미줄에 묶였던 적 ${rootedFalls}), 처치 ${r.kills}`,
      };
    },
  },
  {
    name: "볼링장",
    flow: "소용돌이(밀집) → 스프링으로 한 명 튕김 → 볼링 연쇄 → 벽꿍",
    seconds: 20,
    setup: (w) => {
      placeTrap(w, "vortex", F(w, 500));
      placeTrap(w, "spring", F(w, 470, 22), { x: 0.35, y: 1 });
    },
    spawns: formation(8, [36, 12, -12, -36], 0.35),
    check: (_w, r) => {
      const bowl = r.count("bowling");
      const slam = r.count("wallSlam");
      return {
        pass: bowl >= 2 && slam >= 1,
        detail: `볼링 ${bowl}회, 벽꿍 ${slam}회, 최고 연쇄 ${r.maxChain}`,
      };
    },
  },
  {
    name: "화약고",
    flow: "기름통 + 독버섯 겹치기 → 화염 포탑 → 발화 + 가스 폭발",
    seconds: 20,
    setup: (w) => {
      placeTrap(w, "oilBarrel", F(w, 400, 0));
      placeTrap(w, "poisonShroom", F(w, 440, 0));
      const turret = R(w, 500);
      placeTrap(w, "flameTurret", turret.pos, turret.facing);
    },
    spawns: formation(6, [30, 0, -30], 0.45),
    check: (_w, r) => {
      const ig = r.count("ignite");
      const gas = r.count("gasExplosion");
      return {
        pass: ig >= 1 && gas >= 1 && r.maxChain >= 2,
        detail: `발화 ${ig}회, 가스 폭발 ${gas}회, 최고 연쇄 ${r.maxChain}, 처치 ${r.kills}`,
      };
    },
  },
  {
    name: "얼음 망치",
    flow: "급수관 → 냉기 분사구(빙결) → 오우거 강타(파쇄) → 벽꿍",
    seconds: 25,
    setup: (w) => {
      const pipe = L(w, 380);
      placeTrap(w, "waterPipe", pipe.pos, pipe.facing);
      const vent = R(w, 540);
      placeTrap(w, "frostVent", vent.pos, vent.facing);
      placeMonster(w, "ogre", F(w, 540, 0));
    },
    // 파쇄 한 방에 죽지 않도록 지층 2 수준 체력 (SPEC §9: w=5 → HP ×2)
    spawns: formation(6, [30, 0, -30], 0.45, "warrior", 2),
    check: (_w, r) => {
      const fr = r.count("freeze");
      const sh = r.reactions.filter((e) => e.reaction === "shatter");
      const slams = r.reactions.filter((e) => e.reaction === "wallSlam");
      // 같은 대상이 파쇄 직후(1초 안) 벽꿍
      const combo = sh.filter((s) => slams.some((b) => b.targets[0] === s.targets[0] && b.t >= s.t && b.t - s.t <= 30)).length;
      return {
        pass: fr >= 1 && sh.length >= 1 && combo >= 1,
        detail: `빙결 ${fr}회, 파쇄 ${sh.length}회, 파쇄→벽꿍 ${combo}회, 최고 연쇄 ${r.maxChain}`,
      };
    },
  },
  {
    name: "밀집 지뢰",
    flow: "기름(둔화) + 소용돌이 → 지뢰 1개로 8명 (+105%)",
    seconds: 20,
    setup: (w) => {
      placeTrap(w, "oilBarrel", F(w, 300, 0));
      placeTrap(w, "vortex", F(w, 480));
      placeTrap(w, "mine", F(w, 480));
    },
    spawns: formation(8, [36, 12, -12, -36], 0.35),
    check: (_w, r) => {
      const notes = r.trapNotes("mine").filter((n) => n.startsWith("폭발"));
      const hits = notes.map((n) => Number(/폭발 (\d+)명/.exec(n)?.[1] ?? 0));
      const best = Math.max(0, ...hits);
      return { pass: best >= 8, detail: `지뢰 ${notes.join(", ") || "미발동"}, 처치 ${r.kills} (기준 8명 +105%)` };
    },
  },
];

function digest(w: World): string {
  const s = JSON.stringify(w.events) + JSON.stringify(w.adventurers.map((a) => [a.id, a.pos, a.hp, a.alive]));
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  return h.toString(16).padStart(8, "0");
}

function summarize(r: Report): string {
  const counts = new Map<string, number>();
  for (const e of r.reactions) counts.set(REACTION_NAME[e.reaction], (counts.get(REACTION_NAME[e.reaction]) ?? 0) + 1);
  return [...counts].map(([k, v]) => `${k}×${v}`).join(" ");
}

let failed = 0;
console.log("come-on 시뮬레이션 검증 — SPEC §4.4 레시피 6종 (30Hz, 시드 고정)\n");

// 불변 규칙: src/game/sim 은 결정적·플랫폼 독립 (CLAUDE.md, 스타터 2.3)
{
  const dir = join(__dirname, "../src/game/sim");
  const banned = /Math\.random|Date\.now|new Date|performance\.|\bwindow\.|\bdocument\.|from "pixi|from "react/;
  const bad = readdirSync(dir).filter((f) => {
    const code = readFileSync(join(dir, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    return banned.test(code);
  });
  if (bad.length) failed++;
  console.log(`${bad.length ? "✖" : "✔"} sim 폴더 금지 API 검사 ${bad.length ? bad.join(", ") : "(Math.random·Date·브라우저·Pixi·React 없음)"}\n`);
}
for (const recipe of recipes) {
  const w1 = simulate(recipe, `recipe:${recipe.name}`);
  const w2 = simulate(recipe, `recipe:${recipe.name}`);
  const r = report(w1);
  const { pass, detail } = recipe.check(w1, r);
  const deterministic = digest(w1) === digest(w2);
  const ok = pass && deterministic;
  if (!ok) failed++;
  console.log(`${ok ? "✔" : "✖"} ${recipe.name} — ${recipe.flow}`);
  console.log(`    ${detail}`);
  console.log(`    반응: ${summarize(r) || "없음"} | 처치 ${r.kills}/${recipe.spawns.length}, 통과 ${r.leaks}, 코어 ${w1.coreHp}`);
  if (process.env.TRACE === recipe.name) {
    for (const e of w1.events) if (e.type !== "damage") console.log("      ", (e.t * DT).toFixed(2), JSON.stringify(e));
  }
  console.log(`    결정성: ${deterministic ? "같은 시드 2회 동일" : "✖ 불일치"} (${digest(w1)})\n`);
}

// 런 1회분 길이 성능 체크: 20명 × 60초
{
  const w = createWorld(MAP_TESTBED, "perf");
  for (let i = 0; i < 20; i++) spawnAdventurer(w, "warrior", floorPoint(w.map, 2 + (i % 5) * 10, ((i % 4) - 1.5) * 20));
  const t0 = performance.now();
  run(w, 60);
  const ms = performance.now() - t0;
  console.log(`성능: 20명 × 60초(1800틱) ${ms.toFixed(0)}ms (틱당 ${(ms / 1800).toFixed(3)}ms)`);
}

// SPEC §9 기준선 (지층 1만 있음 — 지층 2·3 은 아직 없다)
{
  console.log("\nSPEC §9 기준선 — 지층 1, 용량 7, 시드 3개 평균 (보스 통과 = 코어 -10)");
  const map = buildMap(MAP_STRATUM1);
  let uid = 1;
  const Wl = (type: PieceId, s: number, side: "left" | "right"): PlacedPiece => {
    const a = wallAnchor(map, s, side);
    return { uid: uid++, type, pos: a.pos, facing: a.facing };
  };
  // 바닥 조각 방향: 통로를 가로질러 먼 벽 쪽 (배치 화면 기본값과 같음)
  const Fl = (type: PieceId, s: number, off = 0): PlacedPiece => {
    const a = wallAnchor(map, s, off > 0 ? "left" : "right");
    return { uid: uid++, type, pos: floorPoint(map, s, off), facing: a.facing };
  };
  // 갈라진 회랑: 두 갈래가 모두 지나는 곳은 입구 쪽 목(s 70~190)과 코어 쪽 목(s 1110~1270)뿐
  const layouts: [string, PlacedPiece[]][] = [
    ["물의 군주 시작 조각만 (용량 5, 미끼 포함)", [Wl("waterPipe", 1130, "left"), Wl("coil", 1190, "right"), Fl("slime", 1175), Fl("bait", 1140)]],
    ["기폭만 (코일2·화염·지뢰)", [Wl("coil", 1120, "left"), Wl("coil", 1200, "right"), Wl("flameTurret", 150, "left"), Fl("mine", 1160)]],
    ["반응 1종 (감전 ×2 지대)", [Wl("waterPipe", 1130, "left"), Wl("coil", 1190, "right"), Fl("slime", 1175), Wl("waterPipe", 110, "left"), Wl("coil", 170, "right")]],
    ["반응 2종+ (감전 + 미끼로 세우고 지뢰 + 벽꿍)", [Wl("waterPipe", 1130, "left"), Wl("coil", 1190, "right"), Fl("slime", 1175), Fl("bait", 1140), Fl("mine", 1220), Fl("spring", 140, 25)]],
  ];
  for (const manualBot of [false, true]) {
  console.log(manualBot ? "  ── 수동 발동 (봇: 맞으면 바로 누름) ──" : "  ── 자동 발동 ──");
  for (const [name, layout] of layouts) {
    const lines: string[] = [];
    let coreSum = 0;
    let clears = 0;
    for (const seed of ["a", "b", "c"]) {
      let core = 15;
      const per: string[] = [];
      for (let w = 0; w < WAVES_PER_STRATUM && core > 0; w++) {
        const r0 = startWave(MAP_STRATUM1, layout, planWave(w, seed), seed, core, manualBot);
        while (!r0.done) {
          // 수동 모드 봇: 준비된 수동 함정을 "맞는 순간" 바로 누른다 (사람이 낼 수 있는 하한 근사)
          if (manualBot) for (const t of r0.world.traps) if (manualReady(t) && manualHits(r0.world, t) > 0) fireTrap(r0.world, t.id);
          stepWave(r0);
        }
        const r = waveResult(r0);
        core -= r.coreDamage;
        per.push(`${r.kills}/${r.kills + r.leaks}${r.bossKilled ? "★" : ""}`);
      }
      coreSum += Math.max(0, core);
      if (core > 0) clears++;
      lines.push(`${seed}: 처치/인원 ${per.join(" ")} → 코어 ${core}`);
    }
    console.log(`  ${name}: 클리어 ${clears}/3, 평균 남은 코어 ${(coreSum / 3).toFixed(1)}`);
    console.log(`      ${lines.join(" | ")}`);
  }
  }
}

console.log(failed === 0 ? "\n결과: 전부 통과" : `\n결과: 실패 ${failed}건`);
process.exit(failed === 0 ? 0 : 1);
