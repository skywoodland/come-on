"use client";

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { MAP_STRATUM1 } from "@/game/data/maps";
import { WATER_LORD } from "@/game/data/owners";
import { REACTION_NAME } from "@/game/data/reactions";
import { ADVENTURERS } from "@/game/data/units";
import { Battle } from "@/game/battle";
import { comboLinks, footprint, pieceCost, pieceDef, pieceName, snapPiece, type Candidate } from "@/game/placement";
import { planWave, WAVES_PER_STRATUM } from "@/game/sim/wave";
import type { AdventurerId, PieceId, Vec2 } from "@/game/sim/types";
import { REROLL_COST, useGame, usedCapacity } from "@/store/game";
import { sfxBig, sfxBoom, sfxLeak, sfxPlace, sfxReaction, unlockAudio } from "@/lib/sfx";
import { UI_H, UI_W } from "../GameViewport";
import type { Stage } from "@/game/render/stage";

const HUD_H = 32;
const DOCK_H = 84;
const MAP_H = UI_H - HUD_H - DOCK_H;
/** 드래그 고스트를 손가락보다 45px(화면) 위에 (SPEC §2) */
const GHOST_LIFT_PX = 45;
const LONG_PRESS_MS = 200;
const DRAG_SLOP = 7;

const ROLE_BG = { setup: "bg-role-setup", move: "bg-role-move", detonate: "bg-role-detonate" } as const;
const ROLE_TEXT = { setup: "text-role-setup", move: "text-role-move", detonate: "text-role-detonate" } as const;
const ROLE_NAME = { setup: "세팅", move: "이동", detonate: "기폭" } as const;
const ADV_DOT: Record<string, string> = {
  warrior: "#d8dce8",
  archer: "#7ee081",
  priest: "#fff2a8",
  rogue: "#b48cff",
  commander: "#ff4d5e",
};

interface Drag {
  kind: "card" | "piece";
  uid: number;
  type: PieceId;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  started: boolean;
  fan: boolean; // 카드: 위쪽 부채꼴로만 집기
  timer: number | null;
  facing?: Vec2;
}

interface Toast {
  text: string;
  id: number;
}

export default function StratumScene() {
  const scene = useGame((s) => s.scene);
  const run = useGame((s) => s.run)!;
  const live = useGame((s) => s.live);
  const go = useGame((s) => s.go);

  const hostRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Stage | null>(null);
  const battleRef = useRef<Battle | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const candRef = useRef<(Candidate & { finger: Vec2 }) | null>(null);
  const aimRef = useRef<Vec2 | null>(null);
  const followRef = useRef(true);
  const endTimer = useRef<number | null>(null);

  const [selected, setSelected] = useState<number | null>(null);
  const [dragging, setDragging] = useState<Drag["kind"] | null>(null);
  const [mode, setMode] = useState<"build" | "wave" | "preview">("build");
  const [paused, setPaused] = useState(false);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const [aiming, setAiming] = useState(false);
  const [follow, setFollow] = useState(true);
  const [toast, setToast] = useState<Toast | null>(null);
  const [banner, setBanner] = useState<{ text: string; tier: number; id: number } | null>(null);
  const [cardInfo, setCardInfo] = useState<PieceId | null>(null);
  const [selPos, setSelPos] = useState<Vec2 | null>(null);
  const [waveDone, setWaveDone] = useState(false);

  const selectedRef = useRef(selected);
  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

  const showToast = (text: string) => setToast({ text, id: Date.now() });
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 1600);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => {
    if (!banner) return;
    const t = setTimeout(() => setBanner(null), banner.tier >= 3 ? 1600 : 1100);
    return () => clearTimeout(t);
  }, [banner]);

  // ── Pixi 스테이지 + 렌더 루프 ──
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    let disposed = false;
    let raf = 0;
    let last = performance.now();
    let lastHud = 0;
    import("@/game/render/stage").then(async ({ createStage }) => {
      const stage = await createStage(el, MAP_STRATUM1, { width: UI_W, height: MAP_H });
      if (disposed) {
        stage.destroy();
        return;
      }
      stageRef.current = stage;
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop);
        const realDt = Math.min(0.1, (now - last) / 1000);
        last = now;
        const st = useGame.getState();
        const r = st.run;
        if (!r) return;
        const battle = battleRef.current;
        if (battle) {
          const events = battle.update(realDt);
          if (events.length) {
            stage.pushEvents(events, battle.world);
            for (const e of events) {
              if (e.type === "reaction" && e.reaction !== "evaporate") {
                sfxReaction(e.chain);
                if (e.chain >= 10) setBanner({ text: "던전의 분노", tier: 3, id: now });
                else if (e.chain >= 5) setBanner({ text: `대연쇄! x${e.chain}`, tier: 2, id: now });
              } else if (e.type === "trap" && e.note?.startsWith("폭발")) sfxBoom();
              else if (e.type === "leak") sfxLeak();
            }
          }
          if (now - lastHud > 80) {
            lastHud = now;
            const w = battle.world;
            const left = w.adventurers.filter((a) => a.alive && !a.leaked).length + battle.run.pending.length;
            st.setLive({
              chain: w.chain.timer > 0 ? w.chain.count : 0,
              core: battle.preview ? r.core : w.coreHp,
              gold: Math.round(w.gold),
              powerCd: w.powerCooldown,
              left,
              total: battle.run.plan.entries.length,
            });
          }
          if (battle.run.done && !battle.ended) {
            battle.ended = true;
            setWaveDone(true);
          }
        }
        const sel = selectedRef.current;
        const piece = sel !== null ? r.layout.find((p) => p.uid === sel) : undefined;
        const d = dragRef.current;
        const cand = candRef.current;
        const layoutForLinks = d?.started && cand
          ? [...r.layout.filter((p) => p.uid !== (d.kind === "piece" ? d.uid : -99)), { uid: -1, type: cand.type, pos: cand.pos, facing: cand.facing }]
          : r.layout;
        const isWave = !!battle;
        stage.draw({
          mode: isWave ? "wave" : "build",
          layout: r.layout,
          ghost: d?.started ? cand : null,
          movingUid: d?.started && d.kind === "piece" ? d.uid : null,
          selectedUid: piece ? piece.uid : null,
          links: isWave ? [] : comboLinks(stage.map, layoutForLinks),
          world: battle?.world ?? null,
          prevPos: battle?.prevPos ?? null,
          alpha: battle?.alpha ?? 1,
          aiming: battle?.aiming ?? false,
          aimPoint: aimRef.current,
          powerRadius: WATER_LORD.power.radius,
          follow: followRef.current && !(battle?.preview ?? false),
          rageZoom: battle?.rage ?? 0,
          realDt,
        });
        if (piece) {
          const h = stage.toHost(piece.pos);
          setSelPos((p) => (p && Math.abs(p.x - h.x) < 0.5 && Math.abs(p.y - h.y) < 0.5 ? p : h));
        }
      };
      raf = requestAnimationFrame(loop);
    });
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      stageRef.current?.destroy();
      stageRef.current = null;
    };
  }, []);

  // 탭 이탈 시 자동 일시정지 (SPEC §1.3)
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

  // 웨이브 끝 → 결산
  useEffect(() => {
    if (!waveDone) return;
    const battle = battleRef.current;
    if (!battle) return;
    endTimer.current = window.setTimeout(() => {
      setWaveDone(false);
      if (battle.preview) {
        battleRef.current = null;
        stageRef.current?.clearFx();
        setMode("build");
        return;
      }
      const result = battle.result();
      battleRef.current = null;
      stageRef.current?.clearFx();
      setMode("build");
      setAiming(false);
      useGame.getState().finishWave(result);
    }, battle.preview ? 600 : 1200);
    return () => {
      if (endTimer.current) clearTimeout(endTimer.current);
    };
  }, [waveDone]);

  // ── 좌표 변환 ──
  const toVirtual = (clientX: number, clientY: number) => {
    const el = hostRef.current!;
    const rect = el.getBoundingClientRect();
    const k = rect.width / el.offsetWidth || 1;
    return { x: (clientX - rect.left) / k, y: (clientY - rect.top) / k, k };
  };
  const fingerWorld = (clientX: number, clientY: number, lift: boolean) => {
    const v = toVirtual(clientX, clientY);
    const stage = stageRef.current!;
    const finger = stage.toWorld(v.x, v.y);
    const target = stage.toWorld(v.x, v.y - (lift ? GHOST_LIFT_PX / v.k : 0));
    return { finger, target };
  };
  const overDock = (clientY: number) => {
    const r = dockRef.current?.getBoundingClientRect();
    return !!r && clientY >= r.top;
  };

  // ── 드래그 ──
  const updateCandidate = (d: Drag) => {
    const stage = stageRef.current;
    const r = useGame.getState().run;
    if (!stage || !r) return;
    const { finger, target } = fingerWorld(d.x, d.y, true);
    const c = snapPiece(stage.map, d.type, target, r.layout, d.kind === "piece" ? d.uid : undefined, d.kind === "piece" && d.type === "spring" ? d.facing : undefined);
    let cand: Candidate = c;
    if (d.kind === "card" && usedCapacity(r) + pieceCost(d.type) > r.capacity) cand = { ...c, ok: false, reason: "용량 부족" };
    if (overDock(d.y)) cand = { ...cand, ok: false, reason: d.kind === "piece" ? "놓으면 회수" : "" };
    candRef.current = { ...cand, finger };
  };

  const beginDrag = (d: Drag) => {
    if (d.started) return;
    d.started = true;
    if (d.timer) clearTimeout(d.timer);
    setDragging(d.kind);
    setSelected(null);
    setCardInfo(null);
    if (navigator.vibrate) navigator.vibrate(8);
    updateCandidate(d);
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      d.x = e.clientX;
      d.y = e.clientY;
      if (!d.started) {
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        const dist = Math.hypot(dx, dy);
        if (dist > DRAG_SLOP) {
          // 카드는 위쪽 120° 부채꼴로 끌 때만 집는다 (SPEC §2)
          if (!d.fan || (dy < 0 && Math.abs(dx) <= -dy * Math.tan((60 * Math.PI) / 180))) beginDrag(d);
          else if (dist > 14) {
            if (d.timer) clearTimeout(d.timer);
            dragRef.current = null;
          }
        }
        return;
      }
      updateCandidate(d);
    };
    const onUp = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d || e.pointerId !== d.pointerId) return;
      dragRef.current = null;
      if (d.timer) clearTimeout(d.timer);
      setDragging(null);
      const st = useGame.getState();
      if (!d.started) {
        // 탭
        if (d.kind === "card") setCardInfo((c) => (c === d.type ? null : d.type));
        else setSelected((s) => (s === d.uid ? null : d.uid));
        candRef.current = null;
        return;
      }
      const cand = candRef.current;
      candRef.current = null;
      if (e.type === "pointercancel") return;
      if (overDock(e.clientY)) {
        if (d.kind === "piece") {
          st.removePiece(d.uid);
          showToast(`${pieceName(d.type)} 회수`);
        }
        return;
      }
      if (!cand || !cand.ok) {
        if (cand?.reason) showToast(cand.reason);
        return;
      }
      if (d.kind === "card") st.placeCard(d.uid, cand.pos, cand.facing);
      else st.movePiece(d.uid, cand.pos, cand.facing);
      sfxPlace();
      if (cand.nudged) showToast("빈자리로 옮겨 놓았어요");
      setSelected(d.uid);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    // 드래그 도우미는 ref 만 읽는다 — 한 번만 등록
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startPress = (e: ReactPointerEvent, kind: Drag["kind"], uid: number, type: PieceId, facing?: Vec2) => {
    unlockAudio();
    const d: Drag = { kind, uid, type, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, started: false, fan: kind === "card", timer: null, facing };
    d.timer = window.setTimeout(() => {
      if (dragRef.current === d) beginDrag(d);
    }, LONG_PRESS_MS);
    dragRef.current = d;
  };

  // 맵 누르기: BUILD → 조각 집기/선택, WAVE → 권능 조준·카메라
  const onMapDown = (e: ReactPointerEvent) => {
    const stage = stageRef.current;
    const r = useGame.getState().run;
    if (!stage || !r) return;
    unlockAudio();
    const battle = battleRef.current;
    if (battle) {
      if (battle.aiming) {
        aimRef.current = fingerWorld(e.clientX, e.clientY, false).finger;
        return;
      }
      if (!battle.preview) {
        followRef.current = !followRef.current;
        setFollow(followRef.current);
      }
      return;
    }
    if (useGame.getState().scene !== "BUILD") return;
    const p = fingerWorld(e.clientX, e.clientY, false).finger;
    let hit: (typeof r.layout)[number] | null = null;
    let best = Infinity;
    for (const piece of r.layout) {
      const d = Math.hypot(piece.pos.x - p.x, piece.pos.y - p.y);
      if (d < footprint(piece.type) + 22 && d < best) {
        best = d;
        hit = piece;
      }
    }
    if (!hit) {
      setSelected(null);
      setCardInfo(null);
      return;
    }
    const d: Drag = { kind: "piece", uid: hit.uid, type: hit.type, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, x: e.clientX, y: e.clientY, started: false, fan: false, timer: null, facing: hit.facing };
    dragRef.current = d;
  };
  const onMapMove = (e: ReactPointerEvent) => {
    const battle = battleRef.current;
    if (battle?.aiming && aimRef.current) aimRef.current = fingerWorld(e.clientX, e.clientY, false).finger;
  };
  const onMapUp = () => {
    const battle = battleRef.current;
    if (battle?.aiming && aimRef.current) {
      if (battle.cast(aimRef.current)) {
        sfxBig();
        battle.aiming = false;
        setAiming(false);
      }
      aimRef.current = null;
    }
  };

  // ── 웨이브 ──
  const startWave = (preview: boolean) => {
    const r = useGame.getState().run;
    if (!r) return;
    unlockAudio();
    if (!preview && r.layout.length === 0) {
      showToast("조각을 하나 이상 놓아 주세요");
      return;
    }
    setSelected(null);
    setCardInfo(null);
    stageRef.current?.clearFx();
    const b = new Battle(MAP_STRATUM1, r.layout, r.wave, r.seed, r.core, preview);
    b.speed = speed;
    battleRef.current = b;
    followRef.current = !preview;
    setFollow(!preview);
    setPaused(false);
    setAiming(false);
    setMode(preview ? "preview" : "wave");
    if (!preview) useGame.getState().beginWave();
  };
  const stopPreview = () => {
    battleRef.current = null;
    stageRef.current?.clearFx();
    setMode("build");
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
  const planSummary = useMemo(() => {
    const counts = new Map<AdventurerId, number>();
    for (const e of plan.entries) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
    const traits = plan.entries.filter((e) => e.traits.length).map((e) => e.traits[0]);
    return { counts: [...counts], traits };
  }, [plan]);
  const selPiece = selected !== null ? run.layout.find((p) => p.uid === selected) : undefined;
  const inBattle = mode !== "build";
  const isWave = mode === "wave";
  const firstTime = run.wave === 0 && run.layout.length === 0;

  const chainTier = live.chain >= 10 ? 3 : live.chain >= 5 ? 2 : live.chain >= 3 ? 1 : 0;

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center gap-3 bg-dungeon-800/90 px-3 text-[12px]" style={{ height: HUD_H }}>
        <span className="font-bold">
          <span className="text-ember">◆</span> 코어 {isWave ? live.core : run.core}
        </span>
        <span className="text-white/70">
          지층 1 · 웨이브 {run.wave + 1}/{WAVES_PER_STRATUM}
          {plan.boss && <span className="ml-1 text-role-detonate">보스</span>}
        </span>
        <span className="text-[#ffd76a]">● {run.gold + (isWave ? live.gold : 0)}</span>
        <span className={used > run.capacity ? "text-role-detonate" : "text-white/60"}>
          용량 {used}/{run.capacity}
        </span>
        {isWave && (
          <span className="text-white/60">
            남은 적 {live.left}/{live.total}
          </span>
        )}
        {mode === "preview" && <span className="text-spark">미리 보기 중 (보상 없음)</span>}
        <button type="button" onClick={() => go("TITLE")} className="ml-auto h-7 rounded px-2 text-white/50 active:text-white">
          ✕ 타이틀
        </button>
      </header>

      <div className="relative min-h-0 flex-1">
        <div
          ref={hostRef}
          data-raw-pointer
          className="absolute inset-0"
          style={{ touchAction: "none" }}
          onPointerDown={onMapDown}
          onPointerMove={onMapMove}
          onPointerUp={onMapUp}
        />

        {/* 화면 테두리 발광: 대연쇄 */}
        {inBattle && chainTier >= 2 && (
          <div
            className="pointer-events-none absolute inset-0 transition-shadow"
            style={{ boxShadow: chainTier >= 3 ? "inset 0 0 40px 10px rgba(255,77,94,0.75)" : "inset 0 0 28px 6px rgba(255,204,61,0.6)" }}
          />
        )}

        {/* 다음 웨이브 구성 (BUILD 상단 상시) */}
        {!inBattle && scene === "BUILD" && (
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

        {/* 처음: 안내 */}
        {!inBattle && scene === "BUILD" && firstTime && !dragging && (
          <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 animate-pulse rounded-lg bg-black/70 px-3 py-1.5 text-[12px]">
            ↓ 카드를 위로 끌어 통로에 놓으세요 · 급수관 옆에 전기 코일을 두면 <b className="text-spark">감전</b>
          </div>
        )}

        {/* 연쇄 카운터 */}
        {inBattle && live.chain >= 2 && (
          <div key={live.chain} className="chain-pop pointer-events-none absolute right-3 top-2 text-right">
            <div className={`font-black leading-none ${chainTier >= 3 ? "text-role-detonate" : chainTier >= 2 ? "text-role-move" : "text-white"}`} style={{ fontSize: 22 + chainTier * 8 }}>
              연쇄 x{live.chain}
            </div>
          </div>
        )}
        {banner && (
          <div key={banner.id} className="banner-in pointer-events-none absolute inset-x-0 top-[38%] text-center">
            <span className={`rounded-xl px-5 py-1.5 font-black ${banner.tier >= 3 ? "bg-role-detonate/80 text-[34px]" : "bg-black/60 text-[28px] text-role-move"}`}>{banner.text}</span>
          </div>
        )}
        {waveDone && mode === "wave" && (
          <div className="pointer-events-none absolute inset-x-0 top-[40%] text-center text-[26px] font-black">
            {live.core <= 0 ? <span className="text-role-detonate">코어 파괴</span> : <span>웨이브 종료</span>}
          </div>
        )}
        {paused && inBattle && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/50">
            <button type="button" onClick={togglePause} className="h-12 rounded-xl bg-white/90 px-6 text-lg font-bold text-void">
              ▶ 계속
            </button>
          </div>
        )}
        {aiming && (
          <div className="pointer-events-none absolute inset-x-0 top-2 text-center text-[12px] text-spark">폭우: 맵을 눌러 위치를 정하고 떼면 시전 (시간 0.3배)</div>
        )}

        {/* 선택한 조각 팝오버 */}
        {!inBattle && selPiece && selPos && !dragging && (
          <div
            className="absolute z-10 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-white/15 bg-dungeon-800/95 p-1 text-[11px] shadow-lg"
            style={{ left: Math.max(90, Math.min(UI_W - 90, selPos.x)), top: selPos.y > MAP_H / 2 ? selPos.y - 64 : selPos.y + 24 }}
          >
            <div className="px-1.5">
              <div className={`font-bold ${ROLE_TEXT[pieceDef(selPiece.type).role]}`}>{pieceName(selPiece.type)}</div>
              <div className="max-w-[150px] text-white/60">{pieceDef(selPiece.type).summary}</div>
            </div>
            {selPiece.type === "spring" && (
              <button type="button" onClick={() => useGame.getState().rotatePiece(selPiece.uid)} className="h-9 rounded-md bg-role-move/20 px-2 font-bold text-role-move">
                ↻ 방향
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                useGame.getState().removePiece(selPiece.uid);
                setSelected(null);
              }}
              className="h-9 rounded-md bg-white/10 px-2"
            >
              회수
            </button>
          </div>
        )}

        {toast && (
          <div key={toast.id} className="pointer-events-none absolute bottom-2 left-1/2 -translate-x-1/2 rounded-lg bg-black/80 px-3 py-1 text-[12px]">
            {toast.text}
          </div>
        )}

        {scene === "REWARD" && <RewardPanel />}
      </div>

      <footer ref={dockRef} className="relative flex shrink-0 items-center gap-2 bg-dungeon-800/90 px-2" style={{ height: DOCK_H }}>
        {!inBattle ? (
          <>
            {dragging === "piece" && (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-role-detonate/25 text-[13px] font-bold">여기에 놓으면 회수</div>
            )}
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              {dockGroups.map(({ type, uids }) => {
                const def = pieceDef(type);
                const affordable = used + def.cost <= run.capacity;
                return (
                  <div
                    key={type}
                    data-raw-pointer
                    role="button"
                    onPointerDown={(e) => startPress(e, "card", uids[0], type)}
                    style={{ touchAction: "none" }}
                    className={`relative flex h-[66px] w-[60px] shrink-0 flex-col items-center justify-end rounded-lg border bg-dungeon-700 pb-1.5 transition active:scale-95 active:brightness-125 ${cardInfo === type ? "border-white/60" : "border-white/10"} ${affordable ? "" : "opacity-45"}`}
                  >
                    <span className={`absolute left-0 top-0 h-1.5 w-full rounded-t-lg ${ROLE_BG[def.role]}`} />
                    <span className="absolute left-1 top-2 text-[9px] text-white/50">{ROLE_NAME[def.role]}</span>
                    <span className="absolute right-1 top-2 text-[10px] font-bold text-white/70">{def.cost}</span>
                    {uids.length > 1 && <span className="absolute -right-1 -top-1 rounded-full bg-white px-1.5 text-[10px] font-bold text-void">×{uids.length}</span>}
                    <span className="text-[11px] font-medium leading-tight">{pieceName(type)}</span>
                  </div>
                );
              })}
              {dockGroups.length === 0 && <span className="px-2 text-[11px] text-white/40">모든 조각을 놓았어요. 맵의 조각을 눌러 옮기거나 여기로 끌어 회수</span>}
            </div>
            <button type="button" onClick={() => startWave(true)} className="h-12 shrink-0 rounded-xl border border-spark/40 px-3 text-[12px] font-bold text-spark active:bg-spark/10">
              미리
              <br />
              보기
            </button>
            <button
              type="button"
              onClick={() => startWave(false)}
              disabled={scene !== "BUILD"}
              className="h-12 shrink-0 rounded-xl bg-ember px-4 text-sm font-bold text-void shadow-[0_3px_0_#a8431b] active:translate-y-[2px] active:shadow-none"
            >
              웨이브
              <br />
              시작
            </button>
          </>
        ) : mode === "preview" ? (
          <>
            <p className="flex-1 px-2 text-[12px] text-white/60">허수아비 3명이 경로를 걸으며 연계를 보여 줍니다. 보상은 없어요.</p>
            <button type="button" onClick={stopPreview} className="h-12 rounded-xl bg-white/15 px-5 text-sm font-bold">
              그만
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={toggleAim}
              disabled={live.powerCd > 0}
              className={`relative h-[66px] w-[88px] overflow-hidden rounded-xl border text-[12px] font-bold ${aiming ? "border-spark bg-spark/25" : "border-spark/40 bg-dungeon-700"} disabled:opacity-60`}
            >
              {live.powerCd > 0 && <span className="absolute inset-x-0 bottom-0 bg-black/50" style={{ height: `${(live.powerCd / WATER_LORD.power.cooldown) * 100}%` }} />}
              <span className="relative">
                💧 {WATER_LORD.power.name}
                <br />
                <span className="text-[10px] font-normal text-white/60">{live.powerCd > 0 ? `${Math.ceil(live.powerCd)}초` : aiming ? "취소" : "반경 100 물"}</span>
              </span>
            </button>
            <p className="flex-1 px-2 text-[11px] leading-snug text-white/45">
              맵을 누르면 {follow ? "전체 보기" : "무리 추적"}
              <br />
              물에 젖은 적 + 전기 = 감전
            </p>
            <button type="button" onClick={toggleSpeed} className="h-12 w-14 rounded-xl bg-white/10 text-sm font-bold">
              {speed}x
            </button>
            <button type="button" onClick={togglePause} className="h-12 w-14 rounded-xl bg-white/10 text-lg">
              {paused ? "▶" : "⏸"}
            </button>
          </>
        )}
        {cardInfo && !inBattle && !dragging && (
          <div className="absolute bottom-[78px] left-2 z-10 max-w-[300px] rounded-lg border border-white/15 bg-dungeon-800/95 px-2.5 py-1.5 text-[11px] shadow-lg">
            <b className={ROLE_TEXT[pieceDef(cardInfo).role]}>{pieceName(cardInfo)}</b> <span className="text-white/50">용량 {pieceCost(cardInfo)}</span>
            <div className="text-white/70">{pieceDef(cardInfo).summary}</div>
            <div className="text-white/40">위로 끌어서 배치</div>
          </div>
        )}
      </footer>
    </div>
  );
}

function traitName(t: string) {
  return ({ sturdy: "단단한 발", fireproof: "내화 갑옷", waterproof: "방수 망토", greedy: "탐욕", coward: "겁쟁이" } as Record<string, string>)[t] ?? t;
}

function RewardPanel() {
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
