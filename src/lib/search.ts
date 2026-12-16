/** Text as the search compares it: no case and no accents, so "celik", "çelik" and "Çelik" are one word. */
export function foldForSearch(text: string): string {
  // Split into letter and accent, then the accents go; a name typed either way on a Mac folds the same.
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}
