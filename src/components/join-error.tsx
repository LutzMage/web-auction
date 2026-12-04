const MESSAGES = {
  not_found: "No open room with that code",
  full: "This room is full",
  seated: "You're already in a room. Leave it first.",
  banned: "You can't join this room",
  rate_limited: "Too many tries. Wait a minute and try again.",
} as const;

export type JoinErrorCode = keyof typeof MESSAGES;

export const joinErrorMessage = (code: JoinErrorCode) => MESSAGES[code];

// role="alert" makes screen readers announce the message as soon as it appears. Danger pair from the design guidelines.
export function JoinError({ id, error }: { id: string; error?: JoinErrorCode }) {
  return (
    <p id={id} role="alert" className="min-h-5 text-sm font-semibold text-danger">
      {error ? joinErrorMessage(error) : null}
    </p>
  );
}
