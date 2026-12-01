// Shared button classes for the account pages. Kept out of TicketList so
// SeatSharing can use them without importing TicketList (which imports it).
export const primaryButton =
  "inline-block w-full rounded-lg bg-[#1a6b3c] px-5 py-3 text-center text-sm font-semibold text-white hover:bg-[#155d33] transition-colors disabled:opacity-50 disabled:cursor-not-allowed";
export const linkClass = "text-sm font-medium text-[#1a6b3c] underline hover:text-[#155d33]";
