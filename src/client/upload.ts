// Admin photo upload: the browser makes the 400/800/1200 px versions, so no
// paid image service is needed. Used by products, reviews and the gallery.

const WIDTHS = [400, 800, 1200];

async function resize(file: File, width: number): Promise<{ blob: Blob; w: number; h: number }> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, width / bitmap.width);
  const w = Math.round(bitmap.width * scale);
  const h = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  let blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', 0.82));
  // Some browsers cannot make WebP; JPEG works everywhere.
  if (!blob || blob.type !== 'image/webp') blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
  if (!blob) throw new Error('resize_failed');
  return { blob, w, h };
}

export async function uploadPhoto(file: File, fields: Record<string, string>): Promise<{ key: string; width: number; height: number }> {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.set(k, v);
  for (const w of WIDTHS) {
    const r = await resize(file, w);
    body.set(`w${w}`, r.blob);
    if (w === 1200) {
      body.set('width', String(r.w));
      body.set('height', String(r.h));
    }
  }
  const res = await fetch('/admin/api/images', { method: 'POST', body });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}
