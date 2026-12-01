/**
 * Decides what a transcript from the always-on microphone means. Pure logic
 * with no Expo imports so it can be unit tested in Node.
 *
 * The microphone is open all the time, so this is deliberately cautious:
 * - while SOS is on screen it only accepts clear answers to the SOS prompt,
 *   and ignores reply phrases that the app itself is saying,
 * - otherwise it ignores anything heard while the app is speaking, and
 *   anything that matches what the app just said,
 * - otherwise it only acts on finished, short phrases, and stays silent on
 *   anything it does not understand instead of nagging.
 */
import {
  normalizeSpeech,
  parseCommand,
  parseSosReply,
  type SosPhase,
  type SosReply,
  type VoiceCommand,
} from "./commands";

export const MAX_COMMAND_WORDS = 8;

/**
 * How long the app's own words are filtered after it stops speaking. It is
 * short during SOS because people answer as soon as the prompt ends. The
 * recognizer is also restarted after each long prompt, which discards the echo.
 */
export const SOS_ECHO_WINDOW_MS = 700;
export const IDLE_ECHO_WINDOW_MS = 3000;
/** Prompts with at least this many words restart the recognizer when done. */
export const LONG_PROMPT_WORDS = 5;

export function isLongPrompt(text: string): boolean {
  return text.trim().split(/\s+/).length >= LONG_PROMPT_WORDS;
}

export type VoiceContext = {
  sosPhase: SosPhase;
  /** True while the app is speaking, or just stopped speaking. */
  assistantSpeaking: boolean;
  /** What the app is saying or just said, used to filter SOS replies. */
  echoTexts?: readonly string[];
};

export type VoiceAction =
  | { type: "command"; command: Exclude<VoiceCommand, "unknown"> }
  | { type: "sosReply"; reply: SosReply };

/** True when the phrase is just the app's own words coming back. */
function isEcho(text: string, echoTexts: readonly string[]): boolean {
  const heard = ` ${normalizeSpeech(text)} `;
  return echoTexts.some((t) => ` ${normalizeSpeech(t)} `.includes(heard));
}

export function routeTranscript(
  text: string,
  isFinal: boolean,
  context: VoiceContext
): VoiceAction | null {
  if (context.sosPhase !== "idle") {
    // Interim results are fine here: "I am okay" should work right away.
    // This works even while the app is talking, so a cancel is not lost.
    const reply = parseSosReply(text, context.sosPhase, context.echoTexts);
    return reply ? { type: "sosReply", reply } : null;
  }

  if (context.assistantSpeaking || !isFinal) return null;
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0 || words.length > MAX_COMMAND_WORDS) return null;
  if (isEcho(text, context.echoTexts ?? [])) return null;

  const command = parseCommand(text);
  return command === "unknown" ? null : { type: "command", command };
}
