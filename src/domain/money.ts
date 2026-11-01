/** Formats integer poisha as Taka, e.g. 320000 -> "Tk 3,200". */
export function formatBdt(minor: number): string {
  const taka = minor / 100;
  const digits = Number.isInteger(taka)
    ? taka.toLocaleString('en-IN')
    : taka.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return 'Tk ' + digits;
}

export function safeAdd(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) throw new Error('money_overflow');
  return sum;
}
