import { useEffect, useRef, type RefObject } from 'react';
import type { VoiceOrbMode } from '../utils/turnParser';

export type FerroMorphPhase = 'idle' | 'entering' | 'active' | 'exiting';

interface FerrofluidOrbProps {
  isActive: boolean;
  phase: FerroMorphPhase;
  mode: VoiceOrbMode;
  inputLevelRef: RefObject<number>;
  outputLevelRef: RefObject<number>;
}

interface ChannelSpec {
  listen: { h: number; s: number; l: number; a: number };
  speak: { h: number; s: number; l: number; a: number };
  shift: number;
  ox: number;
  oy: number;
  leadStart: number;
  leadEnd: number;
}

const CHANNELS: ChannelSpec[] = [
  {
    listen: { h: 148, s: 84, l: 42, a: 0.76 }, // Emerald Green
    speak: { h: 55, s: 96, l: 54, a: 0.66 }, // Canary Yellow
    shift: 0.0,
    ox: -1.3,
    oy: -0.9,
    leadStart: 0.0,
    leadEnd: 0.72,
  },
  {
    listen: { h: 164, s: 86, l: 42, a: 0.72 }, // Mint / Seafoam Green
    speak: { h: 45, s: 96, l: 50, a: 0.68 }, // Golden Yellow
    shift: 0.45,
    ox: 0.0,
    oy: 1.4,
    leadStart: 0.14,
    leadEnd: 0.86,
  },
  {
    listen: { h: 186, s: 88, l: 44, a: 0.74 }, // Aqua Teal
    speak: { h: 35, s: 92, l: 47, a: 0.72 }, // Warm Honey Amber
    shift: 0.9,
    ox: 1.3,
    oy: -0.5,
    leadStart: 0.28,
    leadEnd: 1.0,
  },
];

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function hslToRgba(h: number, s: number, l: number, a: number): string {
  const sNorm = s / 100;
  const lNorm = l / 100;
  const c = (1 - Math.abs(2 * lNorm - 1)) * sNorm;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hp < 1) {
    r1 = c;
    g1 = x;
  } else if (hp < 2) {
    r1 = x;
    g1 = c;
  } else if (hp < 3) {
    g1 = c;
    b1 = x;
  } else if (hp < 4) {
    g1 = x;
    b1 = c;
  } else if (hp < 5) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }
  const m = lNorm - c * 0.5;
  const r = Math.round((r1 + m) * 255);
  const g = Math.round((g1 + m) * 255);
  const b = Math.round((b1 + m) * 255);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}

function drawSmoothClosedLoop(
  ctx: CanvasRenderingContext2D,
  points: Array<{ x: number; y: number }>
): void {
  const n = points.length;
  ctx.beginPath();
  const firstMidX = (points[n - 1].x + points[0].x) * 0.5;
  const firstMidY = (points[n - 1].y + points[0].y) * 0.5;
  ctx.moveTo(firstMidX, firstMidY);
  for (let i = 0; i < n; i++) {
    const p = points[i];
    const next = points[(i + 1) % n];
    ctx.quadraticCurveTo(p.x, p.y, (p.x + next.x) * 0.5, (p.y + next.y) * 0.5);
  }
  ctx.closePath();
}

export function FerrofluidOrb({
  isActive,
  phase,
  mode,
  inputLevelRef,
  outputLevelRef,
}: FerrofluidOrbProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const phaseRef = useRef<FerroMorphPhase>(phase);
  phaseRef.current = phase;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const startLoopRef = useRef<() => void>(() => {});
  const morphImpulseRef = useRef(0);

  useEffect(() => {
    if (phase === 'entering') {
      morphImpulseRef.current = 0.72;
      startLoopRef.current();
    } else if (phase === 'exiting') {
      morphImpulseRef.current = 0.58;
      startLoopRef.current();
    } else if (phase === 'active') {
      startLoopRef.current();
    }
  }, [phase, isActive]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let width = 0;
    let height = 0;
    let dpr = 1;
    let rafId: number | null = null;
    let lastTimestamp = 0;
    let wavePhase = 0;
    let modeMix = modeRef.current === 'speaking' ? 1 : 0;
    let smoothedLevel = 0;
    let visualAlpha = phaseRef.current === 'idle' ? 0 : 1;
    let capsuleMix = 0;

    const syncCanvasSize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
      if (
        Math.abs(rect.width - width) > 0.35 ||
        Math.abs(rect.height - height) > 0.35 ||
        nextDpr !== dpr
      ) {
        width = Math.max(1, rect.width);
        height = Math.max(1, rect.height);
        dpr = nextDpr;
        canvas.width = Math.ceil(width * dpr);
        canvas.height = Math.ceil(height * dpr);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    };

    const clearFullCanvas = () => {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.restore();
    };

    const renderChromaticOrb = () => {
      if (width <= 0 || height <= 0) return;
      clearFullCanvas();
      if (visualAlpha <= 0.004) return;

      const alphaOut = visualAlpha * visualAlpha * (3 - 2 * visualAlpha);
      const isDark = document.documentElement.classList.contains('dark');
      const cx = width * 0.5;
      const cy = height * 0.5;
      const minDim = Math.min(width, height);

      // Final 136x136 sphere radius matches the original resting geometry identically
      const circleR = minDim * (0.31 + smoothedLevel * 0.045);

      // When stretched inside the wide input capsule, adapt radii to bridge the full box
      const pillRx = width * 0.455;
      const pillRy = Math.max(8, height * 0.37);
      const rxBase = lerp(circleR, pillRx, capsuleMix);
      const ryBase = lerp(circleR, pillRy, capsuleMix);

      const impulse = prefersReducedMotion ? 0 : morphImpulseRef.current;

      // Subtle atmospheric plasma halo only during capsule-to-orb condensation/expansion
      if (capsuleMix > 0.03 || impulse > 0.08) {
        const haloAlpha = Math.min(0.32, (capsuleMix * 0.26 + impulse * 0.14) * alphaOut);
        const haloRx = Math.max(rxBase * 1.16, 40);
        const haloRy = Math.max(ryBase * 1.45, 28);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(1, haloRy / haloRx);
        const grad = ctx.createRadialGradient(0, 0, haloRx * 0.1, 0, 0, haloRx);
        grad.addColorStop(0, hslToRgba(162, 86, isDark ? 52 : 44, haloAlpha));
        grad.addColorStop(0.55, hslToRgba(174, 82, isDark ? 48 : 42, haloAlpha * 0.45));
        grad.addColorStop(1, hslToRgba(174, 82, 48, 0));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(0, 0, haloRx, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      ctx.globalCompositeOperation = isDark ? 'screen' : 'multiply';
      const splitAmp = 0.8 + smoothedLevel * 3.8;
      const count = 64;

      for (const ch of CHANNELS) {
        const cMix = smoothstep(ch.leadStart, ch.leadEnd, modeMix);
        const h = lerp(ch.listen.h, ch.speak.h, cMix);
        const s = lerp(ch.listen.s, ch.speak.s, cMix);
        const lBase = lerp(ch.listen.l, ch.speak.l, cMix);
        const l = isDark ? lBase : Math.max(36, lBase - 4);
        const a = lerp(ch.listen.a, ch.speak.a, cMix) * alphaOut;

        // Horizontal stream convergence during capsule morph, tightening cleanly to orb offset
        const ox = cx + ch.ox * splitAmp * (1 + capsuleMix * 6.5);
        const oy = cy + ch.oy * splitAmp * (1 + capsuleMix * 0.35);

        const pts: Array<{ x: number; y: number }> = [];
        const wob = prefersReducedMotion
          ? 0.8
          : 1.8 + smoothedLevel * 9.5 + impulse * 3.4;

        for (let i = 0; i < count; i++) {
          const ang = (i / count) * Math.PI * 2;
          const baseRipple =
            Math.sin(ang * 3 + wavePhase * 1.9 + ch.shift) * wob * 0.55 +
            Math.cos(ang * 5 - wavePhase * 2.6 + ch.shift * 1.4) * wob * 0.35;

          // Surface-tension pinch wave flowing inward/outward along the horizontal axis during morph
          const morphPinch =
            capsuleMix *
            (Math.sin(ang * 2 - wavePhase * 3.2 + ch.shift * 1.8) * (4.2 + impulse * 5.0) +
              Math.cos(ang * 4 + wavePhase * 2.4) * 2.2);

          const rx = Math.max(2, rxBase + baseRipple * (1 + capsuleMix * 0.5) + morphPinch);
          const ry = Math.max(2, ryBase + baseRipple * (1 - capsuleMix * 0.35) + morphPinch * 0.32);

          pts.push({
            x: ox + Math.cos(ang) * rx,
            y: oy + Math.sin(ang) * ry,
          });
        }
        drawSmoothClosedLoop(ctx, pts);
        ctx.fillStyle = hslToRgba(h, s, l, a);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
    };

    const loop = (timestamp: number) => {
      if (!lastTimestamp) lastTimestamp = timestamp;
      const dt = Math.min((timestamp - lastTimestamp) / 1000, 0.05);
      lastTimestamp = timestamp;
      syncCanvasSize();

      const currentPhase = phaseRef.current;
      const shouldShow = currentPhase === 'entering' || currentPhase === 'active';

      if (currentPhase === 'idle' && !isActiveRef.current) {
        visualAlpha = 0;
        clearFullCanvas();
        rafId = null;
        lastTimestamp = 0;
        return;
      }

      if (prefersReducedMotion) {
        visualAlpha = shouldShow ? 1 : 0;
      } else if (shouldShow) {
        visualAlpha += (1 - visualAlpha) * (1 - Math.exp(-dt * 8.5));
        if (visualAlpha > 0.995) visualAlpha = 1;
      } else {
        // Complete fade cleanly before the ~380ms exit morph finishes so zero residue remains
        visualAlpha = Math.max(0, visualAlpha - dt * 4.4);
      }

      const aspect = width / Math.max(1, height);
      const rawCapsule = clamp01((aspect - 1.04) / 2.8);
      capsuleMix += (rawCapsule - capsuleMix) * (1 - Math.exp(-dt * 18));

      morphImpulseRef.current *= Math.exp(-dt * 4.2);

      const currentMode = modeRef.current;
      // 0 = Listening (Green), 1 = AI Speaking (Yellow)
      const targetMix =
        currentMode === 'speaking' ? 1 : currentMode === 'thinking' ? 0.45 : 0;

      const transitionRate = 1.15;
      if (modeMix < targetMix) {
        modeMix = Math.min(targetMix, modeMix + dt * transitionRate);
      } else if (modeMix > targetMix) {
        modeMix = Math.max(targetMix, modeMix - dt * transitionRate);
      }

      const listenLevel = Math.max(0.05, inputLevelRef.current ?? 0);
      const speakLevel = Math.max(0.08, outputLevelRef.current ?? 0);
      const thinkLevel =
        currentMode === 'thinking' ? 0.24 + 0.1 * Math.sin(timestamp * 0.005) : 0;

      const rawLevel =
        currentMode === 'speaking'
          ? speakLevel
          : currentMode === 'thinking'
            ? thinkLevel
            : lerp(listenLevel, speakLevel, modeMix);

      const rate = rawLevel > smoothedLevel ? 0.3 : 0.085;
      smoothedLevel += (rawLevel - smoothedLevel) * rate;
      wavePhase += dt * (0.7 + smoothedLevel * 4.0 + capsuleMix * 1.4);

      renderChromaticOrb();

      if (currentPhase !== 'idle' || isActiveRef.current) {
        rafId = window.requestAnimationFrame(loop);
      } else {
        clearFullCanvas();
        rafId = null;
        lastTimestamp = 0;
      }
    };

    const startLoop = () => {
      syncCanvasSize();
      if (rafId === null) {
        lastTimestamp = 0;
        rafId = window.requestAnimationFrame(loop);
      }
    };
    startLoopRef.current = startLoop;

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncCanvasSize) : null;
    ro?.observe(canvas);
    window.addEventListener('resize', syncCanvasSize);

    if (phaseRef.current !== 'idle' || isActiveRef.current) {
      startLoop();
    }

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = null;
      ro?.disconnect();
      window.removeEventListener('resize', syncCanvasSize);
    };
  }, [inputLevelRef, outputLevelRef]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={`absolute inset-0 w-full h-full z-[1] pointer-events-none ${
        phase === 'idle' ? 'opacity-0' : 'opacity-100'
      }`}
    />
  );
}
