import { MAP_STRATUM1 } from "../src/game/data/maps";
import { buildMap, floorPoint, wallAnchor, planWave, startWave, stepWave, waveResult, WAVES_PER_STRATUM } from "../src/game/sim";
import type { PlacedPiece, PieceId } from "../src/game/sim";
const map = buildMap(MAP_STRATUM1);
console.log("total", map.totalLength);
let uid = 1;
const W = (type: PieceId, s: number, side: "left" | "right"): PlacedPiece => { const a = wallAnchor(map, s, side); return { uid: uid++, type, pos: a.pos, facing: a.facing }; };
const F = (type: PieceId, s: number, off = 0, facing = { x: 1, y: 0 }): PlacedPiece => ({ uid: uid++, type, pos: floorPoint(map, s, off), facing });
const layouts: Record<string, PlacedPiece[]> = {
  starter: [W("waterPipe", 520, "left"), W("coil", 600, "right"), F("slime", 640)],
  detonate: [W("coil", 500, "left"), W("coil", 700, "right"), W("flameTurret", 850, "left"), F("mine", 600)],
  twoReactions: [W("waterPipe", 520, "left"), W("coil", 600, "right"), W("crusher", 880, "right"), F("pit", 880, 30), ],
  oneReaction: [W("waterPipe", 520, "left"), W("coil", 600, "right"), F("slime", 640), W("waterPipe", 900, "right"), W("coil", 960, "left")],
};
for (const [name, layout] of Object.entries(layouts)) {
  let core = 15;
  const out: string[] = [];
  for (let w = 0; w < WAVES_PER_STRATUM; w++) {
    const run = startWave(MAP_STRATUM1, layout, planWave(w, "s"), "s", core);
    while (!run.done) stepWave(run);
    const r = waveResult(run);
    core -= r.coreDamage;
    const boss = run.world.adventurers.find((a) => a.isBoss);
    out.push(`${boss ? "bossHP " + Math.round(boss.hp) + " " : ""}w${w + 1}: kill ${r.kills} leak ${r.leaks} chain ${r.maxChain} gold ${r.gold} ${r.grade} t=${run.world.time.toFixed(0)}s ${JSON.stringify(r.reactions)}`);
    if (core <= 0) break;
  }
  console.log(name, "core", core, "\n  " + out.join("\n  "));
}
