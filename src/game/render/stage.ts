/**
 * PixiJS 스테이지 — sim 상태(맵)를 읽어 그리기만 한다. 클라이언트 전용 (동적 import).
 * 1단계: 통로·입구·코어만 도형으로. 스프라이트·조명·이펙트는 3단계 (SPEC §13).
 */
import { Application, Container, Graphics, Text } from "pixi.js";
import { WORLD_H, WORLD_W } from "@/game/data/maps";
import { buildMap } from "@/game/sim/nav";
import type { MapDef } from "@/game/sim/types";

export interface Stage {
  app: Application;
  world: Container;
  destroy: () => void;
}

const COLORS = {
  rock: 0x0f1424,
  rockEdge: 0x1b2340,
  floor: 0x2a3456,
  floorLine: 0x3c4a78,
  wall: 0x7d8cc4,
  entrance: 0x5fe3ff,
  core: 0xff7a3d,
};

export async function createStage(host: HTMLElement, mapDef: MapDef, size: { width: number; height: number }): Promise<Stage> {
  const app = new Application();
  await app.init({
    width: size.width,
    height: size.height,
    background: COLORS.rock,
    antialias: true,
    // 뷰포트 CSS scale 만큼 해상도를 올려 흐릿하지 않게
    resolution: Math.min(3, (window.devicePixelRatio || 1) * Math.max(1, window.innerWidth / 720)),
    autoDensity: true,
  });
  app.canvas.style.display = "block";
  host.appendChild(app.canvas);

  const map = buildMap(mapDef);
  const world = new Container();
  const s = Math.min(size.width / WORLD_W, size.height / WORLD_H);
  world.scale.set(s);
  world.position.set((size.width - WORLD_W * s) / 2, (size.height - WORLD_H * s) / 2);
  app.stage.addChild(world);

  // 바위 배경 테두리
  world.addChild(new Graphics().rect(0, 0, WORLD_W, WORLD_H).fill(COLORS.rock).stroke({ width: 3, color: COLORS.rockEdge }));

  // 통로 바닥
  const pts = map.polygon.flatMap((p) => [p.x, p.y]);
  world.addChild(new Graphics().poly(pts).fill(COLORS.floor));

  // 중심선 (흐린 점선 대신 얇은 선)
  const center = new Graphics();
  map.center.forEach((p, i) => (i === 0 ? center.moveTo(p.x, p.y) : center.lineTo(p.x, p.y)));
  center.stroke({ width: 2, color: COLORS.floorLine, alpha: 0.6 });
  world.addChild(center);

  // 벽
  const walls = new Graphics();
  for (const [a, b] of map.walls) walls.moveTo(a.x, a.y).lineTo(b.x, b.y);
  walls.stroke({ width: 4, color: COLORS.wall, cap: "round" });
  world.addChild(walls);

  // 입구 · 코어
  const start = map.center[0];
  const end = map.center[map.center.length - 1];
  world.addChild(new Graphics().circle(Math.max(start.x, 24), start.y, 18).fill({ color: COLORS.entrance, alpha: 0.25 }).stroke({ width: 3, color: COLORS.entrance }));
  world.addChild(new Graphics().circle(Math.min(end.x, WORLD_W - 30), end.y, 26).fill({ color: COLORS.core, alpha: 0.35 }).stroke({ width: 4, color: COLORS.core }));

  const label = (text: string, x: number, y: number, color: number) => {
    const t = new Text({ text, style: { fill: color, fontSize: 22, fontWeight: "700", fontFamily: "system-ui, sans-serif" } });
    t.anchor.set(0.5);
    t.position.set(x, y);
    world.addChild(t);
  };
  label("입구", Math.max(start.x, 24) + 20, start.y - 52, COLORS.entrance);
  label("코어", Math.min(end.x, WORLD_W - 30) - 10, end.y - 58, COLORS.core);
  label(mapDef.name, WORLD_W / 2, WORLD_H - 28, 0x6b78a8);

  return {
    app,
    world,
    destroy: () => app.destroy({ removeView: true }, { children: true }),
  };
}
