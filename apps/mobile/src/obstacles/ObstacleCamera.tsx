import React from "react";
import { StyleSheet, Text, TouchableOpacity, View, type ViewStyle } from "react-native";
import { CameraView } from "expo-camera";
import type { ObstacleDetectionState } from "./useObstacleDetection";

type Props = {
  detection: ObstacleDetectionState;
  /** Draw detection boxes over the preview (dev view). */
  showBoxes?: boolean;
  style?: ViewStyle;
};

const PRIORITY_COLOR = { high: "#E31B23", medium: "#F5A623", low: "#7ED321" } as const;

/**
 * Camera preview that feeds obstacle detection. The camera has to be on
 * screen for capture to work; the user view shows it small, the dev view
 * larger with boxes. Hidden from screen readers: everything it shows is
 * also spoken.
 */
export function ObstacleCamera({ detection, showBoxes = false, style }: Props) {
  if (detection.permission === "denied") {
    return (
      <TouchableOpacity
        style={[styles.frame, styles.placeholder, style]}
        onPress={() => {
          void detection.requestPermission();
        }}
        accessibilityRole="button"
        accessibilityLabel="Camera permission needed for obstacle warnings"
        accessibilityHint="Double tap to allow camera access."
      >
        <Text style={styles.placeholderText}>Camera permission needed</Text>
      </TouchableOpacity>
    );
  }
  if (detection.permission !== "granted") {
    return <View style={[styles.frame, styles.placeholder, style]} />;
  }

  const result = detection.latest;
  return (
    <View
      style={[styles.frame, style]}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
    >
      <CameraView
        ref={detection.cameraRef}
        style={StyleSheet.absoluteFill}
        facing="back"
        mode="picture"
        animateShutter={false}
        {...detection.cameraProps}
      />
      {showBoxes && result && !result.tooOld
        ? result.detections.map((d, i) => (
            <View
              key={`${d.track_id ?? "u"}-${i}`}
              pointerEvents="none"
              style={[
                styles.box,
                {
                  left: `${d.bounding_box.x * 100}%`,
                  top: `${d.bounding_box.y * 100}%`,
                  width: `${d.bounding_box.width * 100}%`,
                  height: `${d.bounding_box.height * 100}%`,
                  borderColor: PRIORITY_COLOR[d.priority],
                },
              ]}
            >
              <Text style={[styles.boxLabel, { backgroundColor: PRIORITY_COLOR[d.priority] }]}>
                {d.label} {Math.round(d.confidence * 100)}%
              </Text>
            </View>
          ))
        : null}
      {showBoxes ? (
        <View pointerEvents="none" style={styles.corridor} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    overflow: "hidden",
    borderRadius: 14,
    backgroundColor: "#0B1020",
  },
  placeholder: {
    alignItems: "center",
    justifyContent: "center",
    padding: 8,
  },
  placeholderText: {
    color: "#FFFFFF",
    fontSize: 14,
    fontWeight: "700",
    textAlign: "center",
  },
  box: {
    position: "absolute",
    borderWidth: 2,
  },
  boxLabel: {
    position: "absolute",
    top: -1,
    left: -1,
    color: "#000000",
    fontSize: 10,
    fontWeight: "700",
    paddingHorizontal: 3,
  },
  // Walking corridor used by the backend (WAYPOINT_VISION_CORRIDOR_HALF_WIDTH=0.2).
  corridor: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: "30%",
    width: "40%",
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: "rgba(255,255,255,0.45)",
    borderStyle: "dashed",
  },
});
