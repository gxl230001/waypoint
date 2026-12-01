import React from "react";
import { scaled } from "../settings/theme";
import { useSettings } from "../settings/useSettings";
import { StyleSheet, Text, TouchableOpacity } from "react-native";

export type ActionButtonProps = {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
  hint?: string;
};

export function ActionButton({
  label,
  onPress,
  disabled = false,
  primary = false,
  hint,
}: ActionButtonProps) {
  const { settings } = useSettings();

  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.75}
      style={[
        styles.button,
        primary && styles.primaryButton,
        disabled && styles.disabledButton,
        settings.highContrast && !disabled && (primary ? styles.contrastPrimary : styles.contrast),
      ]}
    >
      <Text
        style={[
          styles.buttonText,
          primary && styles.primaryButtonText,
          disabled && styles.disabledButtonText,
          scaled(16, settings.textScale),
        ]}
      >
        {label}
      </Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  contrast: {
    borderColor: "#000000",
    borderWidth: 3,
  },
  contrastPrimary: {
    backgroundColor: "#000000",
    borderColor: "#000000",
  },
  button: {
    minHeight: 56,
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: "#334155",
    backgroundColor: "#FFFFFF",
    justifyContent: "center",
    marginBottom: 12,
  },
  primaryButton: {
    backgroundColor: "#14213D",
    borderColor: "#14213D",
  },
  buttonText: {
    textAlign: "center",
    fontSize: 16,
    fontWeight: "700",
    color: "#14213D",
  },
  primaryButtonText: {
    color: "#FFFFFF",
  },
  disabledButton: {
    backgroundColor: "#E2E8F0",
    borderColor: "#CBD5E1",
  },
  disabledButtonText: {
    color: "#64748B",
  },
});
