// Shop contact details, as published on the old site's contact page.
export const CONTACT = {
  phones: [
    { display: '+880 1725-734544', tel: '+8801725734544' },
    { display: '01617-128917', tel: '+8801617128917' },
  ],
  email: 'ringhut9@gmail.com',
  whatsapp: '8801725734544',
  city: 'Dhaka, Bangladesh',
} as const;

/** wa.me link with an optional ready-made message. */
export function whatsappUrl(message?: string): string {
  return `https://wa.me/${CONTACT.whatsapp}${message ? `?text=${encodeURIComponent(message)}` : ''}`;
}
