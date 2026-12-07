import { secondaryButton } from "@/components/button-styles";

// One id scheme so the dialog can find the button that opened it, even after a re-render.
export const manageButtonId = (userId: string) => `manage-${userId}`;

// The Manage button and its menu, built on the Popover API: the browser gives Escape, click-outside, top-layer
// stacking and focus return for free. Items are passed as children, so later phases only add more <MenuItem>s.
export function ManageMenu({ userId, name, children }: { userId: string; name: string; children: React.ReactNode }) {
  const menuId = `manage-menu-${userId}`;
  // A custom property carries the anchor name (it must be a dashed ident) to both the button and the menu, see globals.css.
  const anchor = { "--anchor": `--m-${userId}` } as React.CSSProperties;
  return (
    <div style={anchor} className="w-full">
      <button
        type="button"
        id={manageButtonId(userId)}
        popoverTarget={menuId}
        className={`${secondaryButton} manage-button w-full px-4 text-sm`}
      >
        {/* The visible word is short; the name makes each button in the list distinct for screen readers. */}
        Manage<span className="sr-only"> {name}</span>
      </button>
      <div
        id={menuId}
        popover="auto"
        // Capture runs before the item's own handler: the menu closes first, which hands focus back to the
        // Manage button, so a dialog opened by the item remembers that button as the one to return to.
        onClickCapture={(e) => {
          if ((e.target as HTMLElement).closest("button")) e.currentTarget.hidePopover();
        }}
        className="manage-menu rounded-panel border-2 border-line-strong bg-surface p-2 text-ink shadow-card"
      >
        {/* Plain divs, not a list: nested list items would change the member list's item count. */}
        <div className="flex flex-col">{children}</div>
      </div>
    </div>
  );
}

export function MenuItem({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="min-h-11 w-full rounded-chip px-3 text-left font-semibold hover:bg-brand-soft"
    >
      {children}
    </button>
  );
}
