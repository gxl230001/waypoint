import * as Speech from "expo-speech";
import {
  SpeechQueue,
  type SayOptions,
  type SpeechEngine,
  type SpeechPriority,
} from "./speechQueue";

/**
 * The one place the app talks to expo-speech. Other code calls speak() with a
 * priority instead of using Speech directly, so messages never overlap.
 */
let rateProvider: () => number = () => 1;

/** Lets settings supply the speech rate later without this file importing them. */
export function setSpeechRateProvider(provider: () => number): void {
  rateProvider = provider;
}

const engine: SpeechEngine = {
  speak(text, handlers) {
    Speech.speak(text, {
      rate: rateProvider(),
      onDone: handlers.onDone,
      onStopped: handlers.onStopped,
      onError: handlers.onError,
    });
  },
  stop() {
    void Speech.stop();
  },
};

let finishedListener: (text: string) => void = () => {};

/** Subscribes to the end of each utterance. Only one listener is supported. */
export function setSpeechFinishedListener(listener: (text: string) => void): void {
  finishedListener = listener;
}

const queue = new SpeechQueue(engine, {
  onFinished: (text) => finishedListener(text),
});

export function speak(
  text: string,
  priority: SpeechPriority = "info",
  options?: SayOptions
): boolean {
  return queue.say(text, priority, options);
}

export function repeatLastSpoken(): boolean {
  return queue.repeatLast();
}

export function stopSpeaking(): void {
  queue.stop();
}

export function lastSpoken(): string | null {
  return queue.getLastSpoken();
}

/** What the app is saying now or said within the last `ms`. */
export function recentSpeech(ms = 2000): string[] {
  return queue.recentTexts(ms);
}

/** True while an utterance is being spoken or waiting to be spoken. */
export function isSpeaking(): boolean {
  return queue.isBusy();
}

/** True while the app is speaking, and for `ms` afterwards (default 700). */
export function isSpeakingOrJustSpoke(ms = 700): boolean {
  return !queue.isQuietFor(ms);
}
