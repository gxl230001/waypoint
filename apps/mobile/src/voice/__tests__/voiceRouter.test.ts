// Run from apps/mobile:  npx tsx --test src/voice/__tests__/voiceRouter.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { parseSosReply } from "../commands";
import { routeTranscript, type VoiceContext } from "../voiceRouter";

const idle: VoiceContext = { sosPhase: "idle", assistantSpeaking: false };
const sos = (sosPhase: VoiceContext["sosPhase"]): VoiceContext => ({
  sosPhase,
  assistantSpeaking: false,
});

test("SOS replies: cancel phrases cancel during countdown and confirm", () => {
  for (const text of ["I'm okay", "I am okay", "I'm fine", "false alarm", "no", "cancel", "stop"]) {
    assert.equal(parseSosReply(text, "countdown"), "cancel", text);
    assert.equal(parseSosReply(text, "confirm"), "cancel", text);
  }
});

test("SOS replies: only confirm phase accepts yes, and cancel wins over it", () => {
  assert.equal(parseSosReply("yes", "confirm"), "confirm");
  assert.equal(parseSosReply("yes call now", "confirm"), "confirm");
  assert.equal(parseSosReply("I need help", "confirm"), "confirm");
  assert.equal(parseSosReply("no I am okay", "confirm"), "cancel");
  assert.equal(parseSosReply("yes", "countdown"), null);
  assert.equal(parseSosReply("banana", "confirm"), null);
});

test("SOS replies: done dismisses the final popup", () => {
  assert.equal(parseSosReply("done", "called"), "dismiss");
  assert.equal(parseSosReply("okay", "called"), "dismiss");
  assert.equal(parseSosReply("banana", "called"), null);
});

test("ignores ordinary commands while the app itself is speaking", () => {
  assert.equal(
    routeTranscript("start navigation", true, { sosPhase: "idle", assistantSpeaking: true }),
    null
  );
});

test("during SOS, partial results already count and other commands are ignored", () => {
  assert.deepEqual(routeTranscript("I'm okay", false, sos("countdown")), {
    type: "sosReply",
    reply: "cancel",
  });
  assert.equal(routeTranscript("start navigation", true, sos("countdown")), null);
});

test("when idle, only final short phrases become commands", () => {
  assert.equal(routeTranscript("start navigation", false, idle), null);
  assert.deepEqual(routeTranscript("start navigation", true, idle), {
    type: "command",
    command: "startNavigation",
  });
  assert.deepEqual(routeTranscript("help me", true, idle), {
    type: "command",
    command: "sos",
  });
});

test("when idle, long conversation and unknown phrases are ignored", () => {
  assert.equal(
    routeTranscript("so yesterday I was telling my friend that we should stop by", true, idle),
    null
  );
  assert.equal(routeTranscript("banana", true, idle), null);
  assert.equal(routeTranscript("", true, idle), null);
});

const countdownPrompt =
  "S O S. Calling emergency services (911, demo) in 10 seconds. To cancel, say I am okay.";
const confirmPrompt = "Do you need help? Say yes to call, or I am okay to cancel.";

test("the app's own prompts cannot cancel or confirm SOS", () => {
  for (const [sosPhase, prompt] of [
    ["countdown", countdownPrompt],
    ["confirm", confirmPrompt],
  ] as const) {
    for (const heard of [prompt, "I'm OK", "i am okay", "cancel", "yes", "help"]) {
      const action = routeTranscript(heard, false, {
        sosPhase,
        assistantSpeaking: true,
        echoTexts: [prompt],
      });
      assert.equal(action, null, `${sosPhase}: "${heard}"`);
    }
  }
});

test("a cancel the app is not saying works while it is speaking", () => {
  const during = (heard: string, echo: string) =>
    routeTranscript(heard, false, {
      sosPhase: "countdown",
      assistantSpeaking: true,
      echoTexts: [echo],
    });
  const cancel = { type: "sosReply", reply: "cancel" };
  assert.deepEqual(during("5 I'm okay", "5"), cancel);
  assert.deepEqual(during("stop", countdownPrompt), cancel);
});

test("the app's own words are not run as a command after it finishes", () => {
  const context = {
    sosPhase: "idle" as const,
    assistantSpeaking: false,
    echoTexts: ["Navigation stopped."],
  };
  assert.equal(routeTranscript("navigation stopped", true, context), null);
  assert.deepEqual(routeTranscript("start navigation", true, context), {
    type: "command",
    command: "startNavigation",
  });
});
