/** Date-only helpers. UTC arithmetic is intentional: these strings represent Dhaka calendar days. */
export const shiftDay = (day: string, amount: number) => new Date(Date.parse(day + 'T00:00:00Z') + amount * 86400000).toISOString().slice(0, 10);
export const shiftMonth = (month: string, amount: number) => {
  const d = new Date(month + '-01T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + amount);
  return d.toISOString().slice(0, 7);
};
export const lastDay = (month: string) => shiftDay(shiftMonth(month, 1) + '-01', -1);
export function datePresets(today: string) {
  const month = today.slice(0, 7);
  const prev = shiftMonth(month, -1);
  const weekStart = shiftDay(today, -new Date(today + 'T00:00:00Z').getUTCDay());
  return [
    { label: 'Today', from: today, to: today },
    { label: 'Yesterday', from: shiftDay(today, -1), to: shiftDay(today, -1) },
    { label: 'Today and yesterday', from: shiftDay(today, -1), to: today },
    ...[7, 14, 28, 30, 90, 365, 730].map(n => ({ label: 'Last ' + n + ' days', from: shiftDay(today, 1 - n), to: today })),
    { label: 'This week', from: weekStart, to: today },
    { label: 'Last week', from: shiftDay(weekStart, -7), to: shiftDay(weekStart, -1) },
    { label: 'This month', from: month + '-01', to: today },
    { label: 'Last month', from: prev + '-01', to: lastDay(prev) },
    { label: 'This year', from: today.slice(0, 4) + '-01-01', to: today },
    { label: 'Last year', from: (Number(today.slice(0, 4)) - 1) + '-01-01', to: (Number(today.slice(0, 4)) - 1) + '-12-31' },
  ];
}

/** Previous equally long inclusive calendar period. */
export function previousPeriod(from: string, to: string) {
  const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  return { from: shiftDay(from, -days), to: shiftDay(from, -1) };
}
