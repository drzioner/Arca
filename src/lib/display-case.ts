/** A bank's ALL-CAPS text in title case for reading; anything with a lowercase letter is
 *  somebody's own wording and is left as it is. Display only: matching uses the original. */
export function displayCase(text: string): string {
  if (/\p{Ll}/u.test(text)) return text;
  return text.toLowerCase().replace(/(^|[\s*.\-/(])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase());
}
