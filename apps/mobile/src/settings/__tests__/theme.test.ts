import assert from "node:assert/strict";
import test from "node:test";
import { scaled, userTheme } from "../theme";

test("high contrast changes the user view colors", () => {
  assert.equal(userTheme(true).idle, "#000000");
  assert.notEqual(userTheme(false).idle, userTheme(true).idle);
});

test("text size scales the font and its line height together", () => {
  assert.deepEqual(scaled(20, 1.5), { fontSize: 30, lineHeight: 41 });
});
