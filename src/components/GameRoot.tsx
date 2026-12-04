"use client";

import GameViewport from "./GameViewport";
import SceneRouter from "./SceneRouter";

export default function GameRoot() {
  return (
    <GameViewport>
      <SceneRouter />
    </GameViewport>
  );
}
