// ------------------------------------------------------
// Profile panel types
// ------------------------------------------------------

// Profile panel — a documentation/support entry on the Help tab.
export type HelpCard = {
  title: string;
  desc: string;
  href?: string;
  external?: boolean;
};

// Profile panel — a single label/value row rendered inside InfoRowsCard.
export type InfoRow = {
  label: string;
  value: string;
  hint?: string;
};
