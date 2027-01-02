/**
 * A conversation's PDF, its Mermaid diagrams included. The PDF is made on the
 * backend, which has no Mermaid: it says which diagrams the chosen messages
 * hold, this browser draws them, and the export carries the pictures.
 */
import { downloadConversationPdfExport, getPdfDiagrams } from "@/shared/lib/api";
import { drawPdfDiagrams } from "@/shared/lib/diagram-export";
import type { ConversationShareMode, PdfDiagramImage } from "@/shared/lib/types";

export async function downloadConversationPdf(
  userId: string,
  conversationId: string,
  messageId: string,
  mode: ConversationShareMode,
  branchPath?: string[],
): Promise<void> {
  let pictures: PdfDiagramImage[] = [];
  try {
    pictures = await drawPdfDiagrams(
      await getPdfDiagrams(userId, conversationId, messageId, mode, branchPath),
    );
  } catch {
    // Without the pictures the PDF shows each diagram's text, which is better than no PDF.
  }
  await downloadConversationPdfExport(userId, conversationId, messageId, mode, branchPath, pictures);
}
