/**
 * The marks of the identity providers (IdPs) magenticX supports, for their sign-in
 * buttons and the sign-in methods in Settings → Security.
 *
 * Written here rather than taken from Lucide, which carries no brand logos.
 * Keycloak, Authentik, Authelia, AWS and Oracle come from Simple Icons
 * (`react-icons/si`). Zitadel is not in it, so its mark is Zitadel's own logo
 * (the one its console serves) drawn inline, its white lines in the text colour
 * so it reads on a light face too. Google's is its standard four-colour "G",
 * which Google's sign-in branding rules require on a "Sign in with Google" button. The marks sit bare inside a button, the way Microsoft's
 * squares do, so every provider's button looks like Microsoft's.
 */
import { useId } from "react";
import { KeyRound } from "lucide-react";
import { SiAmazonwebservices, SiAuthelia, SiAuthentik, SiKeycloak, SiOracle } from "react-icons/si";

import { MicrosoftLogo } from "@/shared/ui/microsoft-logo";
import { IDP_MARK_COLOR, type IdpBrand } from "@/shared/lib/idpBrands";
import { cn } from "@/shared/lib/utils";


/** The marks Simple Icons carries. */
const SIMPLE_ICON_MARKS = {
  keycloak: SiKeycloak,
  authentik: SiAuthentik,
  authelia: SiAuthelia,
  aws: SiAmazonwebservices,
  oracle: SiOracle,
} as const;

/** Google's standard "G" in its four colours (Google's brand colours, not theme tokens). */
function GoogleLogo({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 48 48" aria-hidden="true" focusable="false">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/**
 * Zitadel's mark: six triangles in its orange-to-magenta gradient around a
 * "Z" arrow drawn in the text colour. `useId` keeps the gradient
 * ids unique when several are on one page.
 */
function ZitadelLogo({ className }: { className?: string }) {
  const id = useId().replace(/:/g, "");
  const tri = "M212.517,110L200.392,110L190,92L179.608,110L167.483,110L190,71L212.517,110Z";
  const small = "M139.622,117L149,142L130.244,142L139.622,117Z";
  const grad = (n: number, m: string) => (
    <linearGradient key={n} id={`${id}g${n}`} x1="0" y1="0" x2="1" y2="0" gradientUnits="userSpaceOnUse" gradientTransform={m}>
      <stop offset="0" stopColor="#FF8F00" />
      <stop offset="1" stopColor="#FE00FF" />
    </linearGradient>
  );
  const dot = (x: number, y: number) => (
    <g transform={`matrix(4.96737,-1.14029,1.331,4.25561,${x},${y})`}>
      <circle cx="1496" cy="1004" r="7" fill="currentColor" />
    </g>
  );
  return (
    <svg className={className} viewBox="0 0 467 467" aria-hidden="true" focusable="false">
      <defs>
        {grad(1, "matrix(-41.5984,155.247,-155.247,-41.5984,201.516,76.8392)")}
        {grad(2, "matrix(155.247,-41.5984,41.5984,155.247,110.08,195.509)")}
        {grad(3, "matrix(-113.649,-113.649,113.649,-113.649,258.31,215.618)")}
        {grad(4, "matrix(-155.247,41.5984,-41.5984,-155.247,220.914,144.546)")}
        {grad(5, "matrix(-113.649,113.649,113.649,113.649,206.837,124.661)")}
        {grad(6, "matrix(-41.5984,-155.247,-155.247,41.5984,152.054,262.8)")}
      </defs>
      <g transform="matrix(0.564847,0,0,0.659318,-1282.85,0)">
        <g transform="matrix(4.96737,-1.14029,1.331,4.25561,-5923.46,-2258.26)">
          <path d="M1493.5,1056.38L1493.5,1037L1496.5,1037L1496.5,1061.62L1426.02,1020.38L1496.5,979.392L1496.5,1004L1493.5,1004L1493.5,984.608L1431.98,1020.39L1493.5,1056.38Z" fill="currentColor" />
        </g>
        <g transform="matrix(31.0036,0,0,15.0393,-397275,-666.457)">
          <g transform="matrix(-0.0429306,-0.282967,0.160219,-0.0758207,12884.5,137.392)"><path d={tri} fill={`url(#${id}g1)`} /></g>
          <g transform="matrix(0.160219,0.0758207,-0.0429306,0.282967,12878.9,10.8747)"><path d={tri} fill={`url(#${id}g2)`} /></g>
          <g transform="matrix(-0.117289,0.207146,-0.117289,-0.207146,12943.8,65.7)"><path d={tri} fill={`url(#${id}g3)`} /></g>
          <g transform="matrix(-0.160219,-0.0758207,0.0429306,-0.282967,12917.4,132.195)"><path d={small} fill={`url(#${id}g4)`} /></g>
          <g transform="matrix(-0.117289,0.207146,0.117289,0.207146,12897.8,5.87512)"><path d={small} fill={`url(#${id}g5)`} /></g>
          <g transform="matrix(-0.0429306,-0.282967,-0.160219,0.0758207,12936.8,97.6441)"><path d={small} fill={`url(#${id}g6)`} /></g>
        </g>
        {dot(-5928.43, -2257.12)}
        {dot(-5884.5, -2116.69)}
        {dot(-5855.22, -2023.06)}
        {dot(-6234.47, -2112.14)}
        {dot(-5957.71, -2350.75)}
        <g transform="matrix(4.96737,-1.14029,1.16463,3.72366,-5770.62,-677.495)">
          <path d="M1500.86,762.056C1500.86,762.056 1499.86,760.4 1503.09,757.456C1504.91,755.797 1507.33,754.151 1509.98,752.255C1514.82,748.79 1520.68,744.94 1526.52,741.049C1531.45,737.766 1536.38,734.479 1540.82,731.68C1544.52,729.349 1547.85,727.296 1550.54,725.8C1551.07,725.506 1551.6,725.329 1552.05,725.029C1554.73,723.257 1556.85,724.968 1556.85,724.968L1552.23,716.282C1552.23,716.282 1551.99,719.454 1550,720.997C1549.57,721.333 1549.15,721.741 1548.67,722.12C1546.2,724.053 1542.99,726.344 1539.39,728.867C1535.06,731.898 1530.13,735.166 1525.19,738.438C1519.35,742.314 1513.52,746.234 1508.49,749.329C1505.74,751.023 1503.28,752.577 1501.13,753.598C1497.99,755.086 1495.28,753.617 1495.28,753.617L1500.86,762.056Z" fill="currentColor" />
        </g>
        <g transform="matrix(4.96737,-1.14029,-1.16463,-3.72366,-3997,4993.28)">
          <path d="M1496.1,754.362C1496.1,754.362 1497.2,755.607 1501.13,753.598C1503.25,752.509 1505.74,751.023 1508.49,749.329C1513.52,746.234 1519.35,742.314 1525.19,738.438C1530.13,735.166 1534.94,731.832 1539.27,728.802C1542.87,726.279 1549.36,722.059 1549.81,721.75C1552.75,719.73 1552.18,718.196 1552.18,718.196L1555.28,724.152C1555.28,724.152 1553.77,722.905 1551.37,724.681C1550.93,725.006 1544.52,729.349 1540.82,731.68C1536.38,734.479 1531.45,737.766 1526.52,741.049C1520.68,744.94 1514.82,748.79 1509.98,752.255C1507.33,754.151 1504.89,755.771 1503.09,757.456C1499.47,760.841 1501.26,763.283 1501.26,763.283L1496.1,754.362Z" fill="currentColor" />
        </g>
      </g>
    </svg>
  );
}

/**
 * A provider's mark, bare: Microsoft's squares, Google's "G" and Zitadel's
 * gradient in their own colours, Authentik and Oracle in theirs, the others in the text colour around
 * them; a neutral key for an IdP without a brand. `className` sizes it.
 */
export function IdpMark({ brand, className }: { brand: IdpBrand | null; className?: string }) {
  if (brand === "microsoft") return <MicrosoftLogo className={className} />;
  if (brand === "zitadel") return <ZitadelLogo className={cn("scale-[1.35]", className)} />;
  if (brand === "google") return <GoogleLogo className={className} />;
  // AWS's mark is a wide wordmark: scaled up so it reads at the size of the others.
  if (brand === "aws") return <SiAmazonwebservices className={cn("scale-[1.3]", className)} aria-hidden="true" />;
  if (!brand) return <KeyRound className={className} aria-hidden="true" />;
  const Mark = SIMPLE_ICON_MARKS[brand];
  const color = IDP_MARK_COLOR[brand];
  return <Mark className={className} aria-hidden="true" style={color ? { color } : undefined} />;
}

/** A provider's mark on a small neutral tile: the rows of Settings → Security. */
export function IdpTile({ brand, className }: { brand: IdpBrand | null; className?: string }) {
  return (
    <span aria-hidden className={cn("grid shrink-0 place-items-center rounded-lg bg-muted text-foreground", className)}>
      <IdpMark brand={brand} className="size-4" />
    </span>
  );
}
