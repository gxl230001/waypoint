import { useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";
import { Accelerometer, Gyroscope } from "expo-sensors";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { cue } from "../services/haptics";
import { speak } from "../services/speech";
import {
  DEMO_ROUTE,
  GuidedRoute,
  type GuidanceEvent,
  type RouteLeg,
  type RouteSnapshot,
} from "./guidedRoute";

type Subscription = { remove: () => void };

/** Matches the fall detector, since the update interval is shared per sensor. */
const UPDATE_INTERVAL_MS = 20;
const KEEP_AWAKE_TAG = "waypoint-guided-route";

const IDLE: RouteSnapshot = {
  phase: "idle",
  legIndex: 0,
  steps: 0,
  targetSteps: 0,
  turnedDeg: 0,
  instruction: "",
  totalSteps: 0,
};

export type GuidedRouteState = {
  snapshot: RouteSnapshot;
  error: string | null;
  start: (intro?: string) => Promise<boolean>;
  stop: () => void;
  simulateStep: () => void;
  simulateTurn: (deg: number) => void;
};

export type UseGuidedRouteOptions = {
  route?: readonly RouteLeg[];
  /** While true, sensor readings are ignored (for example during SOS). */
  paused?: boolean;
  /** Every spoken direction, so the app can show it as the latest message. */
  onGuidance?: (event: GuidanceEvent) => void;
};

/**
 * Runs the demo route against live accelerometer and gyroscope data, speaking
 * each direction and confirming it from the phone's motion.
 */
export function useGuidedRoute({
  route = DEMO_ROUTE,
  paused = false,
  onGuidance,
}: UseGuidedRouteOptions = {}): GuidedRouteState {
  const [snapshot, setSnapshot] = useState<RouteSnapshot>(IDLE);
  const [error, setError] = useState<string | null>(null);

  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const onGuidanceRef = useRef(onGuidance);
  onGuidanceRef.current = onGuidance;
  const subs = useRef<Subscription[]>([]);
  const mountedRef = useRef(true);

  const trackerRef = useRef<GuidedRoute | null>(null);
  if (trackerRef.current === null) {
    trackerRef.current = new GuidedRoute(
      route,
      // iOS reports gravity as -1 g on z when face up, Android as +1 g.
      { accelUpSign: Platform.OS === "ios" ? -1 : 1 },
      (event) => {
        speak(event.text, event.urgent ? "hazard" : "direction", { force: true });
        cue(event.cue);
        onGuidanceRef.current?.(event);
      }
    );
  }

  const publish = useCallback(() => {
    if (!mountedRef.current || !trackerRef.current) return;
    const next = trackerRef.current.snapshot();
    // Only re-render when something the UI shows has changed.
    setSnapshot((prev) =>
      prev.phase === next.phase &&
      prev.legIndex === next.legIndex &&
      prev.steps === next.steps &&
      prev.instruction === next.instruction &&
      Math.round(prev.turnedDeg / 5) === Math.round(next.turnedDeg / 5)
        ? prev
        : next
    );
  }, []);

  const unsubscribe = useCallback(() => {
    subs.current.forEach((s) => s.remove());
    subs.current = [];
    try {
      deactivateKeepAwake(KEEP_AWAKE_TAG);
    } catch {
      /* not fatal */
    }
  }, []);

  const stop = useCallback(() => {
    unsubscribe();
    trackerRef.current?.stop();
    publish();
  }, [publish, unsubscribe]);

  const start = useCallback(
    async (intro = "") => {
      const tracker = trackerRef.current!;
      unsubscribe();
      setError(null);

      let sensorsOk = false;
      try {
        const [acc, gyro] = await Promise.all([
          Accelerometer.isAvailableAsync(),
          Gyroscope.isAvailableAsync(),
        ]);
        sensorsOk = acc && gyro;
      } catch {
        sensorsOk = false;
      }

      // Directions still start without sensors, so the dev buttons can drive them.
      tracker.start(performance.now(), intro);
      publish();

      if (!sensorsOk) {
        setError("Motion sensors unavailable. Use the simulate buttons.");
        return false;
      }

      Accelerometer.setUpdateInterval(UPDATE_INTERVAL_MS);
      Gyroscope.setUpdateInterval(UPDATE_INTERVAL_MS);
      subs.current = [
        Accelerometer.addListener((a) => {
          if (pausedRef.current) return;
          tracker.onAccelerometer(a, performance.now());
          publish();
          if (tracker.snapshot().phase === "arrived") unsubscribe();
        }),
        Gyroscope.addListener((w) => {
          if (pausedRef.current) return;
          tracker.onGyroscope(w, performance.now());
        }),
      ];
      activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
      return true;
    },
    [publish, unsubscribe]
  );

  const simulateStep = useCallback(() => {
    trackerRef.current?.simulateStep(performance.now());
    publish();
  }, [publish]);

  const simulateTurn = useCallback(
    (deg: number) => {
      trackerRef.current?.simulateTurn(deg, performance.now());
      publish();
    },
    [publish]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      unsubscribe();
    };
  }, [unsubscribe]);

  return { snapshot, error, start, stop, simulateStep, simulateTurn };
}
