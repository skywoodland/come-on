"use client";

import { useEffect, useState } from "react";
import { useGame, type Scene } from "@/store/game";
import TitleScene from "./scenes/TitleScene";
import BuildScene from "./scenes/BuildScene";

const FADE_MS = 200;

/** 전역 씬 머신. 씬 전환 0.2초 페이드 (SPEC §1.3) */
export default function SceneRouter() {
  const scene = useGame((s) => s.scene);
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
      {shown === "BUILD" && <BuildScene />}
      {shown !== "TITLE" && shown !== "BUILD" && (
        <div className="flex h-full items-center justify-center text-white/60">{shown} — 준비 중</div>
      )}
    </div>
  );
}
