import { useEffect, useRef, useState } from "react";
import type { TransferSnapshot } from "@fosi-drop/transfer-engine";

export interface TransferMetrics {
  /** Measured bytes per second, or null when there is not enough fresh data. */
  speedBytesPerSec: number | null;
  /** Estimated seconds remaining, or null when it cannot be estimated honestly. */
  etaSeconds: number | null;
}

const WINDOW_MS = 5000;
const MIN_SPAN_MS = 400;

/**
 * Measures transfer speed from real progress snapshots (bytes acknowledged by
 * the receiver). Speed and ETA are reported as null while stalled or before
 * enough samples exist, so the UI never shows invented numbers.
 */
export function useTransferMetrics(snapshot: TransferSnapshot): TransferMetrics {
  const samplesRef = useRef<Array<{ t: number; bytes: number }>>([]);
  const [metrics, setMetrics] = useState<TransferMetrics>({ speedBytesPerSec: null, etaSeconds: null });
  const active = snapshot.status === "transferring" || snapshot.status === "verifying";
  const bytes = snapshot.bytesTransferred;
  const total = snapshot.totalBytes;
  const transferId = snapshot.transferId;

  useEffect(() => {
    samplesRef.current = [];
    setMetrics({ speedBytesPerSec: null, etaSeconds: null });
  }, [transferId]);

  useEffect(() => {
    const samples = samplesRef.current;
    if (!active) {
      samples.length = 0;
      setMetrics({ speedBytesPerSec: null, etaSeconds: null });
      return;
    }

    const compute = () => {
      const now = performance.now();
      while (samples.length > 0 && now - samples[0]!.t > WINDOW_MS) samples.shift();
      const first = samples[0];
      const last = samples[samples.length - 1];
      if (!first || !last || samples.length < 2 || last.bytes <= first.bytes) {
        setMetrics((prev) => (prev.speedBytesPerSec === null && prev.etaSeconds === null ? prev : { speedBytesPerSec: null, etaSeconds: null }));
        return;
      }
      const spanMs = last.t - first.t;
      if (spanMs < MIN_SPAN_MS) return;
      const speed = ((last.bytes - first.bytes) * 1000) / spanMs;
      const remaining = Math.max(0, total - last.bytes);
      const next: TransferMetrics = {
        speedBytesPerSec: speed > 0 ? speed : null,
        etaSeconds: speed > 0 ? (remaining > 0 ? remaining / speed : 0) : null,
      };
      setMetrics((prev) => {
        if (prev.speedBytesPerSec === null && next.speedBytesPerSec === null) return prev;
        return next;
      });
    };

    const now = performance.now();
    const last = samples[samples.length - 1];
    if (!last) samples.push({ t: now, bytes });
    else if (bytes !== last.bytes) {
      samples.push({ t: now, bytes });
      if (samples.length > 60) samples.shift();
    }
    compute();
    const timer = window.setInterval(compute, 500);
    return () => window.clearInterval(timer);
  }, [active, bytes, total, transferId]);

  return metrics;
}
