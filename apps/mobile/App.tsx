import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { ActionButton } from "./src/components/ActionButton";
import { ViewToggle } from "./src/components/ViewToggle";
import { TrialCounters } from "./src/fall/TrialCounters";
import {
  FALL_CONSECUTIVE_WINDOWS,
  FALL_PROBABILITY,
  useFallDetector,
} from "./src/fall/useFallDetector";
import {
  ImuCollectionPanel,
  type ImuSummary,
} from "./src/imu/ImuCollectionPanel";
import type { SosReason } from "./src/sos/sosMachine";
import { useSos } from "./src/sos/useSos";
import { SettingsPanel } from "./src/settings/SettingsPanel";
import { RoutePanel } from "./src/route/RoutePanel";
import { RouteMap } from "./src/route/RouteMap";
import { guidanceView } from "./src/route/guidance";
import { useRouteGuidance } from "./src/route/useRouteGuidance";
import type { Route } from "./src/route/types";
import { getSettings } from "./src/settings/settingsStore";
import { applySettings } from "./src/settings/applySettings";
import { scaled } from "./src/settings/theme";
import { useSettings } from "./src/settings/useSettings";

import { HomeScreen, type UserViewMode } from "./src/screens/HomeScreen";
import { HELP_TEXT, parseCommand } from "./src/voice/commands";
import { useVoiceInput } from "./src/voice/useVoiceInput";
import {
  IDLE_ECHO_WINDOW_MS,
  isLongPrompt,
  routeTranscript,
  SOS_ECHO_WINDOW_MS,
} from "./src/voice/voiceRouter";
import { cue } from "./src/services/haptics";
import {
  isSpeaking,
  isSpeakingOrJustSpoke,
  recentSpeech,
  setSpeechFinishedListener,
  speak,
  stopSpeaking,
} from "./src/services/speech";

const API_URL = process.env.EXPO_PUBLIC_API_URL;

const DEMO_DESTINATION = "JO 4.102";
const DEMO_INSTRUCTION = "Keep walking 40 steps\nTurn left in 2 minutes";

export default function App() {
  const [screen, setScreen] = useState<"home" | "tools">("home");
  const [voiceSimulator, setVoiceSimulator] = useState(false);
  const [apiStatus, setApiStatus] = useState("Not checked");
  const [navigationActive, setNavigationActive] = useState(false);
  const [imu, setImu] = useState<ImuSummary>({
    recording: false,
    activityLabel: null,
    totalSamples: 0,
  });
  const [fallAlert, setFallAlert] = useState<{ probability: number } | null>(null);
  const [message, setMessage] = useState(
    "Welcome. Tap the button or say start navigation."
  );

  /** The saved route to follow. With none chosen, navigation is a fixed demo. */
  const [selectedRoute, setSelectedRoute] = useState<Route | null>(null);
  const [viewedRoute, setViewedRoute] = useState<Route | null>(null);
  const sosActiveRef = useRef(false);

  const guidance = useRouteGuidance((cues) => {
    // The SOS prompt must not be talked over; the screen still updates.
    if (sosActiveRef.current) return;
    const text = cues.map((c) => c.text).join(" ");
    setMessage(text);
    speak(text, "direction");
    const haptic = [...cues].reverse().find((c) => c.haptic)?.haptic;
    if (haptic) cue(haptic);
  });
  const routeView = guidance.state ? guidanceView(guidance.state) : null;
  const destination = guidance.state?.route.name ?? DEMO_DESTINATION;
  const instruction = routeView?.instruction ?? DEMO_INSTRUCTION;
  const directions = `Headed to ${destination}. ${instruction.replace(/\n/g, ". ")}`;

  const sosTriggerRef = useRef<(reason?: SosReason) => void>(() => {});

  const screenRef = useRef(screen);
  screenRef.current = screen;

  // SOS only exists in the user view. A fall seen while the dev tools are open
  // is a test, so it must not start the countdown.
  const handleFall = useCallback((probability: number) => {
    if (screenRef.current !== "home") return;
    setFallAlert({ probability });
    sosTriggerRef.current("fall");
  }, []);

  const sos = useSos({
    speak: (text) => {
      speak(text, "hazard", { force: true });
    },
    haptic: (kind) => {
      cue(kind === "tick" ? "straight" : kind === "warning" ? "hazard" : "confirm");
    },
    getContact: () => getSettings().emergencyContact,
    isSpeaking,
  });
  sosTriggerRef.current = sos.trigger;

  const sosActive = sos.state.phase !== "idle";
  sosActiveRef.current = sosActive;

  // When the SOS flow ends (cancelled, or "Done" after the demo call), go back
  // to the normal user screen (idle, or navigation if it was running).
  const sosWasActive = useRef(false);
  useEffect(() => {
    if (sosActive) {
      sosWasActive.current = true;
      return;
    }
    if (!sosWasActive.current) return;
    sosWasActive.current = false;
    setFallAlert(null);
    setMessage(navigationActive ? directions : "Back to the main screen.");
  }, [sosActive, navigationActive, directions]);

  // The microphone stays open for the whole app. Phrases are routed by
  // runVoiceAction, which always sees the latest state through this ref.
  const lastSosVoiceAt = useRef(0);
  const voiceHandlerRef = useRef<(text: string, isFinal: boolean) => void>(() => {});
  const voice = useVoiceInput((text, isFinal) => voiceHandlerRef.current(text, isFinal));
  const listening = voice.status === "listening";
  const handleTranscript = (text: string, isFinal: boolean, typed: boolean) => {
    // Typed test phrases cannot be an echo of the speaker.
    const action = routeTranscript(text, isFinal, {
      sosPhase: sos.state.phase,
      assistantSpeaking: !typed && isSpeakingOrJustSpoke(),
      echoTexts: typed
        ? []
        : recentSpeech(sosActive ? SOS_ECHO_WINDOW_MS : IDLE_ECHO_WINDOW_MS),
    });
    if (action === null) return;

    if (action.type === "sosReply") {
      // One utterance produces several partial results. Act once.
      const now = Date.now();
      if (now - lastSosVoiceAt.current < 1500) return;
      lastSosVoiceAt.current = now;
      voice.reset(); // this phrase is used up
      if (action.reply === "confirm") sos.confirm();
      else if (action.reply === "cancel") sos.cancel();
      else sos.dismiss();
      return;
    }
    runCommand(action.command);
  };
  voiceHandlerRef.current = (text, isFinal) => handleTranscript(text, isFinal, false);

  // Once an SOS prompt ends, listen with a clean slate so the prompt's own
  // words cannot be mixed into the user's answer. Countdown numbers are skipped
  // so a restart never cuts off someone who is already replying.
  const resetVoice = voice.reset;
  useEffect(() => {
    setSpeechFinishedListener((text) => {
      if (sosActiveRef.current && isLongPrompt(text)) resetVoice();
    });
    return () => setSpeechFinishedListener(() => {});
  }, [resetVoice]);

  const fallDetector = useFallDetector({
    apiUrl: API_URL,
    onFall: handleFall,
  });

  const startFallDetection = fallDetector.start;
  const fallProblem = fallDetector.lastError !== null;

  // Someone relying on fall detection must hear when it stops working.
  useEffect(() => {
    if (fallProblem && screenRef.current === "home" && !sosActiveRef.current) {
      speak("Warning. Fall detection is not working.", "direction");
      cue("warning");
    }
  }, [fallProblem]);

  // Listen for falls and trips whenever the user view is showing.
  useEffect(() => {
    if (screen === "home" && !imu.recording) {
      void startFallDetection();
    }
  }, [screen, imu.recording, startFallDetection]);

  useEffect(() => applySettings(), []);
  const { settings } = useSettings();
  const bodyText = scaled(16, settings.textScale);

  useEffect(() => {
    return () => {
      stopSpeaking();
    };
  }, []);

  const handleImuMessage = useCallback((text: string) => setMessage(text), []);
  const handleImuSummary = useCallback((summary: ImuSummary) => setImu(summary), []);

  // The demo view shows the connection state without needing a button press.
  useEffect(() => {
    if (screen === "tools") void checkBackend({ quiet: true });
  }, [screen]);

  /** `quiet` updates only the status line, leaving the latest message alone. */
  async function checkBackend({ quiet = false } = {}) {
    const report = (text: string) => {
      if (!quiet) setMessage(text);
    };

    if (!API_URL) {
      setApiStatus("Missing API URL");
      report("Configure EXPO_PUBLIC_API_URL in the mobile .env file.");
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
      report("Backend health check completed.");
    } catch (error) {
      setApiStatus("Unavailable");
      report("Cannot reach the backend. Check the IP address, Wi-Fi, and server.");
      console.warn("Backend health check failed:", error);
    }
  }

  function startNavigation() {
    setNavigationActive(true);
    // A saved route speaks its own first instruction.
    if (selectedRoute && guidance.start(selectedRoute)) return;
    const spoken = `Demo directions. Headed to ${DEMO_DESTINATION}. ${DEMO_INSTRUCTION.replace(/\n/g, ". ")}`;
    setMessage(spoken);
    speak(spoken, "direction");
    cue("confirm");
  }

  function repeatDirections() {
    speak(directions, "direction", { force: true });
  }

  function stopNavigation() {
    guidance.stop();
    setNavigationActive(false);
    setMessage("Navigation stopped.");
    speak("Navigation stopped.", "direction");
    cue("warning");
  }

  function testHaptics() {
    cue("straight");
    setMessage("Haptic feedback test completed.");
  }

  function announceStatus() {
    speak(message, "direction", { force: true });
  }

  function say(text: string) {
    setMessage(text);
    speak(text, "info", { force: true });
  }

  // The big button does not take voice input (the microphone is always on). It
  // starts navigation and reads the details, or repeats them if already running.
  function handleSpeakPress() {
    cue("confirm");
    if (sosActive) return;
    if (navigationActive) repeatDirections();
    else startNavigation();
  }

  // Only called while SOS is idle: during SOS the router accepts SOS replies only.
  function runCommand(command: Exclude<ReturnType<typeof parseCommand>, "unknown">) {
    switch (command) {
      case "startNavigation":
        if (!navigationActive) startNavigation();
        else say("Navigation is already running.");
        break;
      case "stopNavigation":
        if (navigationActive) stopNavigation();
        else say("Navigation is not running.");
        break;
      case "repeat":
        if (navigationActive) repeatDirections();
        else announceStatus();
        break;
      case "status":
        say(navigationActive ? directions : "Navigation is stopped.");
        break;
      case "settings":
        setScreen("tools");
        say("Opening the demo view. Say user view to return.");
        break;
      case "userView":
        setScreen("home");
        say("Back to the main screen.");
        break;
      case "sos":
        if (screen === "home") sos.trigger("voice");
        else say("SOS is only available in the user view. Say user view to go back.");
        break;
      case "cancelSos":
        say("SOS is not active.");
        break;
      case "help":
        say(HELP_TEXT);
        break;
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
        destination={destination}
        instruction={instruction}
        arrow={routeView?.arrow ?? "left"}
        navigationNote={
          guidance.state ? guidance.sensorProblem : "Demo directions, not a real route"
        }
        listening={listening}
        onSpeakPress={handleSpeakPress}
        onRepeatPress={navigationActive ? repeatDirections : announceStatus}
        onOpenDevView={() => setScreen("tools")}
        sos={sos.state}
        onSosOkay={sos.cancel}
        onSosConfirm={sos.confirm}
        onSosDismiss={sos.dismiss}
        voiceStatus={voice.status}
        warning={
          fallProblem ? "Fall detection is not working. Check the connection." : null
        }
        onSimulatedPhrase={
          __DEV__ && voiceSimulator
            ? (text) => handleTranscript(text, true, true)
            : undefined
        }
      />
    );
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <ViewToggle
        label="User view"
        hint="Switches to the user view that listens for voice commands."
        onPress={() => setScreen("home")}
      />
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={styles.eyebrow}>ACCESSIBLE MOBILITY</Text>
        <Text style={styles.title}>Waypoint</Text>
        <Text style={styles.subtitle}>
          Demo view: everything behind the user view
        </Text>

        <View
          accessible
          accessibilityRole="summary"
          style={styles.statusCard}
        >
          <Text style={styles.sectionTitle}>System status</Text>
          <Text style={[styles.statusText, bodyText]}>
            Backend: {apiStatus}
          </Text>
          <Text style={[styles.statusText, bodyText]}>
            Navigation:{" "}
            {!navigationActive ? "Stopped" : guidance.state ? "Following saved route" : "Demo directions"}
          </Text>
          <Text style={[styles.statusText, bodyText]}>
            Microphone: {voice.status}
          </Text>
          <Text style={[styles.statusText, bodyText]}>
            SOS: {sos.state.phase === "idle" ? "Not active" : sos.state.phase}
          </Text>
          <Text style={[styles.statusText, bodyText]}>
            Emergency contact: {settings.emergencyContact?.name ?? "none (demo 911)"}
          </Text>
          <Text style={[styles.statusText, bodyText]}>
            IMU recording:{" "}
            {imu.recording
              ? `Recording${imu.activityLabel ? ` (${imu.activityLabel})` : ""}`
              : "Idle"}
          </Text>
          <Text style={[styles.statusText, bodyText]}>
            Samples collected: {imu.totalSamples}
          </Text>
          <Text style={[styles.statusText, bodyText]}>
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

        <View
          accessible
          accessibilityLiveRegion="polite"
          style={styles.messageCard}
        >
          <Text style={styles.sectionTitle}>Latest update</Text>
          <Text style={[styles.message, bodyText]}>{message}</Text>
        </View>

        <Text style={styles.sectionTitle}>Map</Text>
        <RouteMap
          route={guidance.state?.route ?? viewedRoute ?? selectedRoute}
          progress={guidance.state}
        />

        <Text style={styles.sectionTitle}>Navigation</Text>
        <Text style={[styles.statusText, bodyText]}>
          Route to follow: {selectedRoute?.name ?? "none (fixed demo directions)"}
        </Text>
        <ActionButton
          label="Start Navigation"
          hint="Follows the chosen saved route, or reads fixed demo directions if none is chosen."
          onPress={startNavigation}
          disabled={navigationActive}
          primary
        />
        <ActionButton
          label="Stop Navigation"
          onPress={stopNavigation}
          disabled={!navigationActive}
        />
        {routeView && (
          <>
            <Text style={[styles.statusText, bodyText]}>
              {routeView.instruction.replace(/\n/g, ". ")}
              {guidance.sensorProblem ? `. ${guidance.sensorProblem}` : ""}
            </Text>
            <ActionButton
              label="Simulate 5 Steps"
              hint="Advances route guidance without walking, for demonstrations."
              onPress={() => guidance.walk(5)}
              disabled={routeView.arrow === "arrived"}
            />
          </>
        )}

        <Text style={styles.sectionTitle}>Saved routes</Text>
        <RoutePanel
          onMessage={handleImuMessage}
          activeRouteId={selectedRoute?.id ?? null}
          onUseRoute={setSelectedRoute}
          onViewRoute={setViewedRoute}
        />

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
        <TrialCounters />
        <Text style={[styles.statusText, bodyText, styles.helpText]}>
          SOS needs a score of {FALL_PROBABILITY} or higher {FALL_CONSECUTIVE_WINDOWS} times
          in a row. It only starts from the user view.
          {fallDetector.lastError ? ` Problem: ${fallDetector.lastError}.` : ""}
          {"\n"}Recent scores of 0.5 or higher:{" "}
          {fallDetector.recentHighScores.length === 0
            ? "none yet"
            : fallDetector.recentHighScores
                .map(
                  (s) =>
                    `${s.probability.toFixed(2)} at ${new Date(s.atMs).toLocaleTimeString()}`
                )
                .join(", ")}
        </Text>

        <Text style={styles.sectionTitle}>Voice</Text>
        <Text style={[styles.statusText, bodyText, styles.helpText]}>{HELP_TEXT}</Text>
        {__DEV__ && (
          <ActionButton
            label={voiceSimulator ? "Hide Voice Test Box" : "Show Voice Test Box"}
            hint="Adds a text box to the user view for testing voice commands without a microphone."
            onPress={() => setVoiceSimulator((on) => !on)}
          />
        )}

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
          onPress={() => {
            void checkBackend();
          }}
        />
        <ActionButton
          label="Read Current Status Aloud"
          onPress={announceStatus}
        />

        <Text style={styles.sectionTitle}>Settings</Text>
        <SettingsPanel />

        <Text style={styles.disclaimer}>
          Prototype only. Route guidance replays recorded steps and compass
          headings. It does not know your true position and cannot detect
          obstacles. SOS never places a call. Sensor recordings are saved on
          this device and uploaded only when you tap Upload to Backend.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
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
  helpText: {
    marginTop: 0,
    marginBottom: 12,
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
