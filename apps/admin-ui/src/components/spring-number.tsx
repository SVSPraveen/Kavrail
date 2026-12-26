'use client';

import { useEffect, useRef, useState } from 'react';

export function SpringNumber({
  value,
  format,
}: {
  value: number;
  format: (n: number) => string;
}) {
  const [display, setDisplay] = useState(() => format(value));
  const prevRef = useRef(value);
  const mountedRef = useRef(false);

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      prevRef.current = value;
      setDisplay(format(value));
      return;
    }
    const startVal = prevRef.current;
    const delta = value - startVal;
    if (Math.abs(delta) < 1e-6) {
      setDisplay(format(value));
      return;
    }
    const startMs = performance.now();
    const durationMs = 220;
    let raf = 0;
    const tick = (now: number) => {
      const raw = Math.min(1, (now - startMs) / durationMs);
      // Cubic ease-out matching --ease-out
      const eased = 1 - Math.pow(1 - raw, 3);
      setDisplay(format(startVal + delta * eased));
      if (raw < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        prevRef.current = value;
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, format]);

  return <span className="tabular">{display}</span>;
}
