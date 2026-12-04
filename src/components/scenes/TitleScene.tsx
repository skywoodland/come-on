"use client";

import { useGame } from "@/store/game";
import { unlockAudio } from "@/lib/sfx";

/** TITLE: [시작] 하나로 바로 첫 런. 이어하기·도감·설정은 이후 단계 (SPEC §1.3) */
export default function TitleScene() {
  const startRun = useGame((s) => s.startRun);
  return (
    <div className="relative flex h-full flex-col items-center justify-center overflow-hidden bg-[radial-gradient(ellipse_at_center,#1b2340_0%,#0f1424_55%,#0a0a0c_100%)]">
      <h1 className="text-[64px] font-black tracking-tight text-white drop-shadow-[0_0_18px_rgba(95,227,255,0.35)]">
        come<span className="text-ember">-</span>on
      </h1>
      <p className="mt-1 text-[13px] text-white/60">모험가가 내 연쇄 함정에 줄줄이 걸려드는 걸 지켜보자</p>

      <button
        type="button"
        onClick={() => {
          unlockAudio();
          startRun();
        }}
        className="mt-9 h-12 w-48 rounded-xl bg-ember text-lg font-bold text-void shadow-[0_4px_0_#a8431b] transition active:translate-y-[3px] active:shadow-[0_1px_0_#a8431b]"
      >
        시작
      </button>

      <div className="mt-4 flex gap-2 text-[12px]">
        {["이어하기", "도감", "설정"].map((label) => (
          <button key={label} type="button" disabled className="h-8 rounded-lg border border-white/10 px-4 text-white/30">
            {label}
          </button>
        ))}
      </div>

      <p className="absolute bottom-2 right-3 text-[10px] text-white/25">v0.2 · 회색 박스</p>
    </div>
  );
}
