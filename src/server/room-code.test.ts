import { expect, test } from "vitest";
import { isRoomCode, ROOM_CODE_ALPHABET } from "@/lib/room-code";
import { generateRoomCode } from "./room-code";

test("generated codes are valid room codes", () => {
  for (let i = 0; i < 1000; i++) expect(isRoomCode(generateRoomCode())).toBe(true);
});

test("generated codes use the whole alphabet and don't repeat", () => {
  const codes = Array.from({ length: 2000 }, generateRoomCode);
  expect(new Set(codes.join("")).size).toBe(ROOM_CODE_ALPHABET.length);
  // 887 million codes: 2000 draws repeat with probability ~0.2%, far less than a broken generator would.
  expect(new Set(codes).size).toBeGreaterThan(1995);
});
