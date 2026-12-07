type DocxPreviewProps = {
  viewerUrl: string;
  name: string;
};

/**
 * The fallback for an Office file the server could not render to PDF:
 * Microsoft's online viewer, filling the preview body edge to edge.
 */
export function DocxPreview({ viewerUrl, name }: DocxPreviewProps) {
  return (
    <iframe
      src={viewerUrl}
      className="block h-full w-full border-0 bg-muted/30"
      title={name}
      sandbox="allow-scripts allow-same-origin allow-popups allow-forms"
    />
  );
}
