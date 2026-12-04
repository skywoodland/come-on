"use client";

import { REACTION_NAME } from "@/game/data/reactions";
import { pieceDef, pieceName } from "@/game/placement";
import { REROLL_COST, useGame } from "@/store/game";

const ROLE_BG = { setup: "bg-role-setup", move: "bg-role-move", detonate: "bg-role-detonate" } as const;
const ROLE_TEXT = { setup: "text-role-setup", move: "text-role-move", detonate: "text-role-detonate" } as const;
const ROLE_NAME = { setup: "세팅", move: "이동", detonate: "기폭" } as const;

/** 웨이브 결산 + 보상 3택 1 (SPEC §1.2) */
export default function RewardPanel() {
  const run = useGame((s) => s.run)!;
  const pick = useGame((s) => s.pickReward);
  const reroll = useGame((s) => s.reroll);
  const last = run.results[run.results.length - 1];
  if (!last) return null;
  const reactions = Object.entries(last.reactions).filter(([k]) => k !== "evaporate");
  return (
    <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-black/70 px-4">
      <div className="flex items-baseline gap-3">
        <span className="text-[18px] font-black">웨이브 {run.wave + 1} 결산</span>
        <span className={`text-[26px] font-black ${last.grade === "S" ? "text-role-move" : last.grade === "A" ? "text-spark" : "text-white/80"}`}>{last.grade}</span>
      </div>
      <div className="flex flex-wrap justify-center gap-x-3 text-[12px] text-white/75">
        <span>처치 {last.kills}</span>
        <span className={last.leaks ? "text-role-detonate" : ""}>통과 {last.leaks}</span>
        <span>최고 연쇄 {last.maxChain}</span>
        <span className="text-[#ffd76a]">+{last.gold}골드</span>
        <span>{reactions.length ? reactions.map(([k, n]) => `${REACTION_NAME[k as keyof typeof REACTION_NAME]}×${n}`).join(" ") : "반응 없음"}</span>
      </div>
      <div className="mt-1 text-[12px] text-white/60">조각 하나를 고르세요</div>
      <div className="flex gap-2">
        {run.rewardChoices.map((t, i) => {
          const def = pieceDef(t);
          return (
            <button
              key={`${t}-${i}`}
              type="button"
              onClick={() => pick(t)}
              className="relative flex h-[118px] w-[150px] flex-col items-start rounded-xl border border-white/15 bg-dungeon-700 p-2 pt-3 text-left active:scale-95"
            >
              <span className={`absolute left-0 top-0 h-1.5 w-full rounded-t-xl ${ROLE_BG[def.role]}`} />
              <span className={`text-[10px] ${ROLE_TEXT[def.role]}`}>{ROLE_NAME[def.role]} · 용량 {def.cost}</span>
              <span className="text-[15px] font-bold">{pieceName(t)}</span>
              <span className="mt-1 text-[11px] leading-snug text-white/65">{def.summary}</span>
            </button>
          );
        })}
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={reroll}
          disabled={run.rerollUsed || run.gold < REROLL_COST}
          className="h-9 rounded-lg border border-white/20 px-3 text-[12px] disabled:opacity-35"
        >
          다시 뽑기 ● {REROLL_COST}
        </button>
        <button type="button" onClick={() => pick(null)} className="h-9 rounded-lg px-3 text-[12px] text-white/50">
          건너뛰기
        </button>
      </div>
    </div>
  );
}
