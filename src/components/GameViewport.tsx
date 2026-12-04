"use client";

import { useEffect, useState, type ReactNode } from "react";
import { guardTouchGestures, rescueTaps } from "@/lib/touch";

/** UI 가상 좌표 (SPEC §2) */
export const UI_W = 720;
export const UI_H = 405;

/**
 * 16:9 레터박스 + 720x405 가상 좌표를 화면에 맞춰 CSS scale. safe-area 안쪽 기준.
 * 모바일 제스처 차단·탭 보정(부록 B)을 여기서 켠다.
 */
export default function GameViewport({ children }: { children: ReactNode }) {
  const [scale, setScale] = useState(0);

  useEffect(() => {
    const offGestures = guardTouchGestures();
    const offTaps = rescueTaps();
    const probe = document.createElement("div");
    probe.style.cssText =
      "position:fixed;inset:0;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);visibility:hidden;pointer-events:none";
    document.body.appendChild(probe);
    const fit = () => {
      const cs = getComputedStyle(probe);
      const w = window.innerWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const h = window.innerHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      setScale(Math.max(0.1, Math.min(w / UI_W, h / UI_H)));
    };
    fit();
    window.addEventListener("resize", fit);
    window.visualViewport?.addEventListener("resize", fit);
    return () => {
      offGestures();
      offTaps();
      probe.remove();
      window.removeEventListener("resize", fit);
      window.visualViewport?.removeEventListener("resize", fit);
    };
  }, []);

  return (
    <div className="fixed inset-0 flex h-dvh w-screen select-none items-center justify-center overflow-hidden bg-void">
      <div
        className="relative shrink-0 overflow-hidden bg-dungeon-900"
        style={{ width: UI_W, height: UI_H, transform: `scale(${scale})`, opacity: scale ? 1 : 0 }}
      >
        {children}
      </div>
      <div className="rotate-hint fixed inset-0 z-50 flex-col items-center justify-center gap-3 bg-void text-center text-sm text-white/80">
        <div className="text-4xl">⟳</div>
        <p>화면을 가로로 돌려 주세요</p>
      </div>
    </div>
  );
}
