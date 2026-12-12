/** Today's date (YYYY-MM-DD) in Chile, where the plant works. */
export function todayInChile(now = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: 'America/Santiago' });
}

/** Adds days to a YYYY-MM-DD date. */
export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
