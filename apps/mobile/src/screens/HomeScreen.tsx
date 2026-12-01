import React from "react";
import {
  Platform,
  SafeAreaView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { ViewToggle } from "../components/ViewToggle";
import type { RouteSnapshot } from "../navigation/guidedRoute";

export type UserViewMode = "idle" | "navigating" | "sos";

type HomeScreenProps = {
  mode: UserViewMode;
  destination: string;
  route: RouteSnapshot;
  listening: boolean;
  onSpeakPressIn: () => void;
  onSpeakPressOut: () => void;
  onRepeatPress: () => void;
  onOpenDevView: () => void;
  /** Camera preview for obstacle detection, shown while navigating. */
  cameraSlot?: React.ReactNode;
};

const BLUE = "#1B4FE0";
const RED = "#C4161C";
const SOS_BADGE = "#E31B23";
const PILL_FILL = "rgba(255, 255, 255, 0.28)";

/**
 * User-facing screens from the Figma prototype:
 * idle chat, turn-by-turn guidance, and SOS after a sensed fall or trip.
 */
export function HomeScreen({
  mode,
  destination,
  route,
  listening,
  onSpeakPressIn,
  onSpeakPressOut,
  onRepeatPress,
  onOpenDevView,
  cameraSlot,
}: HomeScreenProps) {
  const sos = mode === "sos";
  const backgroundColor = sos ? RED : BLUE;

  return (
    <SafeAreaView style={[styles.safeArea, { backgroundColor }]}>
      <StatusBar style="light" />
      <ViewToggle
        label="Dev view"
        hint="Switches to the developer view with settings, sensors and test tools."
        onPress={onOpenDevView}
        onDark
      />

      <Text
        accessibilityRole="header"
        style={styles.logo}
        importantForAccessibility="no"
      >
        waypoint
      </Text>

      {mode === "idle" ? (
        <IdleChat
          listening={listening}
          onSpeakPressIn={onSpeakPressIn}
          onSpeakPressOut={onSpeakPressOut}
        />
      ) : null}

      {mode === "navigating" ? (
        <NavigationView
          destination={destination}
          route={route}
          onRepeatPress={onRepeatPress}
          cameraSlot={cameraSlot}
        />
      ) : null}

      {mode === "sos" ? (
        <SosView
          listening={listening}
          onSpeakPressIn={onSpeakPressIn}
          onSpeakPressOut={onSpeakPressOut}
          onRepeatPress={onRepeatPress}
        />
      ) : null}
    </SafeAreaView>
  );
}

type HoldHandlers = {
  onSpeakPressIn: () => void;
  onSpeakPressOut: () => void;
};

function IdleChat({
  listening,
  onSpeakPressIn,
  onSpeakPressOut,
}: { listening: boolean } & HoldHandlers) {
  return (
    <View style={styles.idleBody}>
      <TouchableOpacity
        style={styles.micHitArea}
        onPressIn={onSpeakPressIn}
        onPressOut={onSpeakPressOut}
        accessibilityRole="button"
        accessibilityLabel={listening ? "Listening" : "Hold to chat"}
        accessibilityHint="Hold while you say a command, such as begin navigation, stop, repeat, or help me. Release when done."
        accessibilityState={{ busy: listening }}
        activeOpacity={0.85}
      >
        <ArcLabel text={listening ? "listening..." : "hold to chat"} />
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
  route,
  onRepeatPress,
  cameraSlot,
}: {
  destination: string;
  route: RouteSnapshot;
  onRepeatPress: () => void;
  cameraSlot?: React.ReactNode;
}) {
  const instruction = route.instruction;
  return (
    <View style={styles.stack}>
      <View
        accessible
        accessibilityRole="text"
        accessibilityLabel={`Headed to ${destination}`}
        style={styles.pill}
      >
        <Text style={styles.pillText}>Headed to: {destination}</Text>
      </View>

      {cameraSlot}

      <View style={styles.glyphArea}>
        {route.phase === "turning" ? (
          <View accessible accessibilityLabel={instruction}>
            <TurnGlyph
              direction={/\bleft\b/i.test(instruction) ? "left" : "right"}
            />
          </View>
        ) : route.phase === "arrived" ? (
          <Text
            accessibilityRole="text"
            style={styles.bigStatus}
          >
            Arrived
          </Text>
        ) : (
          <View
            accessible
            accessibilityLabel={`${route.steps} of ${route.targetSteps} steps`}
            style={styles.stepCounter}
          >
            <Text style={styles.stepCount}>
              {route.steps}
              <Text style={styles.stepTarget}>/{route.targetSteps}</Text>
            </Text>
            <Text style={styles.stepLabel}>steps</Text>
          </View>
        )}
      </View>

      <View
        accessible
        accessibilityRole="text"
        accessibilityLiveRegion="polite"
        accessibilityLabel={instruction}
        style={styles.pill}
      >
        <Text style={styles.instructionText}>{instruction}</Text>
      </View>

      <SpeakerControl
        label="Repeat"
        hint="Double tap to hear the last instruction again."
        onPress={onRepeatPress}
      />
    </View>
  );
}

function SosView({
  listening,
  onSpeakPressIn,
  onSpeakPressOut,
  onRepeatPress,
}: {
  listening: boolean;
  onRepeatPress: () => void;
} & HoldHandlers) {
  return (
    <View style={styles.stack}>
      <View style={styles.glyphArea}>
        <TouchableOpacity
          accessible
          accessibilityRole="alert"
          accessibilityLiveRegion="assertive"
          accessibilityLabel="SOS. Fall or trip detected. Double tap to hear the alert again."
          onPress={onRepeatPress}
          activeOpacity={0.9}
          style={styles.sosBadge}
        >
          <Text style={styles.sosBadgeText}>SOS</Text>
        </TouchableOpacity>
      </View>

      <View
        accessible
        accessibilityRole="text"
        style={styles.pill}
      >
        <Text style={styles.instructionText}>
          {listening ? "Listening..." : "SOS\nPlease Respond"}
        </Text>
      </View>

      <SpeakerControl
        label="Hold to speak"
        hint="Hold while you speak a response, such as I am fine. Release when done."
        onPressIn={onSpeakPressIn}
        onPressOut={onSpeakPressOut}
        busy={listening}
      />
    </View>
  );
}

function SpeakerControl({
  label,
  hint,
  onPress,
  onPressIn,
  onPressOut,
  busy = false,
}: {
  label: string;
  hint: string;
  onPress?: () => void;
  onPressIn?: () => void;
  onPressOut?: () => void;
  busy?: boolean;
}) {
  return (
    <TouchableOpacity
      style={styles.speakerWrap}
      onPress={onPress}
      onPressIn={onPressIn}
      onPressOut={onPressOut}
      accessibilityRole="button"
      accessibilityLabel={busy ? "Listening" : label}
      accessibilityHint={hint}
      accessibilityState={{ busy }}
      activeOpacity={0.75}
    >
      <SpeakerIcon />
      <Text style={styles.speakerLabel}>{busy ? "Listening..." : label}</Text>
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

/**
 * A road-sign style turn arrow: a stem going up, a rounded corner, then a
 * short bar ending in an arrowhead. Drawn for a right turn and mirrored for
 * a left one.
 */
function TurnGlyph({ direction }: { direction: "left" | "right" }) {
  return (
    <View
      style={[
        styles.turnGlyph,
        direction === "left" && { transform: [{ scaleX: -1 }] },
      ]}
    >
      <View style={styles.turnStem} />
      <View style={styles.turnCorner} />
      <View style={styles.turnBar} />
      <View style={styles.turnHead} />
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
    flex: 1,
    paddingHorizontal: 28,
    paddingBottom: 24,
    alignItems: "center",
  },
  pill: {
    marginTop: 20,
    width: "100%",
    backgroundColor: PILL_FILL,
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
  stepCounter: {
    alignItems: "center",
  },
  stepCount: {
    color: "#FFFFFF",
    fontSize: 120,
    fontWeight: "800",
  },
  stepTarget: {
    fontSize: 56,
    fontWeight: "700",
    color: "rgba(255, 255, 255, 0.75)",
  },
  stepLabel: {
    color: "#FFFFFF",
    fontSize: 26,
    fontWeight: "700",
    marginTop: -8,
  },
  bigStatus: {
    color: "#FFFFFF",
    fontSize: 64,
    fontWeight: "800",
  },
  glyphArea: {
    flex: 1,
    width: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  sosBadge: {
    width: "100%",
    height: 176,
    backgroundColor: SOS_BADGE,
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
  speakerWrap: {
    marginTop: "auto",
    alignItems: "center",
    paddingVertical: 12,
    minHeight: 120,
    justifyContent: "flex-end",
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
    width: 220,
    height: 180,
  },
  // Arrow geometry in a 220 x 180 box. The line is 26 thick.
  turnStem: {
    position: "absolute",
    left: 40,
    top: 102,
    width: 26,
    height: 78,
    backgroundColor: "#FFFFFF",
    borderBottomLeftRadius: 13,
    borderBottomRightRadius: 13,
  },
  turnCorner: {
    position: "absolute",
    left: 40,
    top: 40,
    width: 76,
    height: 76,
    borderTopWidth: 26,
    borderLeftWidth: 26,
    borderColor: "#FFFFFF",
    borderTopLeftRadius: 62,
  },
  turnBar: {
    position: "absolute",
    left: 110,
    top: 40,
    width: 46,
    height: 26,
    backgroundColor: "#FFFFFF",
  },
  turnHead: {
    position: "absolute",
    left: 154,
    top: 15,
    width: 0,
    height: 0,
    borderTopWidth: 38,
    borderBottomWidth: 38,
    borderLeftWidth: 52,
    borderTopColor: "transparent",
    borderBottomColor: "transparent",
    borderLeftColor: "#FFFFFF",
  },
});
