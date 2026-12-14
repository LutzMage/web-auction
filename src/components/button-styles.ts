// Raised buttons from docs/design-guidelines.md: a darker bottom ledge that shrinks when pressed.
// They're class strings, not components, so they work on <button> and on <Link> alike.
const primary =
  "inline-flex items-center justify-center rounded-chip border-b-4 border-brand-deep bg-brand px-5 font-display font-bold text-white active:translate-y-0.5 active:border-b-2 disabled:opacity-60";
const secondaryBase =
  "inline-flex items-center justify-center rounded-chip border-2 border-b-4 border-line-strong bg-surface font-display font-semibold text-ink active:translate-y-0.5 active:border-b-2 disabled:opacity-60";
const secondary = `${secondaryBase} px-5 text-base`;

export const primaryButton = `${primary} min-h-11 text-base`;
// The main action of a screen is 56px tall.
export const primaryButtonBig = `${primary} min-h-14 text-lg`;
export const secondaryButton = `${secondary} min-h-11`;
// The slim header's buttons: still 44px tall, with less padding and smaller text.
export const secondaryButtonCompact = `${secondaryBase} min-h-11 px-[18px] text-[15px]`;
