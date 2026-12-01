// Run from apps/mobile:  npx tsx --test src/voice/__tests__/sosReply.test.ts
import assert from "node:assert/strict";
import test from "node:test";
import { contactTelUrl, parseSosReply } from "../commands";

test("'fine' anywhere cancels SOS", () => {
  for (const text of ["fine", "I'm fine", "I am fine thanks", "Fine.", "no, I'm fine", "it's fine I just tripped"]) {
    assert.equal(parseSosReply(text), "fine", text);
  }
});

test("'no' or a negated 'fine' contacts help", () => {
  for (const text of ["No", "no.", "No I need help", "I'm not fine", "I am not fine", "not feeling fine"]) {
    assert.equal(parseSosReply(text), "no", text);
  }
});

test("other speech is unknown", () => {
  for (const text of ["", "testing testing 1 2 3", "nothing", "know", "notice", "define"]) {
    assert.equal(parseSosReply(text), "unknown", text);
  }
});

test("builds tel: URLs for normal numbers", () => {
  assert.equal(contactTelUrl("+1 (555) 123-4567"), "tel:+15551234567");
  assert.equal(contactTelUrl("555.123.4567"), "tel:5551234567");
});

test("never dials emergency-service numbers", () => {
  for (const phone of ["911", "9 1 1", "+1 911", "1-911", "112", "999", "000"]) {
    assert.equal(contactTelUrl(phone), null, phone);
  }
  assert.equal(contactTelUrl(""), null);
});
