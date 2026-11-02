// Ring Hut's own size chart (from the owner's chart image, 2026-11-02).
// Turkish size = inner circumference in mm minus 40. US sizes are as printed
// on the chart; some US sizes map to two Turkish sizes, so we never convert
// automatically.
export const SIZE_CHART = [
  { size: 16, us: '7.5', circumferenceMm: 56, diameterMm: 17.825 },
  { size: 17, us: '8', circumferenceMm: 57, diameterMm: 18.144 },
  { size: 18, us: '8.5', circumferenceMm: 58, diameterMm: 18.462 },
  { size: 19, us: '9', circumferenceMm: 59, diameterMm: 18.78 },
  { size: 20, us: '9', circumferenceMm: 60, diameterMm: 19.1 },
  { size: 21, us: '9.5', circumferenceMm: 61, diameterMm: 19.417 },
  { size: 22, us: '10', circumferenceMm: 62, diameterMm: 19.735 },
  { size: 23, us: '10', circumferenceMm: 63, diameterMm: 20.054 },
  { size: 24, us: '10.5', circumferenceMm: 64, diameterMm: 20.37 },
  { size: 25, us: '11', circumferenceMm: 65, diameterMm: 20.69 },
  { size: 26, us: '11.5', circumferenceMm: 66, diameterMm: 21.01 },
  { size: 27, us: '12', circumferenceMm: 67, diameterMm: 21.327 },
  { size: 28, us: '12', circumferenceMm: 68, diameterMm: 21.645 },
  { size: 29, us: '12.5', circumferenceMm: 69, diameterMm: 21.963 },
  { size: 30, us: '13', circumferenceMm: 70, diameterMm: 22.28 },
] as const;
