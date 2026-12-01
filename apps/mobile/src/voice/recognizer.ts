/**
 * Hold-to-talk speech input.
 *
 * While the speak button is held, expo-audio records a clip (works in Expo
 * Go). On release the clip is uploaded to the backend, which transcribes it
 * with Whisper (POST /api/v1/voice/transcribe) and returns the text.
 */
import { useCallback, useRef, useState } from "react";
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioRecorder,
} from "expo-audio";
import { File } from "expo-file-system";

/** Releases shorter than this are treated as accidental taps. */
const MIN_CLIP_MS = 300;

export type HoldToTalkResult =
  | { kind: "transcript"; text: string }
  | { kind: "tooShort" }
  | { kind: "error"; message: string };

export function useHoldToTalk(apiUrl: string | undefined) {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);

  // Start is async (permission prompt, preparing the recorder), so the user
  // can let go before it finishes. These refs keep start/stop in step.
  const starting = useRef<Promise<boolean> | null>(null);
  const startedAt = useRef(0);

  const start = useCallback(() => {
    if (starting.current) return;
    starting.current = (async () => {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        console.warn("[voice] microphone permission denied");
        return false;
      }
      await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      await recorder.prepareToRecordAsync();
      recorder.record();
      startedAt.current = Date.now();
      setRecording(true);
      console.log("[voice] recording started");
      return true;
    })().catch((error) => {
      console.error("[voice] could not start recording:", error);
      return false;
    });
  }, [recorder]);

  const stop = useCallback(async (): Promise<HoldToTalkResult> => {
    const pending = starting.current;
    starting.current = null;
    if (!pending || !(await pending)) {
      return { kind: "error", message: "Recording did not start." };
    }

    const heldMs = Date.now() - startedAt.current;
    try {
      await recorder.stop();
    } finally {
      setRecording(false);
      // Put audio back in playback mode so spoken feedback uses the speaker.
      await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true });
    }

    const uri = recorder.uri;
    console.log(`[voice] recording stopped after ${heldMs} ms: ${uri}`);
    if (heldMs < MIN_CLIP_MS) return { kind: "tooShort" };
    if (!uri) return { kind: "error", message: "No audio file was saved." };
    if (!apiUrl) {
      return { kind: "error", message: "EXPO_PUBLIC_API_URL is not set." };
    }

    setTranscribing(true);
    try {
      const form = new FormData();
      // Expo's fetch (the global fetch since SDK 54+) does not accept React
      // Native's { uri, name, type } parts; an expo-file-system File works.
      form.append("audio", new File(uri));

      const response = await fetch(`${apiUrl}/api/v1/voice/transcribe`, {
        method: "POST",
        body: form,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data: { text: string } = await response.json();
      console.log(`[voice] transcript: "${data.text}"`);
      return { kind: "transcript", text: data.text };
    } catch (error) {
      console.error("[voice] transcription failed:", error);
      return { kind: "error", message: String(error) };
    } finally {
      setTranscribing(false);
    }
  }, [recorder, apiUrl]);

  return { start, stop, recording, transcribing };
}
