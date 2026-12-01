import React, { useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";

// Kept outside the component so switching to the user view to run a trial does
// not reset the scorecard. It lasts until the app is closed.
const scores = { realFalls: 0, missed: 0, falseAlarms: 0 };

function useScore(key: keyof typeof scores) {
  const [value, setValue] = useState(scores[key]);
  const add = () => setValue((scores[key] += 1));
  return [value, add] as const;
}

export function TrialCounters() {
  const [realFalls, addRealFall] = useScore("realFalls");
  const [missed, addMissed] = useScore("missed");
  const [falseAlarms, addFalseAlarm] = useScore("falseAlarms");

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>Trial Scorecard</Text>
      <View style={styles.row}>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={`Real falls: ${realFalls}. Tap to increment.`}
          style={[styles.counterButton, styles.realFallButton]}
          onPress={addRealFall}
        >
          <Text style={styles.counterValue}>{realFalls}</Text>
          <Text style={styles.counterLabel}>Real fall</Text>
        </TouchableOpacity>

        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={`Missed falls: ${missed}. Tap to increment.`}
          style={[styles.counterButton, styles.missedButton]}
          onPress={addMissed}
        >
          <Text style={styles.counterValue}>{missed}</Text>
          <Text style={styles.counterLabel}>Missed</Text>
        </TouchableOpacity>

        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={`False alarms: ${falseAlarms}. Tap to increment.`}
          style={[styles.counterButton, styles.falseAlarmButton]}
          onPress={addFalseAlarm}
        >
          <Text style={styles.counterValue}>{falseAlarms}</Text>
          <Text style={styles.counterLabel}>False alarm</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: 12,
    marginBottom: 8,
  },
  heading: {
    fontSize: 14,
    fontWeight: "700",
    color: "#475569",
    marginBottom: 8,
  },
  row: {
    flexDirection: "row",
    gap: 8,
  },
  counterButton: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 6,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    minHeight: 64,
  },
  realFallButton: {
    backgroundColor: "#EFF6FF",
    borderColor: "#BFDBFE",
  },
  missedButton: {
    backgroundColor: "#FFFBEB",
    borderColor: "#FDE68A",
  },
  falseAlarmButton: {
    backgroundColor: "#FEF2F2",
    borderColor: "#FECACA",
  },
  counterValue: {
    fontSize: 20,
    fontWeight: "800",
    color: "#14213D",
  },
  counterLabel: {
    fontSize: 12,
    fontWeight: "700",
    color: "#334155",
    marginTop: 2,
    textAlign: "center",
  },
});
