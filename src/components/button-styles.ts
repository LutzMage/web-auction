// Raised buttons from docs/design-guidelines.md: a darker bottom ledge that shrinks when pressed.
// They're class strings, not components, so they work on <button> and on <Link> alike.
const primary =
  "inline-flex items-center justify-center rounded-chip border-b-4 border-brand-deep bg-brand px-5 font-display font-bold text-white active:translate-y-0.5 active:border-b-2 disabled:opacity-60";
const secondary =
  "inline-flex items-center justify-center rounded-chip border-2 border-b-4 border-line-strong bg-surface px-5 font-display text-base font-semibold text-ink active:translate-y-0.5 active:border-b-2 disabled:opacity-60";

export const primaryButton = `${primary} min-h-11 text-base`;
// The main action of a screen is 56px tall.
export const primaryButtonBig = `${primary} min-h-14 text-lg`;
export const secondaryButton = `${secondary} min-h-11`;
