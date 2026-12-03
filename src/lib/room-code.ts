// Browser-safe: the pages import this. The generator lives in src/server/room-code.ts (node:crypto).

// No 0, O, 1, I or L: they're easy to confuse when read aloud or copied from a screen.
export const ROOM_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const ROOM_CODE_LENGTH = 6;

const ROOM_CODE = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`);

/** Forgiving input: lowercase is fine, and spaces and dashes are ignored. */
export function normalizeRoomCode(input: string): string {
  return input.replace(/[\s-]/g, "").toUpperCase();
}

export function isRoomCode(code: string): boolean {
  return ROOM_CODE.test(code);
}
