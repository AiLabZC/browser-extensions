export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass: number;
}

export const SPRING_PRESETS = {
  snappy: { stiffness: 420, damping: 32, mass: 1 },
  fluid: { stiffness: 310, damping: 28, mass: 1 },
  folderMorph: { stiffness: 330, damping: 29, mass: 0.96 },
  gentle: { stiffness: 180, damping: 24, mass: 1 },
} satisfies Record<string, SpringConfig>;

export interface SpringStepResult {
  value: number;
  velocity: number;
  settled: boolean;
}

export interface SpringAxisState {
  value: number;
  velocity: number;
}

const MAX_DT = 1 / 30;
const SUBSTEP = 1 / 120;

export function stepSpring(
  value: number,
  velocity: number,
  target: number,
  config: SpringConfig,
  rawDt: number,
): SpringStepResult {
  const dtTotal = Math.min(Math.max(rawDt, 0.001), MAX_DT);
  const steps = Math.max(1, Math.ceil(dtTotal / SUBSTEP));
  const dt = dtTotal / steps;

  let x = value;
  let v = velocity;
  const invMass = 1 / config.mass;

  for (let i = 0; i < steps; i += 1) {
    const force = config.stiffness * (target - x) - config.damping * v;
    v += force * invMass * dt;
    x += v * dt;
  }

  const settled = Math.abs(target - x) < 0.08 && Math.abs(v) < 0.25;
  if (settled) {
    return { value: target, velocity: 0, settled: true };
  }
  return { value: x, velocity: v, settled: false };
}

export function stepSpringState(
  state: SpringAxisState,
  target: number,
  config: SpringConfig,
  rawDt: number,
): boolean {
  const dtTotal = Math.min(Math.max(rawDt, 0.001), MAX_DT);
  const steps = Math.max(1, Math.ceil(dtTotal / SUBSTEP));
  const dt = dtTotal / steps;

  let x = state.value;
  let v = state.velocity;
  const invMass = 1 / config.mass;

  for (let i = 0; i < steps; i += 1) {
    const force = config.stiffness * (target - x) - config.damping * v;
    v += force * invMass * dt;
    x += v * dt;
  }

  if (Math.abs(target - x) < 0.08 && Math.abs(v) < 0.25) {
    state.value = target;
    state.velocity = 0;
    return true;
  }

  state.value = x;
  state.velocity = v;
  return false;
}

export function expFollow(current: number, target: number, k: number, rawDt: number): number {
  const dt = Math.min(Math.max(rawDt, 0.001), MAX_DT);
  return current + (target - current) * (1 - Math.exp(-k * dt));
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const reducedMotionQuery: MediaQueryList | null =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null;

export function prefersReducedMotion(): boolean {
  return reducedMotionQuery?.matches ?? false;
}

export class WheelMomentumGuard {
  private acc = 0;
  private lockedUntil = 0;
  private readonly threshold: number;
  private readonly cooldownMs: number;

  constructor(threshold = 75, cooldownMs = 520) {
    this.threshold = threshold;
    this.cooldownMs = cooldownMs;
  }

  feed(delta: number, now: number): -1 | 0 | 1 {
    if (now < this.lockedUntil) {
      return 0;
    }
    if (delta === 0) {
      return 0;
    }
    if (this.acc !== 0 && Math.sign(delta) !== Math.sign(this.acc)) {
      this.acc = 0;
    }
    this.acc += delta;
    if (Math.abs(this.acc) >= this.threshold) {
      const dir = Math.sign(this.acc) as -1 | 1;
      this.acc = 0;
      this.lockedUntil = now + this.cooldownMs;
      return dir;
    }
    return 0;
  }

  decay(): void {
    this.acc *= 0.86;
    if (Math.abs(this.acc) < 0.5) {
      this.acc = 0;
    }
  }
}
