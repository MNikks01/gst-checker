/** "2025-09-22" becomes "22 Sept 2025". Dates have no time, so they are read in UTC. */
export const day = (date: string) =>
  new Date(date).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

/** Today in India, where these rules apply, as YYYY-MM-DD. */
export const today = (now = new Date()) => now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

export const time = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** "From 22 Sept 2025", or "1 Apr 2025 to 21 Sept 2025". */
export const inForce = (from: string, to: string | null) => (to ? `${day(from)} to ${day(to)}` : `From ${day(from)}`);

/** 1 claim, 2 claims. */
export const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
