/**
 * 회색 박스용 효과음 — Web Audio 오실레이터 삑 소리. 연쇄 단계가 오를수록 음정 상승 (SPEC §13.4).
 * 첫 사용자 입력(시작 버튼)에서 unlock() 해야 모바일에서 소리가 난다. 실제 음원은 3단계.
 */
let ctx: AudioContext | null = null;
let muted = false;

export function unlockAudio(): void {
  if (typeof window === "undefined") return;
  try {
    ctx ??= new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    if (ctx.state === "suspended") void ctx.resume();
  } catch {
    ctx = null;
  }
}

export function setMuted(m: boolean): void {
  muted = m;
}

function tone(freq: number, dur: number, type: OscillatorType, gain: number, slide = 1): void {
  if (!ctx || muted || ctx.state !== "running") return;
  const t = ctx.currentTime;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  o.frequency.exponentialRampToValueAtTime(Math.max(40, freq * slide), t + dur);
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(ctx.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}

/** 반응: 연쇄 N 에 따라 반음씩 올라간다 */
export function sfxReaction(chain: number): void {
  const semis = Math.min(24, (chain - 1) * 2);
  tone(330 * Math.pow(2, semis / 12), 0.18, "square", 0.06, 1.5);
}
export function sfxBoom(): void {
  tone(120, 0.3, "sawtooth", 0.08, 0.4);
}
export function sfxPlace(): void {
  tone(520, 0.06, "triangle", 0.06, 1.2);
}
export function sfxLeak(): void {
  tone(160, 0.25, "square", 0.06, 0.6);
}
export function sfxBig(): void {
  tone(660, 0.5, "triangle", 0.08, 2);
}
