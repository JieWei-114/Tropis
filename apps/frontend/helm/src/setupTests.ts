import '@testing-library/jest-dom';
// Initialize i18next (EN resources bundled) so components using
// useTranslation render real English strings in tests.
import './lib/i18n';

// What jsdom does not have: it lays nothing out and draws nothing.
globalThis.ResizeObserver ??= class {
  constructor(changed: ResizeObserverCallback) {
    void changed;
  }
  observe() {}
  unobserve() {}
  disconnect() {}
};
globalThis.Path2D ??= class {
  rect() {}
  moveTo() {}
  lineTo() {}
  closePath() {}
} as unknown as typeof Path2D;
const pen: unknown = new Proxy(() => pen, { get: () => pen, set: () => true });
HTMLCanvasElement.prototype.getContext = ((kind: string) =>
  kind === '2d' ? pen : null) as HTMLCanvasElement['getContext'];
window.matchMedia ??= () =>
  ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }) as unknown as MediaQueryList;
window.scrollTo = () => undefined;
// Without a size every row of a virtual table would fit on the screen.
Object.defineProperties(HTMLElement.prototype, {
  offsetHeight: { configurable: true, value: 64 },
  offsetWidth: { configurable: true, value: 800 },
  clientHeight: { configurable: true, value: 480 },
  clientWidth: { configurable: true, value: 800 },
});
