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

/** 짧은 잡음 (타격·폭발 몸통) */
function noise(dur: number, gain: number, lowpass = 1200): void {
  if (!ctx || muted || ctx.state !== "running") return;
  const t = ctx.currentTime;
  const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const f = ctx.createBiquadFilter();
  f.type = "lowpass";
  f.frequency.value = lowpass;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(ctx.destination);
  src.start(t);
}

/** 반응: 연쇄 N 에 따라 반음씩 올라간다. 5·10 에서 화음 */
export function sfxReaction(chain: number): void {
  const semis = Math.min(24, (chain - 1) * 2);
  const base = 330 * Math.pow(2, semis / 12);
  tone(base, 0.18, "square", 0.06, 1.5);
  noise(0.08, 0.05, 2400);
  if (chain === 5 || chain === 10) {
    tone(base * 1.26, 0.35, "triangle", 0.05, 1.2);
    tone(base * 1.5, 0.45, "triangle", 0.05, 1.2);
  }
}
/** 직접 발동: 함정마다 다른 '쿵' */
export function sfxFire(type: string): void {
  if (type === "coil") {
    tone(900, 0.12, "sawtooth", 0.05, 0.5);
    noise(0.1, 0.06, 5000);
  } else if (type === "mine") {
    tone(90, 0.4, "sawtooth", 0.09, 0.4);
    noise(0.35, 0.12, 900);
  } else {
    tone(140, 0.16, "square", 0.08, 0.5);
    noise(0.12, 0.1, 700);
  }
}
/** 처치: 짧은 퍽 */
export function sfxKill(): void {
  tone(220, 0.09, "triangle", 0.05, 0.5);
  noise(0.06, 0.05, 1500);
}
export function sfxBoom(): void {
  tone(120, 0.3, "sawtooth", 0.08, 0.4);
  noise(0.4, 0.12, 800);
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
