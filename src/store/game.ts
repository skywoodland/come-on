import { create } from "zustand";

/** 전역 씬 머신 (SPEC §1.3). URL 라우팅 없음 */
export type Scene = "TITLE" | "BUILD" | "WAVE" | "REWARD" | "SHOP" | "RUN_RESULT";

interface GameState {
  scene: Scene;
  go: (scene: Scene) => void;
}

export const useGame = create<GameState>((set) => ({
  scene: "TITLE",
  go: (scene) => set({ scene }),
}));
