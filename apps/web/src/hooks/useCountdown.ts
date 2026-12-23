import { useEffect, useState } from "react";

export function useCountdown(targetMs: number | null): number {
  const [remaining, setRemaining] = useState(() => (targetMs ? Math.max(0, targetMs - Date.now()) : 0));

  useEffect(() => {
    if (targetMs === null) {
      setRemaining(0);
      return;
    }
    const update = () => setRemaining(Math.max(0, targetMs - Date.now()));
    update();
    const timer = window.setInterval(update, 500);
    return () => window.clearInterval(timer);
  }, [targetMs]);

  return remaining;
}
