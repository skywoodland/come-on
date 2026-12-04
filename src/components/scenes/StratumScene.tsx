"use client";

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { MAP_STRATUM1 } from "@/game/data/maps";
import { WATER_LORD } from "@/game/data/owners";
import { TRAPS } from "@/game/data/traps";
import { ADVENTURERS } from "@/game/data/units";
import { Battle } from "@/game/battle";
import { comboLinks, pieceCost, pieceDef, pieceName, snapPiece, type Candidate } from "@/game/placement";
import { buildMap, floorPoint, tangentAt } from "@/game/sim/nav";
import { MANUAL_TRAPS, manualHits, manualReady } from "@/game/sim/tick";
import { chooseRoutes, planWave, TEMPER_INFO, WAVES_PER_STRATUM } from "@/game/sim/wave";
import type { AdventurerId, PieceId, TrapId, Vec2 } from "@/game/sim/types";
import { useGame, usedCapacity } from "@/store/game";
import { sfxBig, sfxBoom, sfxFire, sfxKill, sfxLeak, sfxPlace, sfxReaction, unlockAudio } from "@/lib/sfx";
import type { Scene3D, View } from "@/game/render3d/scene";
import { BUTTON_COLORS } from "@/game/render3d/colors";
import { UI_H, UI_W } from "../GameViewport";
import RewardPanel from "./RewardPanel";

const HUD_H = 32;
/** 예상 경로 계산용 (렌더와 같은 맵) */
const MAP_RT = buildMap(MAP_STRATUM1);
const VIEW_H = UI_H - HUD_H;
/** 고스트를 손가락보다 45px(화면) 위에 (SPEC §2) */
const GHOST_LIFT_PX = 45;
/** 주인 캐릭터 설치 반경 (SPEC §6) */
const INSTALL_RADIUS = 180;
const NEAR_RADIUS = 70;
const JOY_R = 38;
/** 수동 함정 버튼이 나타나는 거리: 효과 범위 + 120 (SPEC §6.2) */
const APPROACH = 120;
const MANUAL_REACH: Partial<Record<TrapId, number>> = { crusher: 70, spring: 24, coil: TRAPS.coil.radius, mine: TRAPS.mine.radius, rockfall: 30 };

const ROLE_BG = { setup: "bg-role-setup", move: "bg-role-move", detonate: "bg-role-detonate" } as const;
const ROLE_TEXT = { setup: "text-role-setup", move: "text-role-move", detonate: "text-role-detonate" } as const;
const ROLE_NAME = { setup: "세팅", move: "이동", detonate: "기폭" } as const;
const ADV_DOT: Record<string, string> = { warrior: "#d8dce8", archer: "#7ee081", priest: "#fff2a8", rogue: "#b48cff", commander: "#ff4d5e" };
const TRAP_VERB: Partial<Record<TrapId, string>> = { crusher: "밀기", spring: "튕기기", coil: "방전", mine: "기폭", rockfall: "낙석" };

interface GhostState {
  kind: "card" | "move";
  uid: number;
  type: PieceId;
  facing?: Vec2;
}

interface TrapButton {
  id: number;
  type: TrapId;
  ready: boolean;
  hits: number;
  cd: number;
}

export default function StratumScene() {
  const scene = useGame((s) => s.scene);
  const run = useGame((s) => s.run)!;
  const live = useGame((s) => s.live);
  const autoFire = useGame((s) => s.autoFire);
  const go = useGame((s) => s.go);

  const hostRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<Scene3D | null>(null);
  const battleRef = useRef<Battle | null>(null);
  const ownerRef = useRef<{ pos: Vec2; yaw: number }>({ pos: { x: 120, y: 150 }, yaw: 0 });
  const joyRef = useRef({ x: 0, y: 0 });
  const ghostRef = useRef<(GhostState & { cand: (Candidate & { finger: Vec2 | null }) | null }) | null>(null);
  const viewRef = useRef<View>("owner");
  const selRef = useRef<number | null>(null);
  const aimRef = useRef<Vec2 | null>(null);
  const buttonsRef = useRef<TrapButton[]>([]);
  const routePlanRef = useRef<{ pick: number; other: number; split: boolean } | null>(null);
  /** 이번 전투에서 갈림길 알림을 띄웠는지 */
  const forkToldRef = useRef<Set<number>>(new Set());
  const pressRef = useRef<{ pointerId: number; x: number; y: number; mode: "ghost" | "camera" | "aim" | "tap"; moved: boolean } | null>(null);

  const [view, setView] = useState<View>("owner");
  const [mode, setMode] = useState<"build" | "wave" | "preview">("build");
  const [ghost, setGhost] = useState<GhostState | null>(null);
  const [ghostOk, setGhostOk] = useState(true);
  const [selected, setSelected] = useState<number | null>(null);
  const [buttons, setButtons] = useState<TrapButton[]>([]);
  const [holdId, setHoldId] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const [aiming, setAiming] = useState(false);
  const [toast, setToast] = useState<{ text: string; id: number } | null>(null);
  const [banner, setBanner] = useState<{ text: string; tier: number; id: number } | null>(null);
  const [waveDone, setWaveDone] = useState(false);
  const [joyKnob, setJoyKnob] = useState({ x: 0, y: 0 });

  useEffect(() => {
    viewRef.current = view;
  }, [view]);
  useEffect(() => {
    selRef.current = selected;
  }, [selected]);

  const toastSeq = useRef(0);
  const showToast = (text: string) => setToast({ text, id: ++toastSeq.current });
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 1700);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (!banner) return;
    const t = setTimeout(() => setBanner(null), banner.tier >= 3 ? 1600 : 1100);
    return () => clearTimeout(t);
  }, [banner]);

  // ── 3D 씬 + 루프 ──
  useEffect(() => {
    const el = hostRef.current;
    const ov = overlayRef.current;
    if (!el || !ov) return;
    let disposed = false;
    let raf = 0;
    let last = performance.now();
    let lastHud = 0;
    import("@/game/render3d/scene").then(async ({ createScene3D }) => {
      const s3 = await createScene3D(el, ov, MAP_STRATUM1, { width: UI_W, height: VIEW_H });
      if (disposed) {
        s3.destroy();
        return;
      }
      sceneRef.current = s3;
      const t = tangentAt(s3.map, 140);
      ownerRef.current = { pos: floorPoint(s3.map, 140, 0), yaw: Math.atan2(t.y, t.x) };
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop);
        const realDt = Math.min(0.1, (now - last) / 1000);
        last = now;
        const st = useGame.getState();
        const r = st.run;
        if (!r) return;
        const battle = battleRef.current;
        const owner = ownerRef.current;

        if (!battle) {
          // 설계: 조이스틱 이동 + 가까운 조각 선택
          if (viewRef.current === "owner") {
            const j = joyRef.current;
            const before = owner.pos;
            owner.pos = s3.moveOwner(owner.pos, j.x, j.y, owner.yaw, realDt);
            if (!ghostRef.current && (before.x !== owner.pos.x || before.y !== owner.pos.y)) {
              let near: number | null = null;
              let best = NEAR_RADIUS;
              for (const p of r.layout) {
                const d = Math.hypot(p.pos.x - owner.pos.x, p.pos.y - owner.pos.y);
                if (d < best) {
                  best = d;
                  near = p.uid;
                }
              }
              if (near !== selRef.current) {
                selRef.current = near;
                setSelected(near);
              }
            }
          }
        } else {
          const events = battle.update(realDt);
          if (events.length) {
            s3.pushEvents(events, battle.world);
            for (const e of events) {
              if (e.type === "reaction" && e.reaction !== "evaporate") {
                sfxReaction(e.chain);
                if (e.chain >= 10) setBanner({ text: "던전의 분노", tier: 3, id: now });
                else if (e.chain >= 5) setBanner({ text: `대연쇄! x${e.chain}`, tier: 2, id: now });
              } else if (e.type === "trap" && e.note?.startsWith("폭발")) sfxBoom();
              else if (e.type === "leak") sfxLeak();
              else if (e.type === "death") sfxKill();
              else if (e.type === "trap" && e.note === "줍기") sfxPlace();
            }
          }
          // 갈림길 알림: 무리가 갈래에 들어서는 순간 (SPEC §2)
          const w0 = battle.world;
          if (w0.map.routes.length > 1) {
            for (const a of w0.adventurers) {
              if (!a.alive || a.leaked || forkToldRef.current.has(a.route)) continue;
              const fs = w0.map.routes[1].forkS;
              if (a.progress < fs - 30) continue;
              forkToldRef.current.add(a.route);
              const name = w0.map.routes[a.route].name;
              setBanner({ text: forkToldRef.current.size > 1 ? `나머지는 ${name}로!` : `파티가 ${name}로!`, tier: 1, id: now + a.route });
            }
          }
          if (now - lastHud > 90) {
            lastHud = now;
            const w = battle.world;
            const advs = w.adventurers.filter((a) => a.alive && !a.leaked);
            st.setLive({
              chain: w.chain.timer > 0 ? w.chain.count : 0,
              core: battle.preview ? r.core : w.coreHp,
              gold: Math.round(w.gold),
              powerCd: w.powerCooldown,
              left: advs.length + battle.run.pending.length,
              total: battle.run.plan.entries.length,
            });
            // 함정 버튼 바: 파티가 다가온 수동 함정만, 가까운 순 최대 4개
            let list: TrapButton[] = [];
            if (w.manual) {
              const cand: (TrapButton & { d: number })[] = [];
              for (const tr of w.traps) {
                if (!MANUAL_TRAPS.includes(tr.type) || tr.disarmed || (tr.type === "mine" && tr.spent)) continue;
                let d = Infinity;
                for (const a of advs) d = Math.min(d, Math.hypot(a.pos.x - tr.pos.x, a.pos.y - tr.pos.y));
                if (d > (MANUAL_REACH[tr.type] ?? 60) + APPROACH) continue;
                const def = TRAPS[tr.type];
                const cd = def.cooldown > 0 && Number.isFinite(def.cooldown) ? tr.cooldown / def.cooldown : 0;
                cand.push({ id: tr.id, type: tr.type, ready: manualReady(tr), hits: manualHits(w, tr), cd, d });
              }
              cand.sort((a, b) => a.d - b.d);
              list = cand.slice(0, 4).map((b) => ({ id: b.id, type: b.type, ready: b.ready, hits: b.hits, cd: b.cd }));
            }
            const prev = buttonsRef.current;
            if (JSON.stringify(prev.map((b) => [b.id, b.ready, b.hits > 0, Math.round(b.cd * 10)])) !== JSON.stringify(list.map((b) => [b.id, b.ready, b.hits > 0, Math.round(b.cd * 10)]))) {
              buttonsRef.current = list;
              setButtons(list);
            }
          }
          if (battle.run.done && !battle.ended) {
            battle.ended = true;
            setWaveDone(true);
          }
        }

        const g = ghostRef.current;
        const layoutForLinks = g?.cand
          ? [...r.layout.filter((p) => p.uid !== (g.kind === "move" ? g.uid : -99)), { uid: -1, type: g.cand.type, pos: g.cand.pos, facing: g.cand.facing }]
          : r.layout;
        s3.frame({
          view: battle ? "party" : viewRef.current,
          layout: r.layout,
          ghost: g?.cand ?? null,
          movingUid: g?.kind === "move" ? g.uid : null,
          selectedUid: g ? null : selRef.current,
          links: battle ? [] : comboLinks(s3.map, layoutForLinks),
          owner: owner.pos,
          ownerYaw: owner.yaw,
          installRadius: INSTALL_RADIUS,
          world: battle?.world ?? null,
          prevPos: battle?.prevPos ?? null,
          alpha: battle?.alpha ?? 1,
          aimPoint: aimRef.current,
          powerRadius: WATER_LORD.power.radius,
          rageZoom: battle?.rage ?? 0,
          buttons: buttonsRef.current.map((b, i) => ({ trapId: b.id, index: i, hot: b.ready && b.hits > 0 })),
          realDt,
          routePlan: battle ? null : routePlanRef.current,
        });
      };
      raf = requestAnimationFrame(loop);
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      sceneRef.current?.destroy();
      sceneRef.current = null;
    };
  }, []);

  // 탭 이탈 시 자동 일시정지
  useEffect(() => {
    const onVis = () => {
      if (document.hidden && battleRef.current) {
        battleRef.current.paused = true;
        setPaused(true);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  const endBattle = () => {
    battleRef.current = null;
    sceneRef.current?.clearFx();
    buttonsRef.current = [];
    setButtons([]);
    setMode("build");
    setAiming(false);
    setHoldId(null);
    aimRef.current = null;
  };

  // 웨이브 끝 → 결산
  useEffect(() => {
    if (!waveDone) return;
    const battle = battleRef.current;
    if (!battle) return;
    const t = window.setTimeout(
      () => {
        setWaveDone(false);
        const result = battle.preview ? null : battle.result();
        endBattle();
        if (result) useGame.getState().finishWave(result);
      },
      battle.preview ? 600 : 1300,
    );
    return () => clearTimeout(t);
  }, [waveDone]);


  // ── 고스트 (설치·옮기기) ──
  const updateGhostAt = (target: Vec2, finger: Vec2 | null) => {
    const g = ghostRef.current;
    const s3 = sceneRef.current;
    const r = useGame.getState().run;
    if (!g || !s3 || !r) return;
    let c: Candidate = snapPiece(s3.map, g.type, target, r.layout, g.kind === "move" ? g.uid : undefined, g.type === "spring" ? g.facing : undefined);
    if (g.kind === "card" && usedCapacity(r) + pieceCost(g.type) > r.capacity) c = { ...c, ok: false, reason: "용량 부족" };
    else if (viewRef.current === "owner") {
      const o = ownerRef.current.pos;
      if (Math.hypot(c.pos.x - o.x, c.pos.y - o.y) > INSTALL_RADIUS) c = { ...c, ok: false, reason: "너무 멀어요 · 가까이 가세요" };
    }
    if (g.type === "spring" && !g.facing) g.facing = c.facing;
    if (g.type === "spring" && g.facing) c = { ...c, facing: g.facing };
    g.cand = { ...c, finger };
    setGhostOk(c.ok);
  };

  const startGhost = (gs: GhostState, at?: Vec2) => {
    unlockAudio();
    const s3 = sceneRef.current;
    if (!s3) return;
    ghostRef.current = { ...gs, cand: null };
    setGhost(gs);
    setSelected(null);
    selRef.current = null;
    let p = at;
    if (!p) {
      if (viewRef.current === "owner") {
        const o = ownerRef.current;
        p = { x: o.pos.x + Math.cos(o.yaw) * 70, y: o.pos.y + Math.sin(o.yaw) * 70 };
      } else {
        const rect = hostRef.current!.getBoundingClientRect();
        p = s3.pick(rect.left + rect.width / 2, rect.top + rect.height / 2) ?? { x: 600, y: 260 };
      }
    }
    updateGhostAt(p, null);
  };

  const confirmGhost = () => {
    const g = ghostRef.current;
    const st = useGame.getState();
    if (!g?.cand) return;
    if (!g.cand.ok) {
      showToast(g.cand.reason ?? "놓을 수 없어요");
      return;
    }
    if (g.kind === "card") st.placeCard(g.uid, g.cand.pos, g.cand.facing);
    else st.movePiece(g.uid, g.cand.pos, g.cand.facing);
    sfxPlace();
    if (g.cand.nudged) showToast("빈자리로 옮겨 놓았어요");
    ghostRef.current = null;
    setGhost(null);
    setSelected(g.uid);
    selRef.current = g.uid;
  };
  const cancelGhost = () => {
    ghostRef.current = null;
    setGhost(null);
  };
  const rotateGhost = () => {
    const g = ghostRef.current;
    if (!g?.cand) return;
    const f = g.facing ?? g.cand.facing;
    const c = Math.SQRT1_2;
    g.facing = { x: f.x * c - f.y * c, y: f.x * c + f.y * c };
    updateGhostAt(g.cand.pos, null);
  };

  // ── 화면 입력 ──
  const onViewDown = (e: ReactPointerEvent) => {
    unlockAudio();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const battle = battleRef.current;
    if (battle) {
      if (battle.aiming) {
        aimRef.current = sceneRef.current?.pick(e.clientX, e.clientY) ?? null;
        pressRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, mode: "aim", moved: false };
      }
      return;
    }
    if (useGame.getState().scene !== "BUILD") return;
    const m = ghostRef.current ? "ghost" : viewRef.current === "owner" ? "camera" : "tap";
    pressRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, mode: m, moved: false };
    if (m === "ghost") moveGhostTo(e.clientX, e.clientY);
  };
  const moveGhostTo = (clientX: number, clientY: number) => {
    const s3 = sceneRef.current;
    const el = hostRef.current;
    if (!s3 || !el) return;
    const k = el.getBoundingClientRect().width / el.offsetWidth || 1;
    const target = s3.pick(clientX, clientY - GHOST_LIFT_PX * k);
    const finger = s3.pick(clientX, clientY);
    if (target) updateGhostAt(target, finger);
  };
  const onViewMove = (e: ReactPointerEvent) => {
    const pr = pressRef.current;
    if (!pr || pr.pointerId !== e.pointerId) return;
    const dx = e.clientX - pr.x;
    if (Math.hypot(dx, e.clientY - pr.y) > 8) pr.moved = true;
    if (pr.mode === "ghost") moveGhostTo(e.clientX, e.clientY);
    else if (pr.mode === "camera") {
      const el = hostRef.current!;
      const k = el.getBoundingClientRect().width / el.offsetWidth || 1;
      ownerRef.current.yaw += ((e.clientX - pr.x) / k) * 0.012;
      pr.x = e.clientX;
      pr.y = e.clientY;
    } else if (pr.mode === "aim") aimRef.current = sceneRef.current?.pick(e.clientX, e.clientY) ?? aimRef.current;
  };
  const onViewUp = (e: ReactPointerEvent) => {
    const pr = pressRef.current;
    pressRef.current = null;
    if (!pr || pr.pointerId !== e.pointerId) return;
    const battle = battleRef.current;
    if (pr.mode === "aim" && battle && aimRef.current) {
      if (battle.cast(aimRef.current)) {
        sfxBig();
        battle.aiming = false;
        setAiming(false);
      }
      aimRef.current = null;
      return;
    }
    if (!pr.moved && (pr.mode === "tap" || pr.mode === "camera")) {
      // 지도·3인칭에서 조각을 눌러 선택
      const p = sceneRef.current?.pick(e.clientX, e.clientY);
      const r = useGame.getState().run;
      if (!p || !r) return;
      let hit: number | null = null;
      let best = 40;
      for (const piece of r.layout) {
        const d = Math.hypot(piece.pos.x - p.x, piece.pos.y - p.y);
        if (d < best) {
          best = d;
          hit = piece.uid;
        }
      }
      setSelected(hit);
      selRef.current = hit;
    }
  };

  // ── 조이스틱 ──
  const joyPress = useRef<{ id: number; cx: number; cy: number; k: number } | null>(null);
  const onJoyDown = (e: ReactPointerEvent) => {
    unlockAudio();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const rect = el.getBoundingClientRect();
    const k = rect.width / el.offsetWidth || 1;
    joyPress.current = { id: e.pointerId, cx: rect.left + rect.width / 2, cy: rect.top + rect.height / 2, k };
    onJoyMove(e);
  };
  const onJoyMove = (e: ReactPointerEvent) => {
    const j = joyPress.current;
    if (!j || j.id !== e.pointerId) return;
    let dx = (e.clientX - j.cx) / j.k;
    let dy = (e.clientY - j.cy) / j.k;
    const l = Math.hypot(dx, dy);
    if (l > JOY_R) {
      dx = (dx / l) * JOY_R;
      dy = (dy / l) * JOY_R;
    }
    joyRef.current = { x: dx / JOY_R, y: dy / JOY_R };
    setJoyKnob({ x: dx, y: dy });
  };
  const onJoyUp = () => {
    joyPress.current = null;
    joyRef.current = { x: 0, y: 0 };
    setJoyKnob({ x: 0, y: 0 });
  };

  // ── 웨이브 ──
  const startWave = (preview: boolean) => {
    const st = useGame.getState();
    const r = st.run;
    if (!r) return;
    unlockAudio();
    if (!preview && r.layout.length === 0) {
      showToast("조각을 하나 이상 놓아 주세요");
      return;
    }
    cancelGhost();
    setSelected(null);
    sceneRef.current?.clearFx();
    const b = new Battle(MAP_STRATUM1, r.layout, r.wave, r.seed, r.core, preview, !st.autoFire);
    forkToldRef.current = new Set();
    b.speed = speed;
    battleRef.current = b;
    setPaused(false);
    setAiming(false);
    setMode(preview ? "preview" : "wave");
    if (!preview) st.beginWave();
  };
  const togglePause = () => {
    const b = battleRef.current;
    if (!b) return;
    b.paused = !b.paused;
    setPaused(b.paused);
  };
  const toggleSpeed = () => {
    const s = speed === 1 ? 2 : 1;
    setSpeed(s);
    if (battleRef.current) battleRef.current.speed = s;
  };
  const toggleAim = () => {
    const b = battleRef.current;
    if (!b || b.world.powerCooldown > 0) return;
    b.aiming = !b.aiming;
    aimRef.current = null;
    setAiming(b.aiming);
  };
  const onTrapDown = (e: ReactPointerEvent, id: number) => {
    unlockAudio();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const b = battleRef.current;
    if (!b) return;
    b.holding = true;
    setHoldId(id);
  };
  const onTrapUp = (id: number, cancel = false) => {
    const b = battleRef.current;
    setHoldId(null);
    if (!b) return;
    b.holding = false;
    if (cancel) return;
    const tr = b.world.traps.find((t) => t.id === id);
    if (b.fire(id)) {
      sfxFire(tr?.type ?? "crusher");
      if (navigator.vibrate) navigator.vibrate(18);
    }
  };

  // ── 파생 값 ──
  const used = usedCapacity(run);
  const dockGroups = useMemo(() => {
    const placed = new Set(run.layout.map((p) => p.uid));
    const groups = new Map<PieceId, number[]>();
    for (const c of run.cards) {
      if (placed.has(c.uid)) continue;
      groups.set(c.type, [...(groups.get(c.type) ?? []), c.uid]);
    }
    return [...groups].map(([type, uids]) => ({ type, uids }));
  }, [run.cards, run.layout]);
  const plan = useMemo(() => planWave(run.wave, run.seed), [run.wave, run.seed]);
  const routePlan = useMemo(() => {
    const c = chooseRoutes(MAP_RT, run.layout, plan.temper);
    return { pick: c.pick, other: c.other, split: plan.temper === "split" };
  }, [run.layout, plan]);
  useEffect(() => {
    routePlanRef.current = routePlan;
  }, [routePlan]);
  const planSummary = useMemo(() => {
    const counts = new Map<AdventurerId, number>();
    for (const e of plan.entries) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
    return { counts: [...counts], traits: plan.entries.filter((e) => e.traits.length).map((e) => e.traits[0]) };
  }, [plan]);
  const selPiece = selected !== null ? run.layout.find((p) => p.uid === selected) : undefined;
  const inBattle = mode !== "build";
  const isWave = mode === "wave";
  const building = !inBattle && scene === "BUILD";
  const firstTime = run.wave === 0 && run.layout.length === 0;
  const chainTier = live.chain >= 10 ? 3 : live.chain >= 5 ? 2 : live.chain >= 3 ? 1 : 0;

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center gap-3 bg-dungeon-800/95 px-3 text-[12px]" style={{ height: HUD_H }}>
        <span className="font-bold">
          <span className="text-ember">◆</span> 코어 {isWave ? live.core : run.core}
        </span>
        <span className="text-white/70">
          지층 1 · 웨이브 {run.wave + 1}/{WAVES_PER_STRATUM}
          {plan.boss && <span className="ml-1 text-role-detonate">보스</span>}
        </span>
        <span className="text-[#ffd76a]">● {run.gold + (isWave ? live.gold : 0)}</span>
        {!inBattle && <span className={used > run.capacity ? "text-role-detonate" : "text-white/60"}>용량 {used}/{run.capacity}</span>}
        {inBattle && <span className="text-white/60">남은 적 {live.left}/{live.total}</span>}
        {mode === "preview" && <span className="text-spark">미리 보기</span>}
        <span className="ml-auto" />
        <button
          type="button"
          onClick={() => useGame.getState().setAutoFire(!autoFire)}
          className={`h-7 rounded-md px-2 text-[11px] ${autoFire ? "bg-spark/25 text-spark" : "bg-white/10 text-white/60"}`}
          title="수동 함정도 자동으로 발동"
        >
          자동 발동 {autoFire ? "켬" : "끔"}
        </button>
        {inBattle && (
          <>
            <button type="button" onClick={toggleSpeed} className="h-7 w-9 rounded-md bg-white/10 font-bold">
              {speed}x
            </button>
            <button type="button" onClick={togglePause} className="h-7 w-9 rounded-md bg-white/10">
              {paused ? "▶" : "⏸"}
            </button>
          </>
        )}
        {!inBattle && (
          <button type="button" onClick={() => go("TITLE")} className="h-7 rounded px-1.5 text-white/50 active:text-white">
            ✕
          </button>
        )}
      </header>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div
          ref={hostRef}
          data-raw-pointer
          className="absolute inset-0"
          style={{ touchAction: "none" }}
          onPointerDown={onViewDown}
          onPointerMove={onViewMove}
          onPointerUp={onViewUp}
          onPointerCancel={() => (pressRef.current = null)}
        />
        <div ref={overlayRef} className="pointer-events-none absolute inset-0 overflow-hidden" />

        {inBattle && chainTier >= 2 && (
          <div
            className="pointer-events-none absolute inset-0"
            style={{ boxShadow: chainTier >= 3 ? "inset 0 0 40px 10px rgba(255,77,94,0.75)" : "inset 0 0 28px 6px rgba(255,204,61,0.6)" }}
          />
        )}

        {/* 다음 웨이브 구성 */}
        {building && (
          <div className="pointer-events-none absolute left-2 top-1.5 flex items-center gap-2 rounded-md bg-black/55 px-2 py-1 text-[11px]">
            <span className="text-white/60">다음</span>
            {planSummary.counts.map(([t, n]) => (
              <span key={t} className="flex items-center gap-1">
                <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ background: ADV_DOT[t] }} />
                {ADVENTURERS[t].name}
                {n > 1 && <span className="text-white/60">×{n}</span>}
              </span>
            ))}
            {planSummary.traits.length > 0 && <span className="text-role-move">특성: {planSummary.traits.map(traitName).join(", ")}</span>}
          </div>
        )}
        {building && MAP_RT.routes.length > 1 && (
          <div className="pointer-events-none absolute left-2 top-[30px] flex items-center gap-1.5 rounded-md bg-black/55 px-2 py-1 text-[11px]">
            <span className="text-white/60">성향</span>
            <b className="text-[#ffd23d]">{TEMPER_INFO[plan.temper].name}</b>
            <span className="text-white/70">{TEMPER_INFO[plan.temper].desc}</span>
            <span className="text-white/50">→</span>
            <span className="text-[#ffd23d]">
              {routePlan.split ? `${MAP_RT.routes[routePlan.pick].name} + ${MAP_RT.routes[routePlan.other].name}` : `${MAP_RT.routes[routePlan.pick].name} 예상`}
            </span>
          </div>
        )}
        {building && firstTime && !ghost && (
          <div className="pointer-events-none absolute left-1/2 top-[58px] -translate-x-1/2 rounded-lg bg-black/70 px-3 py-1.5 text-center text-[11px] leading-snug">
            왼쪽 조이스틱으로 걷고, 오른쪽 카드를 눌러 함정을 꺼내요
            <br />
            급수관 웅덩이 옆에 <b className="text-spark">전기 코일</b>을 두면 감전
          </div>
        )}

        {/* 조이스틱 (3인칭 설계) */}
        {building && view === "owner" && (
          <div
            data-raw-pointer
            className="absolute bottom-3 left-3 flex h-[104px] w-[104px] items-center justify-center rounded-full border border-white/20 bg-black/30"
            style={{ touchAction: "none" }}
            onPointerDown={onJoyDown}
            onPointerMove={onJoyMove}
            onPointerUp={onJoyUp}
            onPointerCancel={onJoyUp}
          >
            <div className="h-11 w-11 rounded-full bg-white/70 shadow" style={{ transform: `translate(${joyKnob.x}px, ${joyKnob.y}px)` }} />
          </div>
        )}

        {/* 도크 (오른쪽 세로) */}
        {building && !ghost && (
          <div className="dock-scroll absolute right-2 top-2 flex max-h-[262px] w-[68px] flex-col gap-1.5 overflow-y-auto">
            {dockGroups.map(({ type, uids }) => {
              const def = pieceDef(type);
              const affordable = used + def.cost <= run.capacity;
              return (
                <button
                  key={type}
                  type="button"
                  onClick={() => (affordable ? startGhost({ kind: "card", uid: uids[0], type }) : showToast("용량 부족 · 조각을 회수해 자리를 비우세요"))}
                  className={`relative flex h-[50px] w-full shrink-0 flex-col items-center justify-end rounded-lg border border-white/10 bg-dungeon-700/95 pb-1 active:scale-95 ${affordable ? "" : "opacity-45"}`}
                >
                  <span className={`absolute left-0 top-0 h-1.5 w-full rounded-t-lg ${ROLE_BG[def.role]}`} />
                  <span className="absolute left-1 top-2 text-[9px] text-white/50">{ROLE_NAME[def.role]}</span>
                  <span className="absolute right-1 top-2 text-[10px] font-bold text-white/70">{def.cost}</span>
                  {uids.length > 1 && <span className="absolute -left-1 -top-1 rounded-full bg-white px-1 text-[9px] font-bold text-void">×{uids.length}</span>}
                  <span className="text-[11px] font-medium leading-tight">{pieceName(type)}</span>
                </button>
              );
            })}
          </div>
        )}

        {/* 설계 하단 버튼 */}
        {building && !ghost && (
          <div className="absolute bottom-3 right-2 flex gap-1.5">
            <button type="button" onClick={() => setView(view === "owner" ? "overview" : "owner")} className="h-11 rounded-xl border border-white/20 bg-dungeon-800/90 px-3 text-[12px] font-bold">
              {view === "owner" ? "🗺 지도" : "🧍 주인"}
            </button>
            <button type="button" onClick={() => startWave(true)} className="h-11 rounded-xl border border-spark/40 bg-dungeon-800/90 px-3 text-[12px] font-bold text-spark">
              미리 보기
            </button>
            <button
              type="button"
              onClick={() => startWave(false)}
              className="h-11 rounded-xl bg-ember px-4 text-[13px] font-bold text-void shadow-[0_3px_0_#a8431b] active:translate-y-[2px] active:shadow-none"
            >
              던전 개장 ▶
            </button>
          </div>
        )}

        {/* 고스트 조작 */}
        {building && ghost && (
          <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-xl bg-black/70 p-1.5">
            <span className="px-1 text-[11px]">
              <b className={ROLE_TEXT[pieceDef(ghost.type).role]}>{pieceName(ghost.type)}</b>
              <span className="block text-[10px] text-white/50">화면을 끌어 위치 조정</span>
            </span>
            {ghost.type === "spring" && (
              <button type="button" onClick={rotateGhost} className="h-11 rounded-lg bg-role-move/25 px-3 text-[12px] font-bold text-role-move">
                ↻ 방향
              </button>
            )}
            <button type="button" onClick={cancelGhost} className="h-11 rounded-lg bg-white/10 px-3 text-[12px]">
              취소
            </button>
            <button type="button" onClick={confirmGhost} className={`h-11 rounded-lg px-4 text-[13px] font-bold ${ghostOk ? "bg-ember text-void" : "bg-white/15 text-white/40"}`}>
              설치
            </button>
          </div>
        )}

        {/* 선택한 조각 */}
        {building && !ghost && selPiece && (
          <div className="absolute bottom-[62px] right-2 flex items-center gap-1 rounded-xl border border-white/15 bg-dungeon-800/95 p-1.5 text-[11px]">
            <div className="max-w-[150px] px-1">
              <b className={ROLE_TEXT[pieceDef(selPiece.type).role]}>{pieceName(selPiece.type)}</b>
              {selPiece.type in TRAPS && MANUAL_TRAPS.includes(selPiece.type as TrapId) && <span className="ml-1 text-[9px] text-role-move">수동</span>}
              <div className="text-[10px] leading-tight text-white/55">{pieceDef(selPiece.type).summary}</div>
            </div>
            <button type="button" onClick={() => startGhost({ kind: "move", uid: selPiece.uid, type: selPiece.type, facing: selPiece.facing }, selPiece.pos)} className="h-10 rounded-lg bg-white/10 px-2">
              옮기기
            </button>
            {selPiece.type === "spring" && (
              <button type="button" onClick={() => useGame.getState().rotatePiece(selPiece.uid)} className="h-10 rounded-lg bg-role-move/20 px-2 font-bold text-role-move">
                ↻
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                useGame.getState().removePiece(selPiece.uid);
                setSelected(null);
                selRef.current = null;
              }}
              className="h-10 rounded-lg bg-white/10 px-2"
            >
              회수
            </button>
          </div>
        )}

        {/* 개장: 연쇄 카운터·배너 */}
        {inBattle && live.chain >= 2 && (
          <div key={live.chain} className="chain-pop pointer-events-none absolute right-3 top-2 text-right">
            <div className={`font-black leading-none ${chainTier >= 3 ? "text-role-detonate" : chainTier >= 2 ? "text-role-move" : "text-white"}`} style={{ fontSize: 22 + chainTier * 8 }}>
              연쇄 x{live.chain}
            </div>
          </div>
        )}
        {banner && (
          <div key={banner.id} className="banner-in pointer-events-none absolute inset-x-0 top-[30%] text-center">
            <span className={`rounded-xl px-5 py-1.5 font-black ${banner.tier >= 3 ? "bg-role-detonate/80 text-[34px]" : banner.tier >= 2 ? "bg-black/60 text-[28px] text-role-move" : "bg-black/60 text-[20px] text-[#ffd23d]"}`}>{banner.text}</span>
          </div>
        )}
        {waveDone && mode === "wave" && (
          <div className="pointer-events-none absolute inset-x-0 top-[36%] text-center text-[26px] font-black">
            {live.core <= 0 ? <span className="text-role-detonate">코어 파괴</span> : <span>웨이브 종료</span>}
          </div>
        )}
        {aiming && <div className="pointer-events-none absolute inset-x-0 top-2 text-center text-[12px] text-spark">폭우: 바닥을 누른 채 위치를 잡고 떼면 시전 (시간 0.3배)</div>}
        {holdId !== null && <div className="pointer-events-none absolute inset-x-0 top-2 text-center text-[12px] text-role-move">떼면 발동 (시간 0.5배)</div>}

        {/* 개장: 함정 버튼 바 + 권능 */}
        {inBattle && (
          <div className="absolute inset-x-0 bottom-2 flex items-end justify-center gap-2 px-2">
            {buttons.map((b, i) => {
              const hot = b.ready && b.hits > 0;
              const color = BUTTON_COLORS[i % BUTTON_COLORS.length];
              return (
                <button
                  key={b.id}
                  type="button"
                  data-raw-pointer
                  style={{ touchAction: "none", borderColor: color }}
                  onPointerDown={(e) => onTrapDown(e, b.id)}
                  onPointerUp={() => onTrapUp(b.id)}
                  onPointerCancel={() => onTrapUp(b.id, true)}
                  className={`relative flex flex-col items-center justify-center overflow-hidden rounded-2xl border-[3px] bg-dungeon-800/90 font-bold transition-all ${hot ? "h-[78px] w-[78px] shadow-[0_0_18px_4px_rgba(255,255,255,0.35)]" : "h-[64px] w-[64px] opacity-80"} ${holdId === b.id ? "scale-95 brightness-125" : ""}`}
                >
                  {!b.ready && <span className="absolute inset-x-0 bottom-0 bg-black/60" style={{ height: `${Math.round(b.cd * 100)}%` }} />}
                  <span className="absolute left-1 top-0.5 text-[11px] font-black" style={{ color }}>
                    {i + 1}
                  </span>
                  <span className="relative text-[12px]">{pieceName(b.type)}</span>
                  <span className={`relative text-[11px] ${hot ? "text-role-move" : "text-white/50"}`}>{!b.ready ? "충전 중" : hot ? `${TRAP_VERB[b.type]}!` : "대기"}</span>
                </button>
              );
            })}
            {inBattle && autoFire && buttons.length === 0 && <span className="mb-4 rounded bg-black/50 px-2 py-1 text-[11px] text-white/60">자동 발동 켬 · 함정이 알아서 터져요</span>}
            <div className="absolute bottom-0 right-2 flex items-end gap-1.5">
              {mode === "preview" && (
                <button type="button" onClick={endBattle} className="h-11 rounded-xl bg-white/15 px-3 text-[12px] font-bold">
                  그만
                </button>
              )}
              <button
                type="button"
                onClick={toggleAim}
                disabled={live.powerCd > 0}
                className={`relative h-[64px] w-[64px] overflow-hidden rounded-2xl border-2 text-[11px] font-bold ${aiming ? "border-spark bg-spark/25" : "border-spark/50 bg-dungeon-800/90"} disabled:opacity-60`}
              >
                {live.powerCd > 0 && <span className="absolute inset-x-0 bottom-0 bg-black/55" style={{ height: `${(live.powerCd / WATER_LORD.power.cooldown) * 100}%` }} />}
                <span className="relative">
                  💧{WATER_LORD.power.name}
                  <br />
                  <span className="text-[10px] font-normal text-white/60">{live.powerCd > 0 ? `${Math.ceil(live.powerCd)}초` : aiming ? "취소" : "권능"}</span>
                </span>
              </button>
            </div>
          </div>
        )}

        {paused && inBattle && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/50">
            <button type="button" onClick={togglePause} className="h-12 rounded-xl bg-white/90 px-6 text-lg font-bold text-void">
              ▶ 계속
            </button>
          </div>
        )}

        {toast && (
          <div key={toast.id} className="pointer-events-none absolute left-1/2 top-10 -translate-x-1/2 rounded-lg bg-black/80 px-3 py-1 text-[12px]">
            {toast.text}
          </div>
        )}

        {scene === "REWARD" && <RewardPanel />}
      </div>
    </div>
  );
}

function traitName(t: string) {
  return ({ sturdy: "단단한 발", fireproof: "내화 갑옷", waterproof: "방수 망토", greedy: "탐욕", coward: "겁쟁이" } as Record<string, string>)[t] ?? t;
}
