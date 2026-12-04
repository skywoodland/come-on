"use client";

import { useEffect, useRef } from "react";
import { TRAPS } from "@/game/data/traps";
import { MONSTERS } from "@/game/data/units";
import { MAP_STRATUM1 } from "@/game/data/maps";
import { useGame } from "@/store/game";
import { UI_H, UI_W } from "../GameViewport";

const HUD_H = 32;
const DOCK_H = 84;

/** 물의 군주 시작 조각 (SPEC §8) — 아직 배치는 안 된다 (2단계) */
const STARTER = [
  { name: TRAPS.waterPipe.name, role: TRAPS.waterPipe.role, cost: TRAPS.waterPipe.cost },
  { name: TRAPS.coil.name, role: TRAPS.coil.role, cost: TRAPS.coil.cost },
  { name: MONSTERS.slime.name, role: MONSTERS.slime.role, cost: MONSTERS.slime.cost },
];
const ROLE_COLOR = { setup: "bg-role-setup", move: "bg-role-move", detonate: "bg-role-detonate" } as const;

/** BUILD: HUD + 맵 + 도크. 맵은 PixiJS 로 그린다 (src/game/render) */
export default function BuildScene() {
  const go = useGame((s) => s.go);
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let disposed = false;
    let destroy: (() => void) | null = null;
    import("@/game/render/stage").then(async ({ createStage }) => {
      const stage = await createStage(el, MAP_STRATUM1, { width: UI_W, height: UI_H - HUD_H - DOCK_H });
      if (disposed) stage.destroy();
      else destroy = stage.destroy;
    });
    return () => {
      disposed = true;
      destroy?.();
    };
  }, []);

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center gap-4 bg-dungeon-800/90 px-3 text-[12px]" style={{ height: HUD_H }}>
        <span>
          <span className="text-ember">◆</span> 코어 15
        </span>
        <span className="text-white/70">지층 1 · 웨이브 1/4</span>
        <span className="text-[#ffd76a]">● 0</span>
        <span className="text-white/50">용량 0/7</span>
        <button type="button" onClick={() => go("TITLE")} className="ml-auto h-6 rounded px-2 text-white/50 active:text-white">
          ✕ 타이틀
        </button>
      </header>

      <div ref={host} data-raw-pointer className="relative min-h-0 flex-1" />

      <footer className="flex shrink-0 items-center gap-2 bg-dungeon-800/90 px-3" style={{ height: DOCK_H }}>
        {STARTER.map((p) => (
          <div key={p.name} className="relative flex h-[64px] w-[64px] flex-col items-center justify-end rounded-lg border border-white/10 bg-dungeon-700 pb-1.5">
            <span className={`absolute left-0 top-0 h-1.5 w-full rounded-t-lg ${ROLE_COLOR[p.role]}`} />
            <span className="absolute right-1 top-2 text-[10px] text-white/50">{p.cost}</span>
            <span className="text-[11px] font-medium">{p.name}</span>
          </div>
        ))}
        <p className="ml-2 text-[11px] leading-snug text-white/40">
          조각 배치는 다음 단계에서
          <br />
          (끌어다 놓기 · 연계 미리보기)
        </p>
        <button type="button" disabled className="ml-auto h-12 rounded-xl bg-white/10 px-5 text-sm font-bold text-white/30">
          웨이브 시작
        </button>
      </footer>
    </div>
  );
}
