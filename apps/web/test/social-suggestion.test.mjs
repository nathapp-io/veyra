import test from "node:test";
import assert from "node:assert/strict";
import { adapted, withHashtags } from "../app/social/suggestion.ts";

test("an adapted caption replaces the text", () => {
  assert.equal(adapted("Old", "\n New words \n"), "New words");
  assert.equal(adapted("Old", "   "), null);
});

test("new hashtags go on their own line, in order, once each", () => {
  assert.equal(withHashtags("Copy", "#a1, #b2 and #A1"), "Copy\n\n#a1 #b2");
  assert.equal(withHashtags("Copy #one", "#ONE #two"), "Copy #one\n\n#two");
  assert.equal(withHashtags("  \n", "#one"), "#one");
  assert.equal(withHashtags("Copy  \n", "#one"), "Copy\n\n#one");
});

test("hashtags in Malay and Chinese survive, numbers and headings do not", () => {
  assert.equal(
    withHashtags("文", "1. #薄荷茶\n2. #teh_pudina"),
    "文\n\n#薄荷茶 #teh_pudina",
  );
  assert.equal(withHashtags("Copy", "# Heading, issue #42"), null);
});

test("an answer without a new hashtag changes nothing", () => {
  assert.equal(withHashtags("Copy #mint", "#Mint"), null);
  assert.equal(withHashtags("Copy", "No tags here"), null);
});
