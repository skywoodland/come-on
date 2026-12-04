/**
 * PixiJS 스테이지 — 상태를 읽어 도형(원·사각형)으로 그리기만 한다. 클라이언트 전용 (동적 import).
 * 2단계 회색 박스: 아트 없음. 스프라이트·조명·이펙트 다듬기는 3단계 (SPEC §13).
 *
 * 매 프레임 draw(frame) 한 번. 정적인 맵만 처음에 한 번 그리고 나머지는 Graphics 를 비우고 다시 그린다.
 */
import { Application, Container, Graphics, Text } from "pixi.js";
import { WORLD_H, WORLD_W } from "@/game/data/maps";
import { REACTION_NAME } from "@/game/data/reactions";
import { TRAPS } from "@/game/data/traps";
import { buildMap } from "@/game/sim/nav";
import { pipePondCenter } from "@/game/sim/tick";
import { effectArea, pieceDef, trajectories, zoneOf, type Area, type Candidate, type ComboLink } from "@/game/placement";
import type { PlacedPiece } from "@/game/sim/wave";
import type { Adventurer, MapDef, MapRuntime, PieceId, ReactionId, SimEvent, StatusKind, Vec2, World } from "@/game/sim/types";

export const COLORS = {
  rock: 0x0f1424,
  rockEdge: 0x1b2340,
  floor: 0x2a3456,
  floorLine: 0x3c4a78,
  wall: 0x7d8cc4,
  entrance: 0x5fe3ff,
  core: 0xff7a3d,
  setup: 0x4c8dff,
  move: 0xffcc3d,
  detonate: 0xff4d5e,
  bad: 0xff3b3b,
};

export const REACTION_COLOR: Record<ReactionId, number> = {
  electrocute: 0x7fd4ff,
  ignite: 0xff8a3d,
  freeze: 0xaee8ff,
  shatter: 0xd0f4ff,
  gasExplosion: 0x9cff57,
  evaporate: 0x9aa3b8,
  fall: 0xc49bff,
  wallSlam: 0xffd23d,
  bowling: 0xff9ee0,
  weakpoint: 0xff6b6b,
};

export const ADV_COLOR: Record<string, number> = {
  warrior: 0xd8dce8,
  archer: 0x7ee081,
  priest: 0xfff2a8,
  rogue: 0xb48cff,
  knight: 0x9fb0c8,
  mage: 0xff9f6b,
  commander: 0xff4d5e,
};

const STATUS_COLOR: Partial<Record<StatusKind, number>> = {
  wet: 0x4c8dff,
  oil: 0x8a6a32,
  burn: 0xff7a3d,
  cold: 0x9fd8ff,
  poison: 0x9cff57,
  root: 0xffffff,
  stun: 0xffe066,
  frozen: 0xaee8ff,
  knockdown: 0x8a8a8a,
};

/** 조각 1글자 표시 (회색 박스용) */
export const PIECE_GLYPH: Record<PieceId, string> = {
  waterPipe: "물",
  oilBarrel: "기",
  frostVent: "냉",
  poisonShroom: "독",
  crusher: "압",
  spring: "스",
  vortex: "소",
  pit: "",
  coil: "전",
  flameTurret: "불",
  mine: "뢰",
  rockfall: "석",
  slime: "슬",
  ogre: "오",
  spider: "거",
  goblinArsonist: "고",
  iceSpirit: "얼",
  imp: "임",
};

const ROLE_COLOR = { setup: COLORS.setup, move: COLORS.move, detonate: COLORS.detonate } as const;

export interface Fx {
  kind: "text" | "ring" | "flash" | "line";
  pos: Vec2;
  to?: Vec2;
  color: number;
  text?: string;
  size?: number;
  age: number;
  life: number;
  radius?: number;
}

export interface Frame {
  mode: "build" | "wave";
  layout: PlacedPiece[];
  /** BUILD: 끌고 있는 조각 후보 */
  ghost: (Candidate & { finger: Vec2 }) | null;
  /** 옮기는 중인 조각 (원래 자리는 흐리게) */
  movingUid: number | null;
  selectedUid: number | null;
  links: ComboLink[];
  /** WAVE: 시뮬 월드 + 보간용 이전 위치 */
  world: World | null;
  prevPos: Map<number, Vec2> | null;
  alpha: number;
  aiming: boolean;
  aimPoint: Vec2 | null;
  powerRadius: number;
  follow: boolean;
  /** 10+ 연쇄 줌인 (0~1) */
  rageZoom: number;
  realDt: number;
}

export interface Stage {
  app: Application;
  map: MapRuntime;
  draw: (f: Frame) => void;
  /** 호스트 안 좌표(가상 px) → 월드 좌표 */
  toWorld: (x: number, y: number) => Vec2;
  /** 월드 → 호스트 안 좌표 */
  toHost: (p: Vec2) => Vec2;
  /** 반응·사망 등 이벤트를 이펙트로 */
  pushEvents: (events: SimEvent[], world: World) => void;
  clearFx: () => void;
  destroy: () => void;
}

class TextPool {
  private items: Text[] = [];
  private used = 0;
  constructor(private parent: Container) {}
  begin() {
    this.used = 0;
  }
  get(text: string, color: number, size: number, bold = true): Text {
    let t = this.items[this.used];
    if (!t) {
      t = new Text({ text, style: { fill: color, fontSize: size, fontWeight: bold ? "800" : "500", fontFamily: "system-ui, sans-serif", stroke: { color: 0x0a0a0c, width: 4 } } });
      t.anchor.set(0.5);
      this.parent.addChild(t);
      this.items.push(t);
    }
    this.used++;
    if (t.text !== text) t.text = text;
    if (t.style.fill !== color) t.style.fill = color;
    if (t.style.fontSize !== size) t.style.fontSize = size;
    t.visible = true;
    t.alpha = 1;
    t.scale.set(1);
    return t;
  }
  end() {
    for (let i = this.used; i < this.items.length; i++) this.items[i].visible = false;
  }
}

function dashed(g: Graphics, a: Vec2, b: Vec2, dash = 10, gap = 7) {
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  if (d < 1) return;
  const ux = (b.x - a.x) / d;
  const uy = (b.y - a.y) / d;
  for (let s = 0; s < d; s += dash + gap) {
    const e = Math.min(d, s + dash);
    g.moveTo(a.x + ux * s, a.y + uy * s).lineTo(a.x + ux * e, a.y + uy * e);
  }
}

function drawArea(g: Graphics, area: Area, color: number, fillAlpha: number, strokeAlpha: number) {
  if (area.shape === "circle") {
    g.circle(area.c.x, area.c.y, area.r).fill({ color, alpha: fillAlpha }).stroke({ width: 2, color, alpha: strokeAlpha });
  } else {
    const ang = Math.atan2(area.dir.y, area.dir.x);
    const h = (area.half * Math.PI) / 180;
    g.moveTo(area.o.x, area.o.y)
      .arc(area.o.x, area.o.y, area.r, ang - h, ang + h)
      .closePath()
      .fill({ color, alpha: fillAlpha })
      .stroke({ width: 2, color, alpha: strokeAlpha });
  }
}

function arrow(g: Graphics, a: Vec2, b: Vec2, color: number, alpha: number, width = 3) {
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  if (d < 4) return;
  const ux = (b.x - a.x) / d;
  const uy = (b.y - a.y) / d;
  g.moveTo(a.x, a.y).lineTo(b.x - ux * 6, b.y - uy * 6).stroke({ width, color, alpha });
  g.poly([b.x, b.y, b.x - ux * 12 - uy * 7, b.y - uy * 12 + ux * 7, b.x - ux * 12 + uy * 7, b.y - uy * 12 - ux * 7]).fill({ color, alpha });
}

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
  app.ticker.stop(); // 루프는 바깥(컨트롤러)이 돌린다

  const map = buildMap(mapDef);
  const world = new Container();
  const fit = Math.min(size.width / WORLD_W, size.height / WORLD_H);
  const fitPos = { x: (size.width - WORLD_W * fit) / 2, y: (size.height - WORLD_H * fit) / 2 };
  world.scale.set(fit);
  world.position.set(fitPos.x, fitPos.y);
  app.stage.addChild(world);

  // ── 정적 맵 ──
  const base = new Graphics();
  base.rect(0, 0, WORLD_W, WORLD_H).fill(COLORS.rock).stroke({ width: 3, color: COLORS.rockEdge });
  base.poly(map.polygon.flatMap((p) => [p.x, p.y])).fill(COLORS.floor);
  for (const [a, b] of map.walls) base.moveTo(a.x, a.y).lineTo(b.x, b.y);
  base.stroke({ width: 4, color: COLORS.wall, cap: "round" });
  const start = map.center[0];
  const end = map.center[map.center.length - 1];
  const corePos = { x: Math.min(end.x, WORLD_W - 30), y: end.y };
  base.circle(Math.max(start.x, 24), start.y, 18).fill({ color: COLORS.entrance, alpha: 0.25 }).stroke({ width: 3, color: COLORS.entrance });
  base.circle(corePos.x, corePos.y, 26).fill({ color: COLORS.core, alpha: 0.35 }).stroke({ width: 4, color: COLORS.core });
  world.addChild(base);

  const pathG = new Graphics();
  const rangeG = new Graphics();
  const terrainG = new Graphics();
  const pieceG = new Graphics();
  const entityG = new Graphics();
  const linkG = new Graphics();
  const fxG = new Graphics();
  const ghostG = new Graphics();
  world.addChild(pathG, terrainG, rangeG, pieceG, entityG, linkG, fxG, ghostG);
  const labels = new Container();
  world.addChild(labels);
  const texts = new TextPool(labels);

  const staticLabel = (text: string, x: number, y: number, color: number) => {
    const t = new Text({ text, style: { fill: color, fontSize: 22, fontWeight: "700", fontFamily: "system-ui, sans-serif" } });
    t.anchor.set(0.5);
    t.position.set(x, y);
    t.alpha = 0.8;
    world.addChild(t);
  };
  staticLabel("입구", Math.max(start.x, 24) + 20, start.y - 52, COLORS.entrance);
  staticLabel("코어", corePos.x - 10, corePos.y - 58, COLORS.core);

  let fx: Fx[] = [];
  const cam = { x: WORLD_W / 2, y: WORLD_H / 2, zoom: 1 };

  const advPos = (a: Adventurer, f: Frame): Vec2 => {
    const prev = f.prevPos?.get(a.id);
    if (!prev) return a.pos;
    return { x: prev.x + (a.pos.x - prev.x) * f.alpha, y: prev.y + (a.pos.y - prev.y) * f.alpha };
  };

  function updateCamera(f: Frame) {
    let tx = WORLD_W / 2;
    let ty = WORLD_H / 2;
    let tz = 1;
    if (f.mode === "wave" && f.world && f.follow) {
      const live = f.world.adventurers.filter((a) => a.alive && !a.leaked);
      if (live.length) {
        // 선두 무리 추적: 가장 앞선 모험가와 무리 중심의 중간
        let lead = live[0];
        let sx = 0;
        let sy = 0;
        for (const a of live) {
          if (a.progress > lead.progress) lead = a;
          sx += a.pos.x;
          sy += a.pos.y;
        }
        tx = (sx / live.length) * 0.5 + lead.pos.x * 0.5;
        ty = (sy / live.length) * 0.5 + lead.pos.y * 0.5;
        tz = 1.5;
      }
    }
    tz += f.rageZoom * 0.35;
    const k = Math.min(1, f.realDt * 4);
    cam.zoom += (tz - cam.zoom) * k;
    cam.x += (tx - cam.x) * k;
    cam.y += (ty - cam.y) * k;
    const s = fit * cam.zoom;
    // 맵 밖으로 벗어나지 않게
    const viewW = size.width / s;
    const viewH = size.height / s;
    const cx = viewW >= WORLD_W ? WORLD_W / 2 : Math.max(viewW / 2, Math.min(WORLD_W - viewW / 2, cam.x));
    const cy = viewH >= WORLD_H ? WORLD_H / 2 : Math.max(viewH / 2, Math.min(WORLD_H - viewH / 2, cam.y));
    world.scale.set(s);
    world.position.set(size.width / 2 - cx * s, size.height / 2 - cy * s);
  }

  function drawPiece(g: Graphics, p: { type: PieceId; pos: Vec2; facing: Vec2 }, alpha: number, state?: { dim?: boolean; hot?: boolean; off?: boolean; tint?: number }) {
    const def = pieceDef(p.type);
    const role = ROLE_COLOR[def.role];
    const isMonster = !(p.type in TRAPS);
    const color = state?.tint ?? role;
    const onWall = !isMonster && def.zones.includes("WALL") && (def.zones.length === 1 || zoneOf(p.type, p.pos, map) === "WALL");
    const a = alpha * (state?.dim ? 0.45 : 1);
    if (p.type === "pit") {
      g.circle(p.pos.x, p.pos.y, TRAPS.pit.radius).fill({ color: 0x05060a, alpha }).stroke({ width: 3, color: 0x5a4a80, alpha });
      g.circle(p.pos.x, p.pos.y, TRAPS.pit.radius - 8).fill({ color: 0x000000, alpha: alpha * 0.8 });
      return;
    }
    if (isMonster) {
      const r = p.type === "ogre" ? 20 : p.type === "spider" ? 14 : 16;
      const fill = p.type === "slime" ? 0x3fae6a : p.type === "ogre" ? 0x9a6a3a : 0x6b4f9a;
      g.circle(p.pos.x, p.pos.y, r).fill({ color: fill, alpha: a }).stroke({ width: 3, color, alpha: a });
    } else if (onWall) {
      // 벽 조각: 벽을 따라 놓인 판
      const ang = Math.atan2(p.facing.y, p.facing.x);
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      const pts = [
        [-6, -18],
        [10, -18],
        [10, 18],
        [-6, 18],
      ].flatMap(([x, y]) => [p.pos.x + x * cos - y * sin, p.pos.y + x * sin + y * cos]);
      g.poly(pts).fill({ color: 0x1a2038, alpha: a }).stroke({ width: 3, color, alpha: a });
    } else {
      g.roundRect(p.pos.x - 13, p.pos.y - 13, 26, 26, 6).fill({ color: 0x1a2038, alpha: a }).stroke({ width: 3, color, alpha: a });
    }
    if (p.type === "spring") arrow(g, p.pos, { x: p.pos.x + p.facing.x * 26, y: p.pos.y + p.facing.y * 26 }, COLORS.move, a, 3);
    if (state?.hot) g.circle(p.pos.x, p.pos.y, 22).stroke({ width: 3, color: 0xffffff, alpha: 0.7 });
    if (state?.off) {
      g.moveTo(p.pos.x - 12, p.pos.y - 12).lineTo(p.pos.x + 12, p.pos.y + 12).moveTo(p.pos.x + 12, p.pos.y - 12).lineTo(p.pos.x - 12, p.pos.y + 12).stroke({ width: 4, color: 0x888888, alpha: 0.9 });
    }
    const glyph = PIECE_GLYPH[p.type];
    if (glyph) {
      const t = texts.get(glyph, 0xffffff, 17);
      // 벽 조각 글자는 통로 쪽으로 살짝
      t.position.set(p.pos.x + (onWall ? p.facing.x * 2 : 0), p.pos.y + (onWall ? p.facing.y * 2 : 0));
      t.alpha = a;
    }
  }

  function drawBuildOverlays(f: Frame) {
    // 적 예상 경로: 흐린 점선 + 진행 화살표
    pathG.clear();
    for (let i = 0; i < map.center.length - 3; i += 3) dashed(pathG, map.center[i], map.center[i + 3], 9, 9);
    pathG.stroke({ width: 3, color: 0x9fb0ff, alpha: 0.28 });
    for (let s = 120; s < map.totalLength - 60; s += 200) {
      const i = Math.min(map.center.length - 2, Math.round(s / 8));
      arrow(pathG, map.center[i], map.center[i + 2], 0x9fb0ff, 0.35, 2);
    }

    // 범위: 전체 조각은 흐리게, 선택·고스트는 진하게
    for (const p of f.layout) {
      const area = effectArea(p);
      if (!area) continue;
      const strong = p.uid === f.selectedUid;
      if (p.uid === f.movingUid) continue;
      drawArea(rangeG, area, ROLE_COLOR[pieceDef(p.type).role], strong ? 0.16 : 0.05, strong ? 0.8 : 0.22);
    }

    // 밀침·튕김 궤적 (화살표 + 끝 지점 아이콘)
    const shown = f.layout.filter((p) => p.uid !== f.movingUid);
    const ghostPiece = f.ghost ? { uid: -1, type: f.ghost.type, pos: f.ghost.pos, facing: f.ghost.facing } : null;
    for (const t of trajectories(map, ghostPiece ? [...shown, ghostPiece] : shown)) {
      const strong = t.uid === -1 || t.uid === f.selectedUid;
      arrow(linkG, t.from, t.to, COLORS.move, strong ? 0.95 : 0.5, strong ? 4 : 3);
      if (t.end !== "none") {
        const label = t.end === "pit" ? "낙하" : "벽꿍";
        const c = t.end === "pit" ? REACTION_COLOR.fall : REACTION_COLOR.wallSlam;
        const tx = texts.get(label, c, strong ? 18 : 15);
        tx.position.set(t.to.x, t.to.y - 16);
        tx.alpha = strong ? 1 : 0.7;
      }
    }

    // 연계 선
    const focus = f.ghost ? -1 : f.selectedUid;
    for (const l of f.links) {
      const strong = focus !== null && (l.a === focus || l.b === focus);
      if (l.reaction === "fall" && l.label === "🕳 낙하") continue; // 궤적이 이미 보여 줌
      const c = l.warn ? 0x9aa3b8 : l.reaction === "hold" ? COLORS.move : REACTION_COLOR[l.reaction as ReactionId];
      dashed(linkG, l.from, l.to, l.warn ? 6 : 12, l.warn ? 8 : 6);
      linkG.stroke({ width: strong ? 5 : 3, color: c, alpha: strong ? 1 : 0.6 });
      const mid = { x: (l.from.x + l.to.x) / 2, y: (l.from.y + l.to.y) / 2 };
      linkG.circle(l.from.x, l.from.y, 4).circle(l.to.x, l.to.y, 4).fill({ color: c, alpha: strong ? 1 : 0.6 });
      const t = texts.get(l.label, c, strong ? 20 : 16);
      t.position.set(mid.x, mid.y - 4);
      t.alpha = strong ? 1 : 0.8;
    }
  }

  function drawGhost(f: Frame) {
    ghostG.clear();
    const gh = f.ghost;
    if (!gh) return;
    const c = gh.ok ? 0xffffff : COLORS.bad;
    const area = effectArea(gh);
    if (area) drawArea(ghostG, area, gh.ok ? ROLE_COLOR[pieceDef(gh.type).role] : COLORS.bad, 0.18, 0.9);
    // 바닥 마커 (실제 놓일 위치)
    ghostG.circle(gh.pos.x, gh.pos.y, 26).stroke({ width: 3, color: c, alpha: 0.9 });
    ghostG.moveTo(gh.pos.x - 8, gh.pos.y).lineTo(gh.pos.x + 8, gh.pos.y).moveTo(gh.pos.x, gh.pos.y - 8).lineTo(gh.pos.x, gh.pos.y + 8).stroke({ width: 2, color: c });
    // 손가락 → 마커 연결선
    dashed(ghostG, gh.finger, gh.pos, 5, 5);
    ghostG.stroke({ width: 2, color: c, alpha: 0.5 });
    drawPiece(ghostG, gh, gh.ok ? 0.85 : 0.5, gh.ok ? undefined : { tint: COLORS.bad });
    if (!gh.ok && gh.reason) {
      const t = texts.get(gh.reason, COLORS.bad, 18);
      t.position.set(gh.pos.x, gh.pos.y - 40);
    }
  }

  function drawTerrain(w: World) {
    for (const t of w.terrain) {
      const fade = t.remaining === Infinity ? 1 : Math.min(1, t.remaining / 1.2);
      if (t.kind === "water") terrainG.circle(t.pos.x, t.pos.y, t.radius).fill({ color: 0x2f7dff, alpha: 0.3 * fade }).stroke({ width: 2, color: 0x6fb0ff, alpha: 0.6 * fade });
      else if (t.kind === "oil") terrainG.circle(t.pos.x, t.pos.y, t.radius).fill({ color: 0x3a2a10, alpha: 0.6 * fade }).stroke({ width: 2, color: 0xb08a3a, alpha: 0.6 * fade });
      else if (t.kind === "poisonCloud") terrainG.circle(t.pos.x, t.pos.y, t.radius).fill({ color: 0x6fcf3f, alpha: 0.25 * fade });
      else if (t.kind === "steam") terrainG.circle(t.pos.x, t.pos.y, t.radius).fill({ color: 0xc8d0e0, alpha: 0.3 * fade });
    }
  }

  function drawWaveWorld(f: Frame) {
    const w = f.world!;
    drawTerrain(w);
    // 함정 (상태 표시: 쿨다운 흐림, 작동 중 강조, 해체 X)
    for (const tr of w.traps) {
      if (tr.type === "mine" && tr.spent) {
        pieceG.circle(tr.pos.x, tr.pos.y, 12).fill({ color: 0x000000, alpha: 0.5 });
        continue;
      }
      const hot = tr.active > 0 || (tr.type === "mine" && tr.fuse >= 0) || (tr.type === "coil" && tr.cooldown > TRAPS.coil.cooldown - 0.2);
      drawPiece(pieceG, tr, 1, { dim: tr.cooldown > 0 && !hot && tr.type !== "pit", hot, off: tr.disarmed });
      if (tr.type === "flameTurret" && tr.active > 0) {
        const area = effectArea(tr);
        if (area) drawArea(fxG, area, 0xff7a3d, 0.25, 0.5);
      }
      if (tr.type === "mine" && tr.fuse >= 0) pieceG.circle(tr.pos.x, tr.pos.y, TRAPS.mine.radius).stroke({ width: 3, color: 0xff4d5e, alpha: 0.8 });
      if (tr.type === "waterPipe" && tr.cooldown > TRAPS.waterPipe.cooldown - 0.4) {
        const c = pipePondCenter(tr);
        fxG.moveTo(tr.pos.x, tr.pos.y).lineTo(c.x, c.y).stroke({ width: 6, color: 0x6fb0ff, alpha: 0.7 });
      }
    }
    for (const m of w.monsters) {
      if (!m.alive) {
        pieceG.circle(m.pos.x, m.pos.y, 10).fill({ color: 0x333344, alpha: 0.6 });
        continue;
      }
      drawPiece(pieceG, { type: m.type, pos: m.pos, facing: { x: 1, y: 0 } }, 1);
      hpBar(entityG, m.pos, m.hp / m.maxHp, 22, 0x5fd17a);
    }
    // 모험가
    for (const a of w.adventurers) {
      if (!a.alive || a.leaked) continue;
      const p = advPos(a, f);
      const r = a.isBoss ? 16 : a.radius + 1;
      const frozen = (a.status.frozen ?? 0) > 0;
      const body = frozen ? 0xaee8ff : ADV_COLOR[a.type] ?? 0xffffff;
      if ((a.status.wet ?? 0) > 0) entityG.circle(p.x, p.y, r + 4).fill({ color: 0x4c8dff, alpha: 0.45 });
      if ((a.status.oil ?? 0) > 0) entityG.circle(p.x, p.y, r + 4).fill({ color: 0x8a6a32, alpha: 0.5 });
      entityG.circle(p.x, p.y, r).fill(body).stroke({ width: a.traits.length ? 3 : 2, color: a.traits.length ? 0xffcc3d : 0x0a0a0c });
      if (a.isBoss) entityG.star(p.x, p.y - r - 8, 5, 8, 4).fill(0xffd23d);
      hpBar(entityG, { x: p.x, y: p.y - r - (a.isBoss ? 18 : 6) }, a.hp / a.maxHp, a.isBoss ? 40 : 20, 0xff5e5e, true);
      // 상태 점 (머리 위)
      let k = 0;
      for (const s of Object.keys(a.status) as StatusKind[]) {
        const c = STATUS_COLOR[s];
        if (!c || s === "wet" || s === "oil" || s === "frozen") continue;
        entityG.circle(p.x - 8 + k * 7, p.y + r + 6, 3.5).fill(c);
        k++;
      }
      if ((a.status.stun ?? 0) > 0) entityG.star(p.x, p.y, 4, r + 5, r - 2).stroke({ width: 2, color: 0xffe066, alpha: 0.9 });
      if ((a.status.root ?? 0) > 0) entityG.circle(p.x, p.y, r + 5).stroke({ width: 2, color: 0xffffff, alpha: 0.8 });
      if (a.disarming) entityG.arc(p.x, p.y, r + 7, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - a.disarming.left)).stroke({ width: 3, color: 0xb48cff });
    }
    // 조준
    if (f.aiming && f.aimPoint) {
      fxG.circle(f.aimPoint.x, f.aimPoint.y, f.powerRadius).fill({ color: 0x2f7dff, alpha: 0.18 }).stroke({ width: 3, color: 0x6fb0ff, alpha: 0.9 });
    }
  }

  function hpBar(g: Graphics, p: Vec2, ratio: number, w: number, color: number, hideFull = false) {
    if (hideFull && ratio >= 0.999) return;
    const r = Math.max(0, Math.min(1, ratio));
    g.rect(p.x - w / 2, p.y - 3, w, 4).fill({ color: 0x000000, alpha: 0.7 });
    g.rect(p.x - w / 2, p.y - 3, w * r, 4).fill(color);
  }

  function drawFx(dt: number) {
    for (const e of fx) {
      e.age += dt;
      const k = e.age / e.life;
      if (k >= 1) continue;
      if (e.kind === "text") {
        const t = texts.get(e.text!, e.color, e.size ?? 20);
        const pop = k < 0.15 ? 0.6 + (k / 0.15) * 0.6 : 1.2 - Math.min(0.2, (k - 0.15) * 0.5);
        t.scale.set(pop);
        t.position.set(e.pos.x, e.pos.y - 18 - k * 30);
        t.alpha = k > 0.7 ? 1 - (k - 0.7) / 0.3 : 1;
      } else if (e.kind === "ring") {
        fxG.circle(e.pos.x, e.pos.y, (e.radius ?? 30) * (0.4 + k * 0.8)).stroke({ width: 4 * (1 - k) + 1, color: e.color, alpha: 1 - k });
      } else if (e.kind === "flash") {
        fxG.circle(e.pos.x, e.pos.y, e.radius ?? 40).fill({ color: e.color, alpha: 0.5 * (1 - k) });
      } else if (e.kind === "line" && e.to) {
        fxG.moveTo(e.pos.x, e.pos.y).lineTo(e.to.x, e.to.y).stroke({ width: 2, color: e.color, alpha: 1 - k });
      }
    }
    fx = fx.filter((e) => e.age < e.life);
  }

  return {
    app,
    map,
    toWorld: (x, y) => ({ x: (x - world.position.x) / world.scale.x, y: (y - world.position.y) / world.scale.y }),
    toHost: (p) => ({ x: p.x * world.scale.x + world.position.x, y: p.y * world.scale.y + world.position.y }),
    clearFx: () => {
      fx = [];
    },
    pushEvents(events, w) {
      const find = (id: number) => w.adventurers.find((a) => a.id === id);
      for (const e of events) {
        if (e.type === "reaction") {
          const targets = e.targets.map(find).filter(Boolean) as Adventurer[];
          if (!targets.length) continue;
          const c = REACTION_COLOR[e.reaction];
          const cx = targets.reduce((s, a) => s + a.pos.x, 0) / targets.length;
          const cy = targets.reduce((s, a) => s + a.pos.y, 0) / targets.length;
          const chain = e.reaction === "evaporate" ? "" : e.chain >= 2 ? ` x${e.chain}` : "";
          const many = targets.length >= 3 ? ` ${targets.length}명` : "";
          fx.push({ kind: "text", pos: { x: cx, y: cy - 10 }, color: c, text: `${REACTION_NAME[e.reaction]}${chain}${many}`, size: 22 + Math.min(14, e.chain * 2), age: 0, life: 1.3 });
          fx.push({ kind: "flash", pos: { x: cx, y: cy }, color: c, radius: 30 + targets.length * 6, age: 0, life: 0.35 });
          for (const a of targets) fx.push({ kind: "ring", pos: { ...a.pos }, color: c, radius: 26, age: 0, life: 0.5 });
          if (e.reaction === "electrocute") for (let i = 1; i < targets.length; i++) fx.push({ kind: "line", pos: { ...targets[0].pos }, to: { ...targets[i].pos }, color: c, age: 0, life: 0.4 });
        } else if (e.type === "death") {
          const a = find(e.target);
          if (a) fx.push({ kind: "ring", pos: { ...a.pos }, color: 0xffffff, radius: 18, age: 0, life: 0.45 });
        } else if (e.type === "leak") {
          fx.push({ kind: "flash", pos: corePos, color: 0xff3b3b, radius: 60, age: 0, life: 0.6 });
          fx.push({ kind: "text", pos: { x: corePos.x - 30, y: corePos.y }, color: 0xff5e5e, text: `코어 -${e.coreDamage}`, size: 22, age: 0, life: 1.1 });
        } else if (e.type === "trap") {
          const tr = w.traps.find((t) => t.id === e.trap);
          if (!tr) continue;
          if (e.note === "해체됨") fx.push({ kind: "text", pos: { ...tr.pos }, color: 0xb48cff, text: "해체!", size: 20, age: 0, life: 1.2 });
          else if (e.note?.startsWith("폭발")) {
            fx.push({ kind: "flash", pos: { ...tr.pos }, color: 0xff6b3d, radius: TRAPS.mine.radius, age: 0, life: 0.4 });
            fx.push({ kind: "text", pos: { ...tr.pos }, color: 0xffb36b, text: e.note.replace("폭발 ", "💥 "), size: 20, age: 0, life: 1.1 });
          } else if (tr.type === "coil") {
            fx.push({ kind: "ring", pos: { ...tr.pos }, color: 0x7fd4ff, radius: TRAPS.coil.radius, age: 0, life: 0.3 });
          } else if (tr.type === "crusher" || tr.type === "spring") fx.push({ kind: "ring", pos: { ...tr.pos }, color: COLORS.move, radius: 30, age: 0, life: 0.35 });
        } else if (e.type === "heal") {
          const a = find(e.source);
          if (a) {
            fx.push({ kind: "ring", pos: { ...a.pos }, color: 0x8dff9a, radius: 80, age: 0, life: 0.6 });
            if (e.cleansed) fx.push({ kind: "text", pos: { ...a.pos }, color: 0x8dff9a, text: "정화", size: 16, age: 0, life: 0.9 });
          }
        } else if (e.type === "shot") {
          const a = find(e.from);
          const m = w.monsters.find((x) => x.id === e.to);
          if (a && m) fx.push({ kind: "line", pos: { ...a.pos }, to: { ...m.pos }, color: 0xc8f0a0, age: 0, life: 0.2 });
        } else if (e.type === "power") {
          fx.push({ kind: "ring", pos: e.pos, color: 0x6fb0ff, radius: 110, age: 0, life: 0.6 });
        }
      }
    },
    draw(f) {
      updateCamera(f);
      texts.begin();
      pathG.clear();
      rangeG.clear();
      terrainG.clear();
      pieceG.clear();
      entityG.clear();
      linkG.clear();
      fxG.clear();
      if (f.mode === "build") {
        drawBuildOverlays(f);
        for (const p of f.layout) drawPiece(pieceG, p, p.uid === f.movingUid ? 0.25 : 1, { hot: p.uid === f.selectedUid });
        drawGhost(f);
      } else {
        ghostG.clear();
        if (f.world) drawWaveWorld(f);
      }
      drawFx(f.realDt);
      texts.end();
      app.render();
    },
    destroy: () => app.destroy({ removeView: true }, { children: true }),
  };
}
