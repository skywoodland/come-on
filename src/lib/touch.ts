/**
 * 모바일 제스처 차단 + 탭 보정 (던전 메이커에서 실기기 검증된 코드, 스타터 부록 B).
 * GameViewport 의 useEffect 에서 호출하고 반환값으로 정리한다.
 */
/** 네이티브 스크롤을 허용하는 영역 (그 밖의 한 손가락 드래그는 브라우저 기본 동작 차단) */
const NATIVE_SCROLL_SELECTOR = ".game-scroll, .dock-scroll, input, textarea, select";

/**
 * 모바일 브라우저 기본 제스처 차단 — 게임 입력(pointer 이벤트)은 그대로 둔다.
 * - iOS Safari 는 viewport `user-scalable=no` 를 무시하므로 gesture* / 멀티터치 touchmove 를 직접 막는다.
 * - 스크롤 영역 밖 드래그는 당겨서 새로고침 · 러버밴드 · 주소창 접힘을 일으키지 않도록 막는다.
 *   (touchmove 를 막아도 pointermove 는 계속 발생하므로 드래그 배치에는 영향 없음)
 * - 데스크톱 트랙패드 핀치(ctrl+wheel)로 페이지가 확대되지 않도록 막는다.
 */
export function guardTouchGestures(): () => void {
  const prevent = (e: Event) => e.preventDefault();
  const onTouchMove = (e: TouchEvent) => {
    if (e.touches.length > 1) {
      e.preventDefault();
      return;
    }
    const target = e.target instanceof Element ? e.target : null;
    if (!target?.closest(NATIVE_SCROLL_SELECTOR) && e.cancelable) e.preventDefault();
  };
  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey) e.preventDefault();
  };
  const active = { passive: false } as const;
  const gestures = ["gesturestart", "gesturechange", "gestureend"] as const;
  gestures.forEach((g) => document.addEventListener(g, prevent, active));
  document.addEventListener("touchmove", onTouchMove, active);
  document.addEventListener("dblclick", prevent, active);
  document.addEventListener("wheel", onWheel, active);
  return () => {
    gestures.forEach((g) => document.removeEventListener(g, prevent));
    document.removeEventListener("touchmove", onTouchMove);
    document.removeEventListener("dblclick", prevent);
    document.removeEventListener("wheel", onWheel);
  };
}

/** 탭으로 인정하는 손가락 이동 허용치 (화면 px) — 브라우저 click 판정(약 10px)보다 너그럽게 */
const TAP_SLOP_PX = 18;

/**
 * 모바일 탭 보정 — 모든 버튼에 적용.
 * 브라우저의 click 은 손가락이 조금만 미끄러지거나 버튼 밖에서 떼면 조용히 취소돼
 * 작은 버튼(특히 화면 맨 위)이 "잘 안 눌린다". 터치를 직접 추적해
 * 누른 버튼 근처(18px 이내)에서 떼면 그 버튼을 확실히 click 하고, 브라우저 click 은 막아 두 번 눌리지 않게 한다.
 * - 스크롤로 넘어가면(pointercancel) · 많이 움직이면 취소 → 목록 스크롤은 그대로
 * - 직접 포인터를 처리하는 요소는 data-raw-pointer 로 제외
 */
export function rescueTaps(): () => void {
  let press: { id: number; x: number; y: number; el: HTMLElement } | null = null;
  let fired: { el: HTMLElement; t: number } | null = null;
  const onDown = (e: PointerEvent) => {
    press = null;
    if (e.pointerType === "mouse" || !e.isPrimary) return;
    const el = e.target instanceof Element ? (e.target.closest("button, [role=button]") as HTMLElement | null) : null;
    if (!el || el.closest("[data-raw-pointer]") || (el as HTMLButtonElement).disabled) return;
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, el };
  };
  const onMove = (e: PointerEvent) => {
    if (press && press.id === e.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) > TAP_SLOP_PX) press = null;
  };
  const onCancel = (e: PointerEvent) => {
    if (press?.id === e.pointerId) press = null;
  };
  const onUp = (e: PointerEvent) => {
    const pr = press;
    if (!pr || pr.id !== e.pointerId) return;
    press = null;
    if (Math.hypot(e.clientX - pr.x, e.clientY - pr.y) > TAP_SLOP_PX) return;
    fired = { el: pr.el, t: performance.now() };
  };
  const onTouchEnd = (e: TouchEvent) => {
    const f = fired;
    fired = null;
    if (!f || performance.now() - f.t > 500) return;
    // 브라우저 click(및 화면이 바뀐 뒤 엉뚱한 곳에 떨어지는 유령 click) 차단 후 직접 실행
    if (e.cancelable) e.preventDefault();
    if (f.el.isConnected && !(f.el as HTMLButtonElement).disabled) f.el.click();
  };
  const cap = { capture: true } as const;
  document.addEventListener("pointerdown", onDown, cap);
  document.addEventListener("pointermove", onMove, cap);
  document.addEventListener("pointercancel", onCancel, cap);
  document.addEventListener("pointerup", onUp, cap);
  document.addEventListener("touchend", onTouchEnd, { capture: true, passive: false });
  return () => {
    document.removeEventListener("pointerdown", onDown, cap);
    document.removeEventListener("pointermove", onMove, cap);
    document.removeEventListener("pointercancel", onCancel, cap);
    document.removeEventListener("pointerup", onUp, cap);
    document.removeEventListener("touchend", onTouchEnd, cap);
  };
}
