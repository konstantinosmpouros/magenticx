/**
 * Microsoft's brand mark (the 4-colour squares).
 *
 * Written from scratch on purpose: Lucide carries no brand logos, and
 * Microsoft's sign-in branding guidelines require their own mark, so this is an
 * inline SVG rather than a Lucide icon. Its colours are Microsoft's, not the
 * app's theme, which is why they are fixed values and not semantic tokens. Used
 * by the sign-in page and by Settings → Security's sign-in methods.
 */
export function MicrosoftLogo({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 21 21" aria-hidden="true" focusable="false">
      <rect x="1" y="1" width="9" height="9" fill="#F25022" />
      <rect x="11" y="1" width="9" height="9" fill="#7FBA00" />
      <rect x="1" y="11" width="9" height="9" fill="#00A4EF" />
      <rect x="11" y="11" width="9" height="9" fill="#FFB900" />
    </svg>
  );
}
