/**
 * The browser and the system in plain words ("Chrome 143, Windows 11"), for a
 * bug report: enough to repeat the bug, nothing that tells one person
 * from another. Product names, so the same in every language.
 */

/** Chromium's own answer, which its user agent string no longer holds (Windows 11 still says "10.0"). */
type UserAgentData = {
  getHighEntropyValues?: (hints: string[]) => Promise<{ platformVersion?: string }>;
};

/** In this order: every one of these also claims to be Chrome or Safari. */
const BROWSERS: readonly (readonly [name: string, version: RegExp])[] = [
  ["Edge", /Edg(?:A|iOS)?\/(\d+)/],
  ["Opera", /OPR\/(\d+)/],
  ["Samsung Internet", /SamsungBrowser\/(\d+)/],
  ["Firefox", /(?:Firefox|FxiOS)\/(\d+)/],
  ["Chrome", /(?:Chrome|CriOS)\/(\d+)/],
  ["Safari", /Version\/(\d+(?:\.\d+)?).*Safari/],
];

function browserOf(agent: string): string {
  for (const [name, version] of BROWSERS) {
    const found = version.exec(agent);
    if (found) return `${name} ${found[1]}`;
  }
  return "Unknown browser";
}

function systemOf(agent: string, touchPoints: number, platformVersion: string | undefined): string {
  const major = Number.parseInt(platformVersion ?? "", 10);
  const numbered = (name: string) => (major > 0 ? `${name} ${major}` : name);
  // Chromium counts Windows its own way: 13 and above is Windows 11.
  if (/Windows/.test(agent)) return major >= 13 ? "Windows 11" : major > 0 ? "Windows 10" : "Windows";
  const ios = /(?:iPhone|iPad).*? OS (\d+)[_.](\d+)/.exec(agent);
  if (ios) return `${agent.includes("iPad") ? "iPadOS" : "iOS"} ${ios[1]}.${ios[2]}`;
  // An iPad asks for desktop pages as a Mac; only its screen gives it away.
  if (/Macintosh/.test(agent)) return touchPoints > 1 ? "iPadOS" : numbered("macOS");
  if (/Android/.test(agent)) return numbered("Android");
  if (/CrOS/.test(agent)) return "ChromeOS";
  return /Linux/.test(agent) ? "Linux" : "Unknown system";
}

export async function describeDevice(): Promise<string> {
  const { userAgent, maxTouchPoints } = navigator;
  const data = (navigator as Navigator & { userAgentData?: UserAgentData }).userAgentData;
  let platformVersion: string | undefined;
  try {
    platformVersion = (await data?.getHighEntropyValues?.(["platformVersion"]))?.platformVersion;
  } catch {
    // The browser would rather not say: the user agent string has to do.
  }
  return `${browserOf(userAgent)}, ${systemOf(userAgent, maxTouchPoints, platformVersion)}`;
}
