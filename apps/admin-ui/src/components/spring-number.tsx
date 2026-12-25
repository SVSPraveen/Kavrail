'use client';

import { useEffect, useRef, useState } from 'react';
import { motion, useSpring, useTransform } from 'framer-motion';

export function SpringNumber({
  value,
  format,
}: {
  value: number;
  format: (n: number) => string;
}) {
  const spring = useSpring(0, { stiffness: 220, damping: 28, mass: 0.8 });
  const rounded = useTransform(spring, (latest) => format(latest));
  const [display, setDisplay] = useState(() => format(value));
  const mounted = useRef(false);

  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      spring.jump(value);
      setDisplay(format(value));
      return;
    }
    spring.set(value);
  }, [value, spring, format]);

  useEffect(() => {
    return rounded.on('change', (v) => setDisplay(v));
  }, [rounded]);

  return <motion.span className="tabular">{display}</motion.span>;
}
