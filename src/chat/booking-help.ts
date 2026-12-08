const line = /^[ \t]*BOOKING_HELP[ \t]*(?::[^\n]*)?$/gim;

/**
 * Hidden line `BOOKING_HELP: {}`: the customer asks about an existing reservation (status, details, changes, documents,
 * logging in). The line is never shown; the widget draws a block with the personal cabinet login and the callback request.
 */
export function splitBookingHelp(text: string): { text: string; help: boolean } {
  let help = false;
  const cleaned = text.replace(line, () => { help = true; return ""; });
  return { text: cleaned.replace(/\n{3,}/g, "\n\n").trimEnd(), help };
}
