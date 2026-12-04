"use client";

import { useEffect, useState } from "react";
import { useGame, type Scene } from "@/store/game";
import TitleScene from "./scenes/TitleScene";
import StratumScene from "./scenes/StratumScene";
import RunResultScene from "./scenes/RunResultScene";

const FADE_MS = 200;

/** BUILD·WAVE·REWARD 는 같은 맵 화면(Pixi 스테이지 유지) 위의 상태 전환이라 페이드하지 않는다 */
const STRATUM: Scene[] = ["BUILD", "WAVE", "REWARD"];
const group = (s: Scene): Scene => (STRATUM.includes(s) ? "BUILD" : s);

/** 전역 씬 머신. 씬 전환 0.2초 페이드 (SPEC §1.3) */
export default function SceneRouter() {
  const scene = useGame((s) => group(s.scene));
  const [shown, setShown] = useState<Scene>(scene);
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    if (scene === shown) return;
    const out = setTimeout(() => {
      setVisible(false);
    }, 0);
    const swap = setTimeout(() => {
      setShown(scene);
      setVisible(true);
    }, FADE_MS);
    return () => {
      clearTimeout(out);
      clearTimeout(swap);
    };
  }, [scene, shown]);

  return (
    <div className="absolute inset-0 transition-opacity ease-out" style={{ opacity: visible ? 1 : 0, transitionDuration: `${FADE_MS}ms` }}>
      {shown === "TITLE" && <TitleScene />}
      {shown === "BUILD" && <StratumScene />}
      {shown === "RUN_RESULT" && <RunResultScene />}
      {shown === "SHOP" && (
        <div className="flex h-full items-center justify-center text-white/60">{shown} — 준비 중</div>
      )}
    </div>
  );
}
