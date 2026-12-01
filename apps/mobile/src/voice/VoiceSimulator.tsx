import React, { useState } from "react";
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";

/**
 * Development-only box that sends typed (or keyboard-dictated) text through the
 * same command routing as the microphone. It is for testing in Expo Go, which
 * has no speech recognition. It does not test the microphone.
 */
export function VoiceSimulator({ onSubmit }: { onSubmit: (text: string) => void }) {
  const [text, setText] = useState("");

  function send() {
    if (text.trim() === "") return;
    onSubmit(text.trim());
    setText("");
  }

  return (
    <View style={styles.row}>
      <TextInput
        style={styles.input}
        value={text}
        onChangeText={setText}
        onSubmitEditing={send}
        placeholder="Test phrase, e.g. I'm okay"
        placeholderTextColor="#64748B"
        accessibilityLabel="Test voice phrase"
        returnKeyType="send"
        submitBehavior="submit"
      />
      <TouchableOpacity
        style={styles.button}
        onPress={send}
        accessibilityRole="button"
        accessibilityLabel="Send test phrase"
      >
        <Text style={styles.buttonText}>Send</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingVertical: 8 },
  input: {
    flex: 1,
    minHeight: 48,
    borderRadius: 10,
    paddingHorizontal: 12,
    backgroundColor: "#FFFFFF",
    color: "#14213D",
    fontSize: 16,
  },
  button: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: 10,
    backgroundColor: "#14213D",
  },
  buttonText: { color: "#FFFFFF", fontSize: 16, fontWeight: "700" },
});
