// Product photos are stored in R2 at three widths: <base>-400.webp,
// <base>-800.webp and <base>-1200.webp (see scripts/import-qa-catalog.mjs).
export const IMAGE_WIDTHS = [400, 800, 1200] as const;
type Width = (typeof IMAGE_WIDTHS)[number];

export function imgUrl(base: string, width: Width = 800): string {
  return `/img/${base}-${width}.webp`;
}

export function imgSrcset(base: string, widths: readonly Width[] = IMAGE_WIDTHS): string {
  return widths.map((w) => `${imgUrl(base, w)} ${w}w`).join(', ');
}
