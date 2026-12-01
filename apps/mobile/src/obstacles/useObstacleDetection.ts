/**
 * Camera -> backend -> speech/haptics loop for obstacle warnings.
 *
 * Runs only while `active` is true AND the app is in the foreground AND the
 * camera is mounted and ready. Turning any of those off stops capturing and
 * closes the WebSocket, so the camera never runs in the background.
 *
 * All model inference happens on the backend (see backend/vision/). This hook
 * only captures small JPEGs, sends them, and acts on the structured results.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { File } from "expo-file-system";
import { cue } from "../services/haptics";
import { isSpeaking, speak } from "../services/speech";
import type { Verbosity } from "../settings/settingsModel";
import { ObstacleAnnouncer, type Announcement } from "./announcer";
import { VISION_CONFIG, choosePictureSize, type VisionStreamConfig } from "./config";
import { ObstructionMonitor, type ObstructionEvent } from "./obstructionMonitor";
import { streamUrl } from "./protocol";
import {
  VisionStreamClient,
  type ConnectionState,
  type DeliveredResult,
  type SocketLike,
  type StreamStats,
} from "./streamClient";

export type UseObstacleDetectionOptions = {
  apiUrl?: string;
  /** Whether the screen that uses the camera is showing and wants warnings. */
  active: boolean;
  verbosity?: Verbosity;
  /** Speak and vibrate warnings. Off = detect and display only. */
  announce?: boolean;
  config?: VisionStreamConfig;
  onAnnouncement?: (announcement: Announcement) => void;
  onObstruction?: (event: ObstructionEvent) => void;
};

export type ObstacleDetectionState = {
  cameraRef: React.RefObject<CameraView | null>;
  /** Pass to CameraView. */
  cameraProps: {
    active: boolean;
    pictureSize: string | undefined;
    onCameraReady: () => void;
    onMountError: (event: { message: string }) => void;
  };
  permission: "unknown" | "granted" | "denied";
  requestPermission: () => Promise<void>;
  running: boolean;
  connection: ConnectionState;
  statusText: string;
  latest: DeliveredResult | null;
  stats: StreamStats | null;
  lastAnnouncement: string | null;
};

const IDLE_POLL_MS = 40;

function useAppActive(): boolean {
  const [activeApp, setActiveApp] = useState(AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setActiveApp(s === "active"));
    return () => sub.remove();
  }, []);
  return activeApp;
}

export function useObstacleDetection({
  apiUrl,
  active,
  verbosity = "normal",
  announce = true,
  config = VISION_CONFIG,
  onAnnouncement,
  onObstruction,
}: UseObstacleDetectionOptions): ObstacleDetectionState {
  const cameraRef = useRef<CameraView | null>(null);
  const [permissionResponse, requestPermissionRaw] = useCameraPermissions();
  const [cameraReady, setCameraReady] = useState(false);
  const [pictureSize, setPictureSize] = useState<string | undefined>(undefined);
  const [connection, setConnection] = useState<ConnectionState>("idle");
  const [statusDetail, setStatusDetail] = useState<string | null>(null);
  const [latest, setLatest] = useState<DeliveredResult | null>(null);
  const [stats, setStats] = useState<StreamStats | null>(null);
  const [lastAnnouncement, setLastAnnouncement] = useState<string | null>(null);
  const appActive = useAppActive();

  const permission: ObstacleDetectionState["permission"] = !permissionResponse
    ? "unknown"
    : permissionResponse.granted
      ? "granted"
      : "denied";
  const running = active && appActive && permission === "granted" && !!apiUrl;

  // Latest values for callbacks that outlive a render.
  const verbosityRef = useRef(verbosity);
  verbosityRef.current = verbosity;
  const announceRef = useRef(announce);
  announceRef.current = announce;
  const onAnnouncementRef = useRef(onAnnouncement);
  onAnnouncementRef.current = onAnnouncement;
  const onObstructionRef = useRef(onObstruction);
  onObstructionRef.current = onObstruction;

  const cameraReadyRef = useRef(cameraReady);
  cameraReadyRef.current = cameraReady;
  const announcerRef = useRef(new ObstacleAnnouncer());
  const monitorRef = useRef(new ObstructionMonitor());

  // Ask once when the feature is first turned on.
  useEffect(() => {
    if (active && permissionResponse && !permissionResponse.granted && permissionResponse.canAskAgain) {
      void requestPermissionRaw();
    }
  }, [active, permissionResponse, requestPermissionRaw]);

  // The camera unmounts with its screen; it must report ready again.
  useEffect(() => {
    if (!active) setCameraReady(false);
  }, [active]);

  const handleResult = useCallback((result: DeliveredResult) => {
    setLatest(result);
    if (result.tooOld) return; // shown, but never announced from an old view

    const obstruction = monitorRef.current.update(result);
    if (obstruction) onObstructionRef.current?.(obstruction);

    if (!announceRef.current) return;
    const announcement = announcerRef.current.next(result, verbosityRef.current, isSpeaking());
    if (!announcement) return;
    speak(announcement.text, announcement.speech, { force: announcement.speech === "hazard" });
    if (announcement.haptic) cue(announcement.haptic);
    setLastAnnouncement(announcement.text);
    onAnnouncementRef.current?.(announcement);
  }, []);

  // Connection + capture loop.
  useEffect(() => {
    if (!running || !apiUrl) {
      setConnection("idle");
      return;
    }
    announcerRef.current.reset();
    monitorRef.current.reset();

    const client = new VisionStreamClient({
      url: streamUrl(apiUrl),
      config,
      createSocket: (url) => new WebSocket(url) as unknown as SocketLike,
      onResult: handleResult,
      onStateChange: (state, detail) => {
        setConnection(state);
        setStatusDetail(detail ?? null);
      },
    });
    client.start();

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastStatsAt = 0;

    const schedule = (ms: number) => {
      if (!cancelled) timer = setTimeout(tick, ms);
    };

    const tick = async () => {
      timer = null;
      if (cancelled) return;
      const camera = cameraRef.current;
      if (!camera || !cameraReadyRef.current || !client.readyForFrame()) {
        schedule(Math.max(IDLE_POLL_MS, Math.min(client.msUntilNextFrame(), 200)));
        return;
      }
      const capturedAt = Date.now();
      try {
        const photo = await camera.takePictureAsync({
          quality: config.jpegQuality,
          base64: true,
          exif: false,
          shutterSound: false,
        });
        if (photo?.uri) deleteQuietly(photo.uri); // never let frames pile up in the cache
        if (!cancelled && photo?.base64) client.sendFrame(photo.base64, capturedAt);
      } catch (error) {
        // The camera can briefly refuse while it is (re)configuring.
        console.warn("[vision] capture failed:", error);
        schedule(250);
        return;
      }
      const now = Date.now();
      if (now - lastStatsAt > 500) {
        lastStatsAt = now;
        setStats({ ...client.stats });
      }
      schedule(0);
    };
    schedule(0);

    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
      client.stop();
    };
  }, [running, apiUrl, config, handleResult]);

  const onCameraReady = useCallback(() => {
    setCameraReady(true);
    const camera = cameraRef.current;
    if (!camera || pictureSize) return;
    camera
      .getAvailablePictureSizesAsync()
      .then((sizes) => setPictureSize(choosePictureSize(sizes, config.captureWidth)))
      .catch(() => {});
  }, [config.captureWidth, pictureSize]);

  const onMountError = useCallback((event: { message: string }) => {
    setCameraReady(false);
    setStatusDetail(`Camera error: ${event.message}`);
  }, []);

  const requestPermission = useCallback(async () => {
    await requestPermissionRaw();
  }, [requestPermissionRaw]);

  return {
    cameraRef,
    cameraProps: { active: running, pictureSize, onCameraReady, onMountError },
    permission,
    requestPermission,
    running,
    connection,
    statusText: describeStatus({ apiUrl, permission, active, appActive, connection, statusDetail }),
    latest,
    stats,
    lastAnnouncement,
  };
}

function deleteQuietly(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    /* cache files are cleaned up by the OS eventually */
  }
}

function describeStatus(s: {
  apiUrl?: string;
  permission: ObstacleDetectionState["permission"];
  active: boolean;
  appActive: boolean;
  connection: ConnectionState;
  statusDetail: string | null;
}): string {
  if (!s.apiUrl) return "Set EXPO_PUBLIC_API_URL to use obstacle detection.";
  if (s.permission === "denied") return "Camera permission is off. Allow it in Settings.";
  if (!s.active) return "Obstacle detection is off.";
  if (!s.appActive) return "Paused while the app is in the background.";
  switch (s.connection) {
    case "connecting":
      return "Connecting to the obstacle detector...";
    case "reconnecting":
      return `Reconnecting${s.statusDetail ? ` (${s.statusDetail})` : ""}...`;
    case "connected":
      return "Obstacle detection is on.";
    case "unavailable":
      return `Obstacle detector unavailable${s.statusDetail ? `: ${s.statusDetail}` : ""}.`;
    default:
      return s.statusDetail ?? "Starting camera...";
  }
}
