/**
 * The public contact address, in one place. Pages write the word CONTACT_EMAIL; the build puts the
 * address in its place, on the page (the remark plugin below) and in the plain Markdown files.
 */
export const contactEmail = 'kostasbouros@hotmail.gr';

/** @param {string} text */
export const withContact = (text) => text.replaceAll('CONTACT_EMAIL', contactEmail);

/** Fills in the address in the text and the links of a page. */
export function remarkContact() {
  /** @param {any} node */
  const visit = (node) => {
    if (typeof node.value === 'string') node.value = withContact(node.value);
    if (typeof node.url === 'string') node.url = withContact(node.url);
    node.children?.forEach(visit);
  };
  return visit;
}
