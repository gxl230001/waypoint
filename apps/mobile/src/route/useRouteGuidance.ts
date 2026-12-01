import { useCallback, useEffect, useRef, useState } from "react";
import * as Location from "expo-location";
import { Pedometer } from "expo-sensors";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { getSettings } from "../settings/settingsStore";
import {
  addHeading,
  addSteps,
  startGuidance,
  type GuidanceCue,
  type GuidanceResult,
  type GuidanceState,
} from "./guidance";
import type { Route } from "./types";

const KEEP_AWAKE_TAG = "waypoint-route-guidance";

type Subscription = { remove: () => void };

/**
 * Feeds step counts and compass headings into the guidance logic.
 * `onCues` is called with whatever should be spoken or felt.
 */
export function useRouteGuidance(onCues: (cues: GuidanceCue[]) => void) {
  const [state, setState] = useState<GuidanceState | null>(null);
  /** Set when steps or compass are unavailable, so the user can be told. */
  const [sensorProblem, setSensorProblem] = useState<string | null>(null);
  const stateRef = useRef<GuidanceState | null>(null);
  const subscriptions = useRef<Subscription[]>([]);
  const session = useRef(0);
  const onCuesRef = useRef(onCues);
  onCuesRef.current = onCues;

  const apply = useCallback((result: GuidanceResult) => {
    stateRef.current = result.state;
    setState(result.state);
    if (result.cues.length > 0) onCuesRef.current(result.cues);
  }, []);

  const release = useCallback(() => {
    session.current += 1;
    subscriptions.current.forEach((s) => s.remove());
    subscriptions.current = [];
    try {
      deactivateKeepAwake(KEEP_AWAKE_TAG);
    } catch {
      // Not fatal.
    }
  }, []);

  const stop = useCallback(() => {
    release();
    stateRef.current = null;
    setState(null);
    setSensorProblem(null);
  }, [release]);

  /** Adds steps, from the pedometer or from the demo view's simulate button. */
  const walk = useCallback(
    (delta: number) => {
      if (stateRef.current) {
        apply(addSteps(stateRef.current, delta, getSettings().verbosity));
      }
    },
    [apply]
  );

  const watchSensors = useCallback(async () => {
    const mine = session.current;
    const keep = (sub: Subscription) => {
      if (mine === session.current) subscriptions.current.push(sub);
      else sub.remove(); // guidance stopped while we were waiting
    };
    const problems: string[] = [];

    try {
      const motion = (await Pedometer.isAvailableAsync())
        ? await Pedometer.requestPermissionsAsync()
        : null;
      if (!motion?.granted) {
        problems.push("Steps cannot be counted.");
      } else if (mine === session.current) {
        let counted = 0;
        keep(
          Pedometer.watchStepCount(({ steps }) => {
            const delta = steps - counted;
            counted = steps;
            walk(delta);
          })
        );
      }
    } catch {
      problems.push("Steps cannot be counted.");
    }

    try {
      const location = await Location.requestForegroundPermissionsAsync();
      if (location.status !== "granted") {
        problems.push("Compass is off. Allow location access.");
      } else {
        keep(
          await Location.watchHeadingAsync(({ magHeading }) => {
            if (stateRef.current) {
              apply(
                addHeading(stateRef.current, magHeading, Date.now(), getSettings().verbosity)
              );
            }
          })
        );
      }
    } catch {
      problems.push("Compass is unavailable.");
    }

    if (mine === session.current) {
      setSensorProblem(problems.length > 0 ? problems.join(" ") : null);
    }
  }, [apply, walk]);

  const start = useCallback(
    (route: Route): boolean => {
      const result = startGuidance(route);
      if (!result) return false;
      release();
      setSensorProblem(null);
      apply(result);
      activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
      void watchSensors();
      return true;
    },
    [apply, release, watchSensors]
  );

  useEffect(() => release, [release]);

  return { state, sensorProblem, start, stop, walk };
}
