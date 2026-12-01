// The app speaking and the user answering, using the real speech queue.
import assert from "node:assert/strict";
import test from "node:test";
import { SpeechQueue, type SpeechHandlers } from "../../services/speechQueue";
import { describeTransition, IDLE, resolveTarget, sosReducer } from "../../sos/sosMachine";
import { isLongPrompt, routeTranscript, SOS_ECHO_WINDOW_MS } from "../voiceRouter";

function conversation() {
  let now = 0;
  let current: SpeechHandlers | null = null;
  const finished: string[] = [];
  const queue = new SpeechQueue(
    { speak: (_text, handlers) => (current = handlers), stop: () => {} },
    { now: () => now, onFinished: (text) => finished.push(text) }
  );
  const state = sosReducer(IDLE, {
    type: "trigger",
    reason: "fall",
    target: resolveTarget(null),
    nowMs: 0,
  });
  const prompt = describeTransition(IDLE, state)!.speech!;
  queue.say(prompt, "hazard");
  const hear = (text: string) =>
    routeTranscript(text, false, {
      sosPhase: "countdown",
      assistantSpeaking: queue.isBusy(),
      echoTexts: queue.recentTexts(SOS_ECHO_WINDOW_MS),
    });
  return {
    prompt,
    queue,
    finished,
    hear,
    finishSpeaking: () => current!.onDone(),
    wait: (ms: number) => (now += ms),
  };
}

const cancel = { type: "sosReply", reply: "cancel" };

test("the opening prompt cannot cancel itself while it plays", () => {
  const c = conversation();
  assert.equal(c.hear(c.prompt), null);
});

test("an answer given soon after the prompt ends is accepted", () => {
  const c = conversation();
  c.wait(4000);
  c.finishSpeaking();
  assert.deepEqual(c.finished, [c.prompt]);
  c.wait(SOS_ECHO_WINDOW_MS);
  assert.deepEqual(c.hear("I'm okay"), cancel);
});

test("only long prompts restart the recognizer", () => {
  assert.equal(isLongPrompt(conversation().prompt), true);
  assert.equal(isLongPrompt("5"), false);
});

test("a countdown number does not block a cancel", () => {
  const c = conversation();
  c.finishSpeaking();
  c.wait(5000);
  c.queue.say("5", "hazard", { force: true });
  assert.deepEqual(c.hear("I am okay"), cancel);
});
