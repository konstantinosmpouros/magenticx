/**
 * The deliverables of a folded answer group (an orchestrator's reply plus the
 * wake-ups of its background tasks), drawn together by the group's head under
 * its one "Worked for …" row: each member's presented files and charts, in
 * order, each with the message it belongs to (a tile reconciles to that
 * message's attachment). Drawn here rather than by each member in its own
 * place, so files presented by different messages of the group, with nothing
 * visible between them, share one wrapping row of tiles instead of stacking
 * one per message.
 */
import { Fragment } from "react";

import type { AttachmentOut, MessageOut, TimelineBlock } from "@/shared/lib/types";
import { artifactRuns } from "@/features/chat/lib/artifactRuns";
import { ArtifactTileRow } from "./ArtifactCard";
import { BLOCK_REGISTRY, type BlockRenderContext } from "./block-registry";

export type DeliverableItem = { block: TimelineBlock; message: MessageOut };

type DeliverableFlowProps = {
  items: DeliverableItem[];
  onDownloadAttachment?: (attachment: AttachmentOut, message: MessageOut) => void;
  onLoadAttachment?: (attachment: AttachmentOut, message: MessageOut) => Promise<Blob>;
  onPreviewAttachment?: (attachment: AttachmentOut, message: MessageOut) => void;
};

const NOOP = () => {};

export function DeliverableFlow({
  items,
  onDownloadAttachment,
  onLoadAttachment,
  onPreviewAttachment,
}: DeliverableFlowProps) {
  // A deliverable reads only its message and the attachment handlers; the
  // rest of the context is for the steps, which never reach here.
  const render = ({ block, message }: DeliverableItem) => {
    const ctx: BlockRenderContext = {
      runId: message.id,
      subagentIndex: 0,
      isLiveActive: false,
      isStreaming: false,
      open: false,
      onOpenChange: NOOP,
      message,
      onDownloadAttachment,
      onLoadAttachment,
      onPreviewAttachment,
    };
    return <Fragment key={`${message.id}:${block.id}`}>{BLOCK_REGISTRY[block.kind](block, ctx)}</Fragment>;
  };

  return (
    <>
      {artifactRuns(items, (item) => item.block).map((run) =>
        run.kind === "single" ? (
          render(run.item)
        ) : (
          <ArtifactTileRow key={`artifacts:${run.items[0].message.id}:${run.items[0].block.id}`}>
            {run.items.map(render)}
          </ArtifactTileRow>
        ),
      )}
    </>
  );
}
