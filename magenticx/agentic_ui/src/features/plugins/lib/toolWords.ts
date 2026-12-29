/**
 * A service's own tool name in words: `search_threads` → `Search threads`,
 * `addComment` → `Add comment`. The names are the service's, in English.
 */
export const toolWords = (name: string): string => {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_.]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
