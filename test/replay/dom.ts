// Headless stand-ins for the bits of the browser the goblins touch when they are built: a 2D canvas (name tags, the
// painted atlas). Nothing is drawn; the replays only read positions, health and what happened.
const noop = () => {};
function fakeContext(): CanvasRenderingContext2D {
  const target: Record<string, unknown> = {
    measureText: (t: string) => ({ width: String(t).length * 14 }),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }),
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createPattern: () => ({}),
  };
  return new Proxy(target, { get: (t, k) => (k in t ? t[k as string] : noop), set: (t, k, v) => { t[k as string] = v; return true; } }) as unknown as CanvasRenderingContext2D;
}
function fakeCanvas() {
  const ctx = fakeContext();
  return { width: 300, height: 150, style: {}, getContext: () => ctx, toDataURL: () => 'data:,', addEventListener: noop, removeEventListener: noop };
}
export function installFakeDom() {
  const g = globalThis as Record<string, unknown>;
  if (g.document) return;
  g.document = { createElement: (tag: string) => (tag === 'canvas' ? fakeCanvas() : { style: {}, appendChild: noop, addEventListener: noop }) };
}
