"use client";

import { REACTION_NAME } from "@/game/data/reactions";
import { WAVES_PER_STRATUM } from "@/game/sim/wave";
import type { ReactionId } from "@/game/sim/types";
import { useGame } from "@/store/game";

/** RUN_RESULT: 결과 + [다시 도전] 한 번 탭 (SPEC §1.3, §0.2) */
export default function RunResultScene() {
  const run = useGame((s) => s.run);
  const startRun = useGame((s) => s.startRun);
  const go = useGame((s) => s.go);
  if (!run) return null;
  const win = run.outcome === "win";
  const cleared = run.results.filter((r, i) => i < run.results.length - 1 || win).length;
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-[radial-gradient(ellipse_at_center,#1b2340_0%,#0f1424_60%,#0a0a0c_100%)] px-6 text-center">
      <h2 className={`text-[40px] font-black ${win ? "text-role-move" : "text-role-detonate"}`}>{win ? "지층 1 돌파!" : "던전 함락"}</h2>
      <div className="flex gap-5 text-[13px] text-white/80">
        <span>클리어 웨이브 {cleared}/{WAVES_PER_STRATUM}</span>
        <span>최고 연쇄 {run.bestChain}</span>
        <span>남은 코어 {run.core}</span>
        <span className="text-[#ffd76a]">골드 {run.gold}</span>
      </div>
      <div className="flex flex-wrap justify-center gap-1.5 text-[12px]">
        <span className="text-white/50">발견한 반응</span>
        {run.discovered.length ? (
          run.discovered.map((r: ReactionId) => (
            <span key={r} className="rounded bg-white/10 px-1.5">
              {REACTION_NAME[r]}
            </span>
          ))
        ) : (
          <span className="text-white/40">없음</span>
        )}
      </div>
      <div className="text-[12px] text-white/45">
        웨이브별 등급 {run.results.map((r) => r.grade).join(" · ")}
      </div>
      <div className="mt-2 flex gap-3">
        <button
          type="button"
          onClick={startRun}
          className="h-12 w-44 rounded-xl bg-ember text-lg font-bold text-void shadow-[0_4px_0_#a8431b] active:translate-y-[3px] active:shadow-none"
        >
          다시 도전
        </button>
        <button type="button" onClick={() => go("TITLE")} className="h-12 rounded-xl border border-white/15 px-5 text-white/70">
          타이틀
        </button>
      </div>
    </div>
  );
}
