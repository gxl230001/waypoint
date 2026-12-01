import React from "react";
import {
  KeyboardAvoidingView,
  Platform,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { MaterialCommunityIcons } from "@expo/vector-icons";
import { ViewToggle } from "../components/ViewToggle";
import { scaled, userTheme } from "../settings/theme";
import { useSettings } from "../settings/useSettings";
import type { Arrow } from "../route/guidance";
import { VoiceSimulator } from "../voice/VoiceSimulator";
import type { VoiceStatus } from "../voice/useVoiceInput";
import { describeDemoCall, targetLabel, type SosState } from "../sos/sosMachine";

export type UserViewMode = "idle" | "navigating" | "sos";

type HomeScreenProps = {
  mode: UserViewMode;
  destination: string;
  instruction: string;
  listening: boolean;
  onSpeakPress: () => void;
  onRepeatPress: () => void;
  onOpenDevView: () => void;
  /** Where the SOS flow is. Only read when mode is "sos". */
  sos: SosState;
  onSosOkay: () => void;
  onSosConfirm: () => void;
  onSosDismiss: () => void;
  voiceStatus: VoiceStatus;
  /** A safety problem the user needs to know about. */
  warning: string | null;
  arrow: Arrow;
  /** A short truthful note under the directions, such as "Demo directions". */
  navigationNote: string | null;
  /** Set only while the development voice test box is switched on. */
  onSimulatedPhrase?: (text: string) => void;
};

const VOICE_TEXT: Record<VoiceStatus, string> = {
  listening: "Listening for commands",
  off: "Voice is paused",
  denied: "Microphone is off. Allow it in Settings.",
  unavailable: "Voice needs the development build",
};

const BLUE = "#1B4FE0";
const RED = "#C4161C";

function useDisplay() {
  const { settings } = useSettings();
  const theme = userTheme(settings.highContrast);
  const scale = settings.textScale;
  return {
    theme,
    scale,
    panel: {
      backgroundColor: theme.panel,
      borderColor: theme.panelBorder,
      borderWidth: 2,
    },
  };
}

/**
 * User-facing screens from the Figma prototype:
 * idle chat, turn-by-turn guidance, and SOS after a sensed fall or trip.
 */
export function HomeScreen({
  mode,
  destination,
  instruction,
  listening,
  onSpeakPress,
  onRepeatPress,
  onOpenDevView,
  sos: sosState,
  onSosOkay,
  onSosConfirm,
  onSosDismiss,
  voiceStatus,
  warning,
  onSimulatedPhrase,
  arrow,
  navigationNote,
}: HomeScreenProps) {
  const sos = mode === "sos";
  const { theme } = useDisplay();
  const backgroundColor = sos ? theme.sos : theme.idle;

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor }]}>
      <StatusBar style="light" />
      {/* No way out of the SOS screen except answering it. */}
      {!sos && (
        <ViewToggle
          label="Demo view"
          hint="Switches to the demo view with the map, saved routes, settings and test tools."
          onPress={onOpenDevView}
          onDark
        />
      )}

      <KeyboardAvoidingView
        style={styles.body}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
      <Text
        accessibilityRole="header"
        style={styles.logo}
        importantForAccessibility="no"
      >
        waypoint
      </Text>

      {mode === "idle" ? (
        <IdleChat listening={listening} onSpeakPress={onSpeakPress} />
      ) : null}

      {mode === "navigating" ? (
        <NavigationView
          destination={destination}
          instruction={instruction}
          arrow={arrow}
          note={navigationNote}
          onRepeatPress={onRepeatPress}
        />
      ) : null}

      {mode === "sos" ? (
        <SosView
          state={sosState}
          listening={listening}
          onRepeatPress={onRepeatPress}
          onOkay={onSosOkay}
          onConfirm={onSosConfirm}
          onDismiss={onSosDismiss}
        />
      ) : null}

      {warning ? (
        <Text accessibilityRole="alert" accessibilityLiveRegion="assertive" style={styles.warning}>
          {warning}
        </Text>
      ) : null}
      {/* Tells the user, truthfully, whether the app can hear them. */}
      <Text style={styles.voiceStatus}>{VOICE_TEXT[voiceStatus]}</Text>
      {onSimulatedPhrase ? <VoiceSimulator onSubmit={onSimulatedPhrase} /> : null}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function IdleChat({
  listening,
  onSpeakPress,
}: {
  listening: boolean;
  onSpeakPress: () => void;
}) {
  return (
    <View style={styles.idleBody}>
      <TouchableOpacity
        style={styles.micHitArea}
        onPress={onSpeakPress}
        accessibilityRole="button"
        accessibilityLabel={listening ? "Start navigation. Listening for voice commands" : "Start navigation"}
        accessibilityHint="Starts navigation and reads out the directions."
        accessibilityState={{ busy: listening }}
        activeOpacity={0.85}
      >
        <ArcLabel text={"tap to start"} />
        <View
          style={[styles.micCircle, listening && styles.micCircleListening]}
        >
          <MicIcon />
        </View>
      </TouchableOpacity>
    </View>
  );
}

function NavigationView({
  destination,
  instruction,
  arrow,
  note,
  onRepeatPress,
}: {
  destination: string;
  instruction: string;
  arrow: Arrow;
  note: string | null;
  onRepeatPress: () => void;
}) {
  const { theme, panel, scale } = useDisplay();
  return (
    <ScrollView style={styles.body} contentContainerStyle={styles.stack}>
      <View
        accessible
        accessibilityRole="text"
        accessibilityLabel={`Headed to ${destination}`}
        style={[styles.pill, panel]}
      >
        <Text style={[styles.pillText, scaled(22, scale)]} maxFontSizeMultiplier={1.4}>Headed to: {destination}</Text>
      </View>

      <View
        style={styles.glyphArea}
        accessible
        accessibilityLabel={ARROWS[arrow].label}
      >
        <TurnGlyph arrow={arrow} />
      </View>

      <View
        accessible
        accessibilityRole="text"
        accessibilityLiveRegion="polite"
        accessibilityLabel={instruction.replace(/\n/g, ". ")}
        style={[styles.pill, panel, styles.instructionRaised]}
      >
        <Text style={[styles.instructionText, scaled(22, scale)]} maxFontSizeMultiplier={1.4}>{instruction}</Text>
      </View>

      {note ? <Text style={styles.navigationNote}>{note}</Text> : null}

      <SpeakerControl
        label="Speak"
        hint="Reads the directions again."
        onPress={onRepeatPress}
        prominent
      />
    </ScrollView>
  );
}

function SosView({
  state,
  listening,
  onRepeatPress,
  onOkay,
  onConfirm,
  onDismiss,
}: {
  state: SosState;
  listening: boolean;
  onRepeatPress: () => void;
  onOkay: () => void;
  onConfirm: () => void;
  onDismiss: () => void;
}) {
  const counting = state.phase === "countdown" || state.phase === "confirm";
  const { theme, panel, scale } = useDisplay();
  const headline =
    state.phase === "countdown"
      ? `Calling ${targetLabel(state.target)} in ${state.secondsLeft}`
      : state.phase === "confirm"
        ? `Do you need help?\nCalling in ${state.secondsLeft}`
        : state.phase === "called"
          ? describeDemoCall(state.target)
          : "SOS\nPlease Respond";

  return (
    <ScrollView
      style={styles.body}
      contentContainerStyle={styles.stack}
      // Keeps VoiceOver on the SOS controls while the alert is open.
      accessibilityViewIsModal
    >
      <View style={styles.glyphArea}>
        <TouchableOpacity
          accessible
          accessibilityRole="button"
          accessibilityLabel="SOS alert"
          accessibilityHint="Reads the alert again."
          onPress={onRepeatPress}
          activeOpacity={0.9}
          style={[styles.sosBadge, { backgroundColor: theme.sosBadge }]}
        >
          <Text style={styles.sosBadgeText} maxFontSizeMultiplier={1}>
            SOS
          </Text>
        </TouchableOpacity>
      </View>

      <View accessible accessibilityRole="text" style={[styles.pill, panel]}>
        {state.phase === "called" ? (
          <Text style={styles.demoBadge}>DEMO ONLY</Text>
        ) : null}
        <Text style={[styles.instructionText, scaled(22, scale)]} maxFontSizeMultiplier={1.4}>{headline}</Text>
      </View>

      {state.phase === "confirm" ? (
        <SosButton
          label="Yes, call now"
          hint="Calls for help right away. Demo only, no real call is placed."
          onPress={onConfirm}
        />
      ) : null}
      {counting ? (
        <SosButton
          label="I'm OK"
          hint="Cancels the emergency call. You can also say I am okay."
          onPress={onOkay}
          primary
        />
      ) : null}
      {state.phase === "called" ? (
        <SosButton label="Done" hint="Returns to the main screen." onPress={onDismiss} primary />
      ) : null}

      <Text style={styles.sosListening} accessibilityElementsHidden>
        {listening && counting ? "Listening: say I'm okay" : ""}
      </Text>
    </ScrollView>
  );
}

function SosButton({
  label,
  hint,
  onPress,
  primary = false,
}: {
  label: string;
  hint: string;
  onPress: () => void;
  primary?: boolean;
}) {
  const { scale } = useDisplay();
  return (
    <TouchableOpacity
      style={[styles.sosButton, primary && styles.sosButtonPrimary]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      activeOpacity={0.8}
    >
      <Text style={[
          styles.sosButtonText,
          primary && styles.sosButtonTextPrimary,
          scaled(26, scale),
        ]}>
        {label}
      </Text>
    </TouchableOpacity>
  );
}

function SpeakerControl({
  label,
  hint,
  onPress,
  busy = false,
  prominent = false,
}: {
  label: string;
  hint: string;
  onPress: () => void;
  busy?: boolean;
  /** Larger icon and label, for the main action on the navigation screen. */
  prominent?: boolean;
}) {
  const { scale } = useDisplay();
  return (
    <TouchableOpacity
      style={styles.speakerWrap}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={busy ? "Listening" : label}
      accessibilityHint={hint}
      accessibilityState={{ busy }}
      activeOpacity={0.75}
    >
      <View style={prominent && styles.speakerIconProminent}>
        <SpeakerIcon />
      </View>
      <Text
        style={[
          styles.speakerLabel,
          prominent && styles.speakerLabelProminent,
          scaled(prominent ? 30 : 22, scale),
        ]}
      >
        {busy ? "Listening..." : label}
      </Text>
    </TouchableOpacity>
  );
}

function ArcLabel({ text }: { text: string }) {
  const letters = Array.from(text);
  const start = -62;
  const end = 62;
  const step = letters.length > 1 ? (end - start) / (letters.length - 1) : 0;
  const radius = 132;

  return (
    <View pointerEvents="none" style={styles.arcWrap}>
      {letters.map((letter, index) => {
        const angle = start + index * step;
        const rad = (angle * Math.PI) / 180;
        return (
          <Text
            key={`${letter}-${index}`}
            style={[
              styles.arcLetter,
              {
                transform: [
                  { translateX: Math.sin(rad) * radius },
                  { translateY: -Math.cos(rad) * radius },
                  { rotate: `${angle}deg` },
                ],
              },
            ]}
          >
            {letter}
          </Text>
        );
      })}
    </View>
  );
}

function MicIcon() {
  return (
    <View style={styles.micIcon}>
      <View style={styles.micCapsule} />
      <View style={styles.micYoke} />
      <View style={styles.micStem} />
      <View style={styles.micBase} />
    </View>
  );
}

function SpeakerIcon() {
  return (
    <View style={styles.speakerIcon}>
      <View style={styles.speakerBody} />
      <View style={styles.speakerHorn} />
      <View style={[styles.speakerWave, styles.speakerWaveInner]} />
      <View style={[styles.speakerWave, styles.speakerWaveOuter]} />
    </View>
  );
}

const ARROWS = {
  left: { icon: "arrow-left-top-bold", label: "Turn left", shift: -24 },
  right: { icon: "arrow-right-top-bold", label: "Turn right", shift: 24 },
  straight: { icon: "arrow-up-bold", label: "Walk straight", shift: 0 },
  around: { icon: "arrow-u-down-left-bold", label: "Turn around", shift: 0 },
  arrived: { icon: "map-marker-check", label: "Arrived", shift: 0 },
} as const;

function TurnGlyph({ arrow }: { arrow: Arrow }) {
  const { icon, shift } = ARROWS[arrow];
  return (
    <View style={styles.turnGlyph}>
      <MaterialCommunityIcons
        name={icon}
        size={176}
        color="#FFFFFF"
        style={{ transform: [{ translateX: shift }] }}
      />
      {arrow === "left" ? <View style={styles.turnDot} /> : null}
    </View>
  );
}

const logoFont = Platform.select({
  ios: "Georgia",
  android: "serif",
  default: "serif",
});

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
  },
  body: {
    flex: 1,
  },
  warning: {
    marginHorizontal: 16,
    padding: 10,
    borderRadius: 10,
    overflow: "hidden",
    backgroundColor: "#FDE68A",
    color: "#14213D",
    fontSize: 16,
    fontWeight: "800",
    textAlign: "center",
  },
  voiceStatus: {
    color: "#FFFFFF",
    fontSize: 15,
    fontWeight: "600",
    textAlign: "center",
    paddingVertical: 6,
  },
  logo: {
    marginTop: 8,
    textAlign: "center",
    color: "#FFFFFF",
    fontSize: 42,
    fontFamily: logoFont,
    fontStyle: "italic",
    fontWeight: "700",
  },
  idleBody: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  micHitArea: {
    width: 280,
    height: 280,
    alignItems: "center",
    justifyContent: "center",
  },
  micCircle: {
    width: 196,
    height: 196,
    borderRadius: 98,
    backgroundColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  micCircleListening: {
    backgroundColor: "#E8F0FF",
  },
  arcWrap: {
    position: "absolute",
    width: 1,
    height: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  arcLetter: {
    position: "absolute",
    width: 18,
    textAlign: "center",
    color: "#FFFFFF",
    fontSize: 22,
    fontFamily: logoFont,
    fontStyle: "italic",
    fontWeight: "600",
  },
  stack: {
    flexGrow: 1,
    paddingHorizontal: 28,
    paddingBottom: 24,
    alignItems: "center",
  },
  pill: {
    marginTop: 20,
    width: "100%",
    borderRadius: 18,
    paddingVertical: 14,
    paddingHorizontal: 18,
  },
  pillText: {
    color: "#FFFFFF",
    fontSize: 22,
    fontWeight: "700",
    textAlign: "center",
  },
  instructionText: {
    color: "#FFFFFF",
    fontSize: 22,
    fontWeight: "700",
    textAlign: "center",
    lineHeight: 30,
  },
  glyphArea: {
    flex: 1,
    minHeight: 190,
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  sosBadge: {
    width: "100%",
    height: 176,
    borderRadius: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  sosBadgeText: {
    color: "#FFFFFF",
    fontSize: 92,
    fontWeight: "800",
    letterSpacing: 2,
  },
  demoBadge: {
    alignSelf: "center",
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 1.5,
    color: "#14213D",
    backgroundColor: "#FDE68A",
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 6,
    marginBottom: 8,
    overflow: "hidden",
  },
  sosButton: {
    marginTop: 14,
    width: "100%",
    minHeight: 72,
    borderRadius: 18,
    borderWidth: 3,
    borderColor: "#FFFFFF",
    alignItems: "center",
    justifyContent: "center",
  },
  sosButtonPrimary: {
    backgroundColor: "#FFFFFF",
  },
  sosButtonText: {
    color: "#FFFFFF",
    fontSize: 26,
    fontWeight: "800",
  },
  sosButtonTextPrimary: {
    color: RED,
  },
  sosListening: {
    marginTop: 12,
    color: "#FEE2E2",
    fontSize: 16,
    minHeight: 22,
  },
  speakerWrap: {
    marginTop: "auto",
    alignItems: "center",
    paddingVertical: 12,
    minHeight: 120,
    justifyContent: "flex-end",
  },
  speakerLabelProminent: {
    marginTop: 18,
    fontSize: 30,
    fontWeight: "800",
  },
  speakerIconProminent: {
    transform: [{ scale: 1.3 }],
  },
  speakerLabel: {
    marginTop: 10,
    color: "#FFFFFF",
    fontSize: 22,
    fontWeight: "700",
  },
  micIcon: {
    width: 64,
    height: 92,
    alignItems: "center",
  },
  micCapsule: {
    width: 34,
    height: 52,
    borderRadius: 17,
    backgroundColor: BLUE,
  },
  micYoke: {
    position: "absolute",
    top: 18,
    width: 54,
    height: 42,
    borderBottomLeftRadius: 27,
    borderBottomRightRadius: 27,
    borderWidth: 6,
    borderTopWidth: 0,
    borderColor: BLUE,
  },
  micStem: {
    marginTop: 14,
    width: 6,
    height: 16,
    backgroundColor: BLUE,
    borderRadius: 3,
  },
  micBase: {
    width: 28,
    height: 6,
    backgroundColor: BLUE,
    borderRadius: 3,
  },
  speakerIcon: {
    width: 92,
    height: 72,
    justifyContent: "center",
  },
  speakerBody: {
    position: "absolute",
    left: 0,
    top: 22,
    width: 18,
    height: 28,
    backgroundColor: "#FFFFFF",
    borderRadius: 4,
  },
  speakerHorn: {
    position: "absolute",
    left: 14,
    top: 8,
    width: 0,
    height: 0,
    borderTopWidth: 28,
    borderBottomWidth: 28,
    borderLeftWidth: 28,
    borderTopColor: "transparent",
    borderBottomColor: "transparent",
    borderLeftColor: "#FFFFFF",
  },
  speakerWave: {
    position: "absolute",
    borderColor: "#FFFFFF",
    borderTopWidth: 5,
    borderRightWidth: 5,
    borderBottomWidth: 5,
    borderLeftWidth: 0,
    borderRadius: 40,
  },
  speakerWaveInner: {
    left: 44,
    top: 18,
    width: 22,
    height: 36,
  },
  speakerWaveOuter: {
    left: 56,
    top: 8,
    width: 32,
    height: 56,
  },
  turnGlyph: {
    width: 230,
    height: 190,
    alignItems: "center",
    justifyContent: "center",
  },
  navigationNote: {
    color: "#FFFFFF",
    fontSize: 15,
    textAlign: "center",
    marginBottom: 8,
  },
  instructionRaised: {
    marginBottom: 12,
  },
  turnDot: {
    position: "absolute",
    right: 6,
    top: 74,
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: "#FFFFFF",
  },
});
