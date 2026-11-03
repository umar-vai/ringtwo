import { describe, expect, it } from 'vitest';
import { isJpegOrWebp, jsonForScript } from '../src/lib/html';

describe('jsonForScript', () => {
  it('cannot close the script tag it sits in', () => {
    const out = jsonForScript({ description: '</script><script>alert(1)</script> & <!--' });
    expect(out).not.toMatch(/[<>&]/);
    expect(JSON.parse(out)).toEqual({ description: '</script><script>alert(1)</script> & <!--' });
  });
});

describe('isJpegOrWebp', () => {
  const bytes = (s: string | number[]) => (typeof s === 'string' ? new TextEncoder().encode(s) : new Uint8Array(s));
  it('accepts real JPEG and WebP headers', () => {
    expect(isJpegOrWebp(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    expect(isJpegOrWebp(bytes('RIFF\x10\x00\x00\x00WEBPVP8 '))).toBe(true);
  });
  it('refuses HTML or SVG dressed up as a photo', () => {
    expect(isJpegOrWebp(bytes('<svg onload=alert(1)>'))).toBe(false);
    expect(isJpegOrWebp(bytes('<!doctype html><script>'))).toBe(false);
    expect(isJpegOrWebp(bytes([]))).toBe(false);
  });
});
