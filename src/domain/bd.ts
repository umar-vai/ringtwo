// Bangladesh districts by ISO 3166-2:BD code. WooCommerce stored these as
// "BD:BD-13" etc., so the codes line up with the imported order history.
export const DISTRICTS = {
  'BD-01': 'Bandarban',
  'BD-02': 'Barguna',
  'BD-03': 'Bogura',
  'BD-04': 'Brahmanbaria',
  'BD-05': 'Bagerhat',
  'BD-06': 'Barishal',
  'BD-07': 'Bhola',
  'BD-08': 'Cumilla',
  'BD-09': 'Chandpur',
  'BD-10': 'Chattogram',
  'BD-11': "Cox's Bazar",
  'BD-12': 'Chuadanga',
  'BD-13': 'Dhaka',
  'BD-14': 'Dinajpur',
  'BD-15': 'Faridpur',
  'BD-16': 'Feni',
  'BD-17': 'Gopalganj',
  'BD-18': 'Gazipur',
  'BD-19': 'Gaibandha',
  'BD-20': 'Habiganj',
  'BD-21': 'Jamalpur',
  'BD-22': 'Jashore',
  'BD-23': 'Jhenaidah',
  'BD-24': 'Joypurhat',
  'BD-25': 'Jhalokati',
  'BD-26': 'Kishoreganj',
  'BD-27': 'Khulna',
  'BD-28': 'Kurigram',
  'BD-29': 'Khagrachhari',
  'BD-30': 'Kushtia',
  'BD-31': 'Lakshmipur',
  'BD-32': 'Lalmonirhat',
  'BD-33': 'Manikganj',
  'BD-34': 'Mymensingh',
  'BD-35': 'Munshiganj',
  'BD-36': 'Madaripur',
  'BD-37': 'Magura',
  'BD-38': 'Moulvibazar',
  'BD-39': 'Meherpur',
  'BD-40': 'Narayanganj',
  'BD-41': 'Netrokona',
  'BD-42': 'Narsingdi',
  'BD-43': 'Narail',
  'BD-44': 'Natore',
  'BD-45': 'Chapai Nawabganj',
  'BD-46': 'Nilphamari',
  'BD-47': 'Noakhali',
  'BD-48': 'Naogaon',
  'BD-49': 'Pabna',
  'BD-50': 'Pirojpur',
  'BD-51': 'Patuakhali',
  'BD-52': 'Panchagarh',
  'BD-53': 'Rajbari',
  'BD-54': 'Rajshahi',
  'BD-55': 'Rangpur',
  'BD-56': 'Rangamati',
  'BD-57': 'Sherpur',
  'BD-58': 'Satkhira',
  'BD-59': 'Sirajganj',
  'BD-60': 'Sylhet',
  'BD-61': 'Sunamganj',
  'BD-62': 'Shariatpur',
  'BD-63': 'Tangail',
  'BD-64': 'Thakurgaon',
} as const;

export type DistrictCode = keyof typeof DISTRICTS;
export type ShippingZone = 'inside-dhaka' | 'outside-dhaka';

export function isDistrictCode(value: unknown): value is DistrictCode {
  return typeof value === 'string' && Object.hasOwn(DISTRICTS, value);
}

export function zoneForDistrict(code: DistrictCode): ShippingZone {
  return code === 'BD-13' ? 'inside-dhaka' : 'outside-dhaka';
}

const MOBILE = /^(?:\+?88)?01[3-9]\d{8}$/;
const BN_DIGITS = '০১২৩৪৫৬৭৮৯';

/** Accepts 01XXXXXXXXX, +8801XXXXXXXXX or Bangla digits; returns +8801XXXXXXXXX. */
export function normalizeBdMobile(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 30) return null;
  const compact = value
    .trim()
    .replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)))
    .replace(/[\s()-]/g, '');
  if (!MOBILE.test(compact)) return null;
  return '+88' + compact.replace(/^\+?88/, '');
}
