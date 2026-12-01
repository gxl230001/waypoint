import React, { useCallback, useEffect, useState } from "react";
import {
  Linking,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { ActionButton } from "./src/components/ActionButton";
import { ViewToggle } from "./src/components/ViewToggle";
import { TrialCounters } from "./src/fall/TrialCounters";
import { useFallDetector } from "./src/fall/useFallDetector";
import {
  ImuCollectionPanel,
  type ImuSummary,
} from "./src/imu/ImuCollectionPanel";
import { SettingsPanel } from "./src/settings/SettingsPanel";
import { useGuidedRoute } from "./src/navigation/useGuidedRoute";
import type { RouteSnapshot } from "./src/navigation/guidedRoute";

import { HomeScreen, type UserViewMode } from "./src/screens/HomeScreen";
import {
  HELP_TEXT,
  contactTelUrl,
  parseCommand,
  parseSosReply,
} from "./src/voice/commands";
import { useSettings } from "./src/settings/useSettings";
import { useHoldToTalk } from "./src/voice/recognizer";
import { cue } from "./src/services/haptics";
import { speak, stopSpeaking } from "./src/services/speech";
import { ObstacleCamera } from "./src/obstacles/ObstacleCamera";
import type { ObstructionEvent } from "./src/obstacles/obstructionMonitor";
import { useObstacleDetection } from "./src/obstacles/useObstacleDetection";

const API_URL = process.env.EXPO_PUBLIC_API_URL;

const DEMO_DESTINATION = "JO 4.102";
/** How long the arrival screen stays up before returning to the chat screen. */
const ARRIVED_HOLD_MS = 8000;
const SOS_MESSAGE = "SOS. Please respond.";

export default function App() {
  const [screen, setScreen] = useState<"home" | "tools">("home");
  const holdToTalk = useHoldToTalk(API_URL);
  const { settings } = useSettings();
  const listening = holdToTalk.recording || holdToTalk.transcribing;
  const [apiStatus, setApiStatus] = useState("Not checked");
  const [navigationActive, setNavigationActive] = useState(false);
  const [imu, setImu] = useState<ImuSummary>({
    recording: false,
    activityLabel: null,
    totalSamples: 0,
  });
  const [fallAlert, setFallAlert] = useState<{ probability: number } | null>(null);
  const [sosActive, setSosActive] = useState(false);
  const [devDetection, setDevDetection] = useState(false);
  const [message, setMessage] = useState(
    "Welcome. Hold to chat and say begin navigation."
  );

  const handleFall = useCallback((probability: number) => {
    setFallAlert({ probability });
    setSosActive(true);
    setMessage(SOS_MESSAGE);
    speak(SOS_MESSAGE, "hazard");
    cue("hazard");
  }, []);

  const guidedRoute = useGuidedRoute({
    paused: sosActive,
    onGuidance: (event) => setMessage(event.text),
  });
  const route = guidedRoute.snapshot;

  // After arriving, hold the arrival screen briefly, then end navigation.
  const stopRoute = guidedRoute.stop;
  useEffect(() => {
    if (route.phase !== "arrived") return;
    const timer = setTimeout(() => {
      stopRoute();
      setNavigationActive(false);
    }, ARRIVED_HOLD_MS);
    return () => clearTimeout(timer);
  }, [route.phase, stopRoute]);

  // Obstacle detection: the camera runs only while its screen is showing and
  // wants it: the user view during navigation, or the dev view when tested.
  const navigating = navigationActive && !sosActive && route.phase !== "arrived";
  const obstacleDetection = useObstacleDetection({
    apiUrl: API_URL,
    active:
      (screen === "home" && navigating && settings.obstacleWarnings) ||
      (screen === "tools" && devDetection),
    verbosity: settings.verbosity,
    onAnnouncement: (announcement) => setMessage(announcement.text),
    onObstruction: handleObstruction,
  });

  const fallDetector = useFallDetector({
    apiUrl: API_URL,
    onFall: handleFall,
  });

  const startFallDetection = fallDetector.start;

  // Listen for falls and trips whenever the user view is showing.
  useEffect(() => {
    if (screen === "home" && !imu.recording) {
      void startFallDetection();
    }
  }, [screen, imu.recording, startFallDetection]);

  useEffect(() => {
    return () => {
      stopSpeaking();
    };
  }, []);

  const handleImuMessage = useCallback((text: string) => setMessage(text), []);
  const handleImuSummary = useCallback((summary: ImuSummary) => setImu(summary), []);

  async function checkBackend() {
    if (!API_URL) {
      setApiStatus("Missing API URL");
      setMessage("Configure EXPO_PUBLIC_API_URL in the mobile .env file.");
      return;
    }

    try {
      setApiStatus("Checking...");

      const response = await fetch(`${API_URL}/health`);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();
      setApiStatus(data.status === "ok" ? "Connected" : "Unexpected response");
      setMessage("Backend health check completed.");
    } catch (error) {
      setApiStatus("Unavailable");
      setMessage(
        "Cannot reach the backend. Check the IP address, Wi-Fi, and server."
      );
      console.error("Backend health check failed:", error);
    }
  }

  // Seam for future obstacle-aware rerouting. The demo route is a fixed
  // step count with no map, so there is nothing to reroute; the user is
  // told about the obstruction and decides. Object detection alone never
  // picks a direction (it cannot tell a sidewalk from a road or see stairs).
  function handleObstruction(event: ObstructionEvent) {
    const what = event.labels[0] ? ` by a ${event.labels[0]}` : "";
    console.log(`[vision] path ${event.kind}${what} (${event.blockedForS}s)`);
    if (event.kind === "persistent" && navigationActive) {
      const text = event.likelyTemporary
        ? `Path blocked${what}. It may clear; wait or step around carefully.`
        : `Path blocked${what}. Use your cane or ask for help to find a way around.`;
      setMessage(text);
      speak(text, "direction");
    }
  }

  function startNavigation() {
    setNavigationActive(true);
    // The route speaks the first direction and plays its haptic itself.
    void guidedRoute.start(`Headed to ${DEMO_DESTINATION}. `);
  }

  function stopNavigation() {
    guidedRoute.stop();
    setNavigationActive(false);
    setMessage("Navigation stopped.");
    speak("Navigation stopped.", "direction");
    cue("warning");
  }

  function activateSos() {
    setSosActive(true);
    setMessage(SOS_MESSAGE);
    speak(SOS_MESSAGE, "hazard");
    cue("hazard");
  }

  function dismissSos() {
    setSosActive(false);
    setFallAlert(null);
    const next = navigationActive
      ? `SOS cancelled. ${describeRoute(route)}`
      : "SOS cancelled.";
    setMessage(next);
    speak(next, "direction", { force: true });
    cue("confirm");
  }

  function testHaptics() {
    cue("straight");
    setMessage("Haptic feedback test completed.");
  }

  function announceStatus() {
    const text =
      navigationActive && !sosActive ? describeRoute(route) : message;
    speak(text, "direction", { force: true });
  }

  function say(text: string) {
    setMessage(text);
    speak(text, "info", { force: true });
  }

  // Hold-to-talk: recording runs while the speak button is held down.
  function handleSpeakPressIn() {
    if (holdToTalk.transcribing) return;
    stopSpeaking();
    cue("confirm");
    holdToTalk.start();
  }

  async function handleSpeakPressOut() {
    const result = await holdToTalk.stop();
    switch (result.kind) {
      case "transcript":
        console.log(`[voice] heard: "${result.text}"`);
        if (sosActive) {
          handleSosReply(result.text);
          break;
        }
        if (!result.text) {
          say("I did not hear anything. Say begin navigation to start.");
          break;
        }
        setMessage(`Heard: "${result.text}"`);
        runCommand(parseCommand(result.text));
        break;
      case "tooShort":
        say("Hold the button while you speak.");
        break;
      case "error":
        setMessage(`Voice input failed: ${result.message}`);
        break;
    }
  }

  function handleSosReply(text: string) {
    const reply = parseSosReply(text);
    console.log(`[voice] SOS reply: ${reply}`);
    switch (reply) {
      case "fine":
        dismissSos();
        break;
      case "no":
        void callEmergencyContact();
        break;
      default:
        say("Say fine if you are okay, or no if you need help.");
    }
  }

  // Opens the phone dialer for the saved contact. SOS stays active. This
  // never dials emergency services; contactTelUrl refuses numbers like 911.
  async function callEmergencyContact() {
    const contact = settings.emergencyContact;
    if (!contact) {
      say("No emergency contact is set. Add one in dev view settings.");
      return;
    }
    const url = contactTelUrl(contact.phone);
    if (!url) {
      say(
        `${contact.name}'s number cannot be called from Waypoint. ` +
          "Change it in dev view settings."
      );
      return;
    }
    say(`Calling ${contact.name}.`);
    cue("hazard");
    try {
      await Linking.openURL(url);
    } catch (error) {
      console.error("[voice] could not open dialer:", error);
      say(`Could not start a call to ${contact.name}.`);
    }
  }

  function runCommand(command: ReturnType<typeof parseCommand>) {
    switch (command) {
      case "startNavigation":
        if (sosActive) {
          say("SOS is active. Say I am okay to cancel it first.");
          break;
        }
        if (!navigationActive) startNavigation();
        else say("Navigation is already running.");
        break;
      case "stopNavigation":
        if (sosActive) {
          dismissSos();
          break;
        }
        if (navigationActive) stopNavigation();
        else say("Navigation is not running.");
        break;
      case "repeat":
        announceStatus();
        break;
      case "status":
        if (sosActive) {
          say(SOS_MESSAGE);
          break;
        }
        say(
          navigationActive
            ? `Headed to ${DEMO_DESTINATION}. ${describeRoute(route)}`
            : "Navigation is stopped."
        );
        break;
      case "settings":
        setScreen("tools");
        break;
      case "sos":
        activateSos();
        break;
      case "cancelSos":
        if (sosActive) dismissSos();
        else say("SOS is not active.");
        break;
      case "help":
        say(HELP_TEXT);
        break;
      default:
        say("Sorry, I did not understand. Say help to hear what you can say.");
    }
  }

  const userMode: UserViewMode = sosActive
    ? "sos"
    : navigationActive
      ? "navigating"
      : "idle";

  if (screen === "home") {
    return (
      <HomeScreen
        mode={userMode}
        destination={DEMO_DESTINATION}
        route={route}
        listening={listening}
        onSpeakPressIn={handleSpeakPressIn}
        onSpeakPressOut={() => {
          void handleSpeakPressOut();
        }}
        onRepeatPress={announceStatus}
        onOpenDevView={() => setScreen("tools")}
        cameraSlot={
          navigating && settings.obstacleWarnings ? (
            <ObstacleCamera detection={obstacleDetection} style={styles.homeCamera} />
          ) : null
        }
      />
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <ViewToggle
        label="User view"
        hint="Switches to the simple user view with the speak button."
        onPress={() => setScreen("home")}
      />
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={styles.eyebrow}>ACCESSIBLE MOBILITY</Text>
        <Text style={styles.title}>Waypoint</Text>
        <Text style={styles.subtitle}>
          Your low-vision navigation MVP
        </Text>

        <View
          accessible
          accessibilityRole="summary"
          style={styles.statusCard}
        >
          <Text style={styles.sectionTitle}>System status</Text>
          <Text style={styles.statusText}>
            Backend: {apiStatus}
          </Text>
          <Text style={styles.statusText}>
            Navigation: {navigationActive ? `Active (${route.phase})` : "Stopped"}
          </Text>
          {navigationActive && (
            <Text style={styles.statusText}>
              Route: leg {route.legIndex + 1}, {route.steps}
              {route.targetSteps ? `/${route.targetSteps}` : ""} steps,{" "}
              {Math.round(route.turnedDeg)}° turned
            </Text>
          )}
          <Text style={styles.statusText}>
            IMU recording:{" "}
            {imu.recording
              ? `Recording${imu.activityLabel ? ` (${imu.activityLabel})` : ""}`
              : "Idle"}
          </Text>
          <Text style={styles.statusText}>
            Samples collected: {imu.totalSamples}
          </Text>
          <Text style={styles.statusText}>
            Fall detection:{" "}
            {fallDetector.running
              ? `Running (p=${(fallDetector.probability ?? 0).toFixed(2)})`
              : "Stopped"}
          </Text>
        </View>

        {fallAlert && (
          <View
            accessible
            accessibilityRole="alert"
            accessibilityLiveRegion="assertive"
            style={styles.fallBanner}
          >
            <Text style={styles.fallBannerTitle}>FALL DETECTED</Text>
            <Text style={styles.fallBannerSubtitle}>
              Fall confidence score: {fallAlert.probability.toFixed(2)}
            </Text>
          </View>
        )}

        <Text style={styles.sectionTitle}>Fall detection</Text>
        <ActionButton
          label="Start Fall Detection"
          hint="Starts continuous fall detection model inference."
          onPress={() => {
            void fallDetector.start();
          }}
          disabled={fallDetector.running || imu.recording}
          primary
        />
        <ActionButton
          label="Stop Fall Detection"
          onPress={fallDetector.stop}
          disabled={!fallDetector.running}
        />
        <ActionButton
          label="Trigger SOS (test)"
          hint="Shows the SOS screen in the user view, as if a fall was detected."
          onPress={() => {
            activateSos();
            setScreen("home");
          }}
          disabled={sosActive}
        />
        <TrialCounters />

        <Text style={styles.sectionTitle}>Navigation</Text>
        <ActionButton
          label="Start Demo Navigation"
          hint="Walk 10 steps, turn right, walk 3 steps. Progress is tracked with the motion sensors."
          onPress={startNavigation}
          disabled={navigationActive}
          primary
        />
        <ActionButton
          label="Stop Navigation"
          onPress={stopNavigation}
          disabled={!navigationActive}
        />
        {guidedRoute.error && (
          <Text style={styles.statusText}>{guidedRoute.error}</Text>
        )}
        <ActionButton
          label="Simulate Step"
          hint="Counts one step without walking, for testing."
          onPress={guidedRoute.simulateStep}
          disabled={route.phase !== "walking"}
        />
        <ActionButton
          label="Simulate Right Turn"
          hint="Turns 90 degrees right without moving, for testing."
          onPress={() => guidedRoute.simulateTurn(90)}
          disabled={route.phase !== "turning"}
        />

        <Text style={styles.sectionTitle}>Obstacle detection</Text>
        <Text style={styles.statusText}>{obstacleDetection.statusText}</Text>
        {devDetection && (
          <ObstacleCamera
            detection={obstacleDetection}
            showBoxes
            style={styles.devCamera}
          />
        )}
        {devDetection && obstacleDetection.stats && (
          <Text style={styles.statusText}>
            {formatVisionStats(obstacleDetection)}
          </Text>
        )}
        {devDetection && obstacleDetection.lastAnnouncement && (
          <Text style={styles.statusText}>
            Last warning: {obstacleDetection.lastAnnouncement}
          </Text>
        )}
        <ActionButton
          label={devDetection ? "Stop Obstacle Detection" : "Start Obstacle Detection"}
          hint="Streams camera frames to the backend and speaks warnings about obstacles in your path."
          onPress={() => setDevDetection((on) => !on)}
          primary={!devDetection}
        />

        <Text style={styles.sectionTitle}>IMU data collection</Text>
        <ImuCollectionPanel
          apiUrl={API_URL}
          onMessage={handleImuMessage}
          onSummaryChange={handleImuSummary}
        />

        <Text style={styles.sectionTitle}>Device and backend</Text>
        <ActionButton
          label="Test Haptic Feedback"
          onPress={testHaptics}
        />
        <ActionButton
          label="Check Backend Connection"
          onPress={checkBackend}
        />
        <ActionButton
          label="Read Current Status Aloud"
          onPress={announceStatus}
        />

        <Text style={styles.sectionTitle}>Settings</Text>
        <SettingsPanel />

        <View
          accessible
          accessibilityLiveRegion="polite"
          style={styles.messageCard}
        >
          <Text style={styles.sectionTitle}>Latest update</Text>
          <Text style={styles.message}>{message}</Text>
        </View>

        <Text style={styles.disclaimer}>
          Prototype only. Demo navigation follows a fixed route (10 steps,
          turn right, 3 steps) checked with the motion sensors; there is no
          real map routing. Obstacle warnings use the camera and a backend
          object detector; they can miss things (stairs, curbs, poles) and
          never replace a cane or guide dog. Sensor recordings are experimental research data,
          saved on this device as CSV files. They are uploaded only when you
          tap Upload to Backend.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

function formatVisionStats(d: ReturnType<typeof useObstacleDetection>): string {
  const s = d.stats;
  if (!s) return "";
  const ms = (v: number | null) => (v === null ? "-" : `${Math.round(v)} ms`);
  const latest = d.latest;
  const path = latest ? `, path ${latest.path.status}` : "";
  return (
    `${s.resultsPerSecond.toFixed(1)} fps, round trip ${ms(s.roundTripMs)} ` +
    `(model ${ms(s.inferenceMs)}, server ${ms(s.serverMs)}, network ${ms(s.networkMs)})` +
    `, ${latest?.detections.length ?? 0} objects${path}`
  );
}

/** What "repeat" and "status" say while navigating. */
function describeRoute(route: RouteSnapshot): string {
  if (route.phase === "walking" && route.targetSteps > 0) {
    const left = route.targetSteps - route.steps;
    return `${route.instruction} ${left} ${left === 1 ? "step" : "steps"} to go.`;
  }
  return route.instruction;
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: "#F6F7F9",
  },
  container: {
    padding: 24,
    paddingBottom: 48,
  },
  eyebrow: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1.5,
    color: "#475569",
    marginTop: 16,
  },
  title: {
    fontSize: 36,
    fontWeight: "800",
    color: "#14213D",
    marginTop: 6,
  },
  subtitle: {
    fontSize: 16,
    color: "#475569",
    marginTop: 4,
    marginBottom: 24,
  },
  statusCard: {
    backgroundColor: "#FFFFFF",
    borderRadius: 16,
    padding: 18,
    marginBottom: 24,
    borderWidth: 1,
    borderColor: "#E2E8F0",
  },
  sectionTitle: {
    fontSize: 19,
    fontWeight: "700",
    color: "#14213D",
    marginBottom: 12,
    marginTop: 8,
  },
  statusText: {
    fontSize: 16,
    color: "#334155",
    marginTop: 6,
  },
  messageCard: {
    marginTop: 16,
    backgroundColor: "#E8F0FE",
    borderRadius: 16,
    padding: 16,
  },
  message: {
    fontSize: 16,
    lineHeight: 24,
    color: "#14213D",
  },
  disclaimer: {
    fontSize: 13,
    lineHeight: 19,
    color: "#475569",
    marginTop: 20,
  },
  homeCamera: {
    width: 150,
    height: 200,
    marginTop: 16,
  },
  devCamera: {
    width: "100%",
    aspectRatio: 3 / 4,
    marginVertical: 12,
  },
  fallBanner: {
    backgroundColor: "#FDECEC",
    borderWidth: 2,
    borderColor: "#9B1C1C",
    borderRadius: 12,
    padding: 16,
    marginBottom: 20,
  },
  fallBannerTitle: {
    fontSize: 18,
    fontWeight: "800",
    color: "#9B1C1C",
    textAlign: "center",
  },
  fallBannerSubtitle: {
    fontSize: 15,
    fontWeight: "600",
    color: "#9B1C1C",
    textAlign: "center",
    marginTop: 4,
  },
});
