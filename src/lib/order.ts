// Saving a drag and drop order from the admin panel.

/**
 * The final order after a drag and drop: the ids the browser sent (only those
 * that really exist), then anything it did not mention, in its old order.
 */
export function applyOrder(existing: string[], wanted: string[]): string[] {
  const known = new Set(existing);
  const first = [...new Set(wanted)].filter((id) => known.has(id));
  const seen = new Set(first);
  return [...first, ...existing.filter((id) => !seen.has(id))];
}

/** "a,b,c" from the browser to a list of ids. */
export const parseIds = (value: FormDataEntryValue | null): string[] =>
  String(value ?? '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 500);
