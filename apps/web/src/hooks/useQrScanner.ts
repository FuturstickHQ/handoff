import { useCallback, useEffect, useRef, useState } from "react";
import jsQR from "jsqr";

export type ScannerStatus = "idle" | "starting" | "scanning" | "error";

function describeCameraError(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  switch (name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Camera access was blocked. Allow camera permission in your browser settings, or enter the pairing code instead.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No camera was found on this device. Enter the pairing code instead.";
    case "NotReadableError":
      return "The camera is already in use by another app. Close it and try again, or enter the pairing code.";
    default:
      return "Could not start the camera. Enter the pairing code instead.";
  }
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 16);
  });
}

export interface QrScannerControls {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  status: ScannerStatus;
  error: string | null;
  start: () => Promise<void>;
  stop: () => void;
}

/**
 * Camera QR scanner using getUserMedia + jsQR. All frames are processed in
 * the page; nothing is uploaded. Stops every media track on stop/unmount.
 */
export function useQrScanner(onResult: (text: string) => void): QrScannerControls {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [status, setStatus] = useState<ScannerStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const runIdRef = useRef(0);
  const resultRef = useRef(onResult);
  resultRef.current = onResult;

  const stop = useCallback(() => {
    runIdRef.current += 1;
    cleanupRef.current?.();
  }, []);

  const start = useCallback(async () => {
    stop();
    const runId = runIdRef.current;
    setError(null);

    if (typeof window !== "undefined" && !window.isSecureContext) {
      setStatus("error");
      setError(
        "Camera scanning needs a secure connection (HTTPS or localhost). Enter the pairing code instead.",
      );
      return;
    }
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setStatus("error");
      setError("This browser cannot access the camera. Enter the pairing code instead.");
      return;
    }

    setStatus("starting");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });
    } catch (cameraError) {
      if (runIdRef.current !== runId) return;
      setStatus("error");
      setError(describeCameraError(cameraError));
      return;
    }

    // The user may have stopped scanning while the permission prompt was open.
    if (runIdRef.current !== runId) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    // Wait briefly for the <video> element to be mounted after status changed.
    let video = videoRef.current;
    for (let attempt = 0; !video && attempt < 20; attempt += 1) {
      await nextFrame();
      if (runIdRef.current !== runId) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      video = videoRef.current;
    }
    if (!video) {
      for (const track of stream.getTracks()) track.stop();
      setStatus("idle");
      return;
    }

    let stopped = false;
    let raf = 0;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const activeVideo = video;

    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
      activeVideo.pause();
      activeVideo.srcObject = null;
      for (const track of stream.getTracks()) track.stop();
      cleanupRef.current = null;
      setStatus("idle");
    };
    cleanupRef.current = cleanup;

    activeVideo.srcObject = stream;
    activeVideo.muted = true;
    activeVideo.playsInline = true;
    try {
      await activeVideo.play();
    } catch {
      // Autoplay restrictions are unlikely with a muted inline video; the
      // frame loop still works once metadata arrives.
    }
    if (stopped || runIdRef.current !== runId) {
      cleanup();
      return;
    }
    setStatus("scanning");

    let lastScan = 0;
    const tick = (time: number) => {
      if (stopped) return;
      if (typeof requestAnimationFrame === "function") raf = requestAnimationFrame(tick);
      else raf = window.setTimeout(() => tick(performance.now()), 120) as unknown as number;
      if (time - lastScan < 120) return;
      lastScan = time;
      if (activeVideo.readyState < 2 || activeVideo.videoWidth === 0 || activeVideo.videoHeight === 0 || !context) {
        return;
      }
      const scale = Math.min(1, 720 / Math.max(activeVideo.videoWidth, activeVideo.videoHeight));
      const width = Math.max(1, Math.round(activeVideo.videoWidth * scale));
      const height = Math.max(1, Math.round(activeVideo.videoHeight * scale));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      context.drawImage(activeVideo, 0, 0, width, height);
      let image: ImageData;
      try {
        image = context.getImageData(0, 0, width, height);
      } catch {
        return;
      }
      const found = jsQR(image.data, width, height, { inversionAttempts: "dontInvert" });
      if (found?.data) {
        cleanup();
        resultRef.current(found.data);
      }
    };
    if (typeof requestAnimationFrame === "function") raf = requestAnimationFrame(tick);
    else raf = window.setTimeout(() => tick(performance.now()), 120) as unknown as number;
  }, [stop]);

  useEffect(() => {
    return () => {
      runIdRef.current += 1;
      cleanupRef.current?.();
    };
  }, []);

  return { videoRef, status, error, start, stop };
}
