import {
  prefersReducedMotion,
  SPRING_PRESETS,
  stepSpringState,
  type SpringAxisState,
} from '../motion/spring.ts';

export interface SpringLayoutTarget {
  el: HTMLElement;
  x: number;
  y: number;
  scale?: number;
}

interface SpringEntry {
  el: HTMLElement;
  x: SpringAxisState;
  y: SpringAxisState;
  scale: SpringAxisState;
  targetX: number;
  targetY: number;
  targetScale: number;
  animating: boolean;
}

export class SpringLayoutController {
  private readonly entries = new Map<string, SpringEntry>();
  private rafId: number | null = null;
  private lastFrameMs = 0;

  private static applyTransform(el: HTMLElement, x: number, y: number, scale: number): void {
    el.style.transform =
      scale === 1
        ? `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`
        : `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
  }

  private static setAnimatingFlag(entry: SpringEntry, active: boolean): void {
    if (entry.animating === active) return;
    entry.animating = active;
    if (active) {
      entry.el.classList.add('is-animating');
    } else {
      entry.el.classList.remove('is-animating');
    }
  }

  private tick = (now: number): void => {
    const rawDt = this.lastFrameMs ? (now - this.lastFrameMs) / 1000 : 1 / 60;
    this.lastFrameMs = now;
    const reduced = prefersReducedMotion();

    let anyMoving = false;
    for (const entry of this.entries.values()) {
      if (reduced) {
        entry.x.value = entry.targetX;
        entry.x.velocity = 0;
        entry.y.value = entry.targetY;
        entry.y.velocity = 0;
        entry.scale.value = entry.targetScale;
        entry.scale.velocity = 0;
        SpringLayoutController.applyTransform(entry.el, entry.x.value, entry.y.value, entry.scale.value);
        SpringLayoutController.setAnimatingFlag(entry, false);
        continue;
      }

      const settledX = stepSpringState(entry.x, entry.targetX, SPRING_PRESETS.fluid, rawDt);
      const settledY = stepSpringState(entry.y, entry.targetY, SPRING_PRESETS.fluid, rawDt);
      const settledScale = stepSpringState(entry.scale, entry.targetScale, SPRING_PRESETS.snappy, rawDt);

      SpringLayoutController.applyTransform(entry.el, entry.x.value, entry.y.value, entry.scale.value);

      if (settledX && settledY && settledScale) {
        SpringLayoutController.setAnimatingFlag(entry, false);
      } else {
        SpringLayoutController.setAnimatingFlag(entry, true);
        anyMoving = true;
      }
    }

    if (anyMoving) {
      this.rafId = window.requestAnimationFrame(this.tick);
    } else {
      this.rafId = null;
      this.lastFrameMs = 0;
    }
  };

  private ensureRunning(): void {
    if (this.rafId === null) {
      this.lastFrameMs = performance.now();
      this.rafId = window.requestAnimationFrame(this.tick);
    }
  }

  sync(
    targets: Map<string, SpringLayoutTarget>,
    opts: { pageSwitched: boolean; initialPaint: boolean; skipId?: string | null },
  ): void {
    if (opts.pageSwitched) {
      for (const entry of this.entries.values()) {
        SpringLayoutController.setAnimatingFlag(entry, false);
      }
      this.entries.clear();
    }

    const reduced = prefersReducedMotion();
    let needsAnim = false;

    for (const [id, target] of targets) {
      const targetScale = target.scale ?? 1;
      const existing = this.entries.get(id);

      if (!existing) {
        const snap = opts.pageSwitched || opts.initialPaint || reduced || opts.skipId === id;
        const initialScale = snap ? targetScale : 0.88;
        const entry: SpringEntry = {
          el: target.el,
          x: { value: target.x, velocity: 0 },
          y: { value: target.y, velocity: 0 },
          scale: { value: initialScale, velocity: 0 },
          targetX: target.x,
          targetY: target.y,
          targetScale,
          animating: false,
        };
        this.entries.set(id, entry);
        SpringLayoutController.applyTransform(entry.el, entry.x.value, entry.y.value, entry.scale.value);
        if (initialScale !== targetScale) {
          SpringLayoutController.setAnimatingFlag(entry, true);
          needsAnim = true;
        } else {
          SpringLayoutController.setAnimatingFlag(entry, false);
        }
        continue;
      }

      existing.el = target.el;
      existing.targetX = target.x;
      existing.targetY = target.y;
      existing.targetScale = targetScale;

      if (opts.skipId === id || reduced) {
        existing.x.value = target.x;
        existing.x.velocity = 0;
        existing.y.value = target.y;
        existing.y.velocity = 0;
        existing.scale.value = targetScale;
        existing.scale.velocity = 0;
        SpringLayoutController.applyTransform(existing.el, existing.x.value, existing.y.value, existing.scale.value);
        SpringLayoutController.setAnimatingFlag(existing, false);
      } else if (
        Math.abs(existing.x.value - target.x) > 0.2 ||
        Math.abs(existing.y.value - target.y) > 0.2 ||
        Math.abs(existing.scale.value - targetScale) > 0.002
      ) {
        SpringLayoutController.setAnimatingFlag(existing, true);
        needsAnim = true;
      }
    }

    for (const [id, entry] of this.entries) {
      if (!targets.has(id)) {
        SpringLayoutController.setAnimatingFlag(entry, false);
        this.entries.delete(id);
      }
    }

    if (needsAnim) {
      this.ensureRunning();
    }
  }

  destroy(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.entries.clear();
  }
}
