import { describe, expect, test } from "vitest";
import { isRoomCode, normalizeRoomCode, ROOM_CODE_ALPHABET } from "./room-code";

test("the alphabet has 31 characters and leaves out 0, O, 1, I and L", () => {
  expect(ROOM_CODE_ALPHABET).toHaveLength(31);
  expect(new Set(ROOM_CODE_ALPHABET).size).toBe(31);
  for (const c of "0O1IL") expect(ROOM_CODE_ALPHABET).not.toContain(c);
});

describe("normalizeRoomCode", () => {
  test("uppercases and drops spaces and dashes", () => {
    expect(normalizeRoomCode(" k7qx 3m ")).toBe("K7QX3M");
    expect(normalizeRoomCode("k7q-x3m")).toBe("K7QX3M");
    expect(normalizeRoomCode("K7\tQX-\n3M")).toBe("K7QX3M");
  });
});

describe("isRoomCode", () => {
  test("accepts 6 characters from the alphabet", () => {
    expect(isRoomCode("K7QX3M")).toBe(true);
    expect(isRoomCode("222222")).toBe(true);
    expect(isRoomCode("ZZZZZZ")).toBe(true);
  });

  test.each(["", "K7QX3", "K7QX3MM", "k7qx3m", "K7QX3O", "K7QX30", "K7QX31", "K7QXIM", "K7QXLM", "K7 X3M", "K7QX3M\n"])(
    "rejects %j",
    (code) => expect(isRoomCode(code)).toBe(false),
  );
});
