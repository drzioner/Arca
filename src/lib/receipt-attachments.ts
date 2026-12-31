// Resolution of the two independent receipt slots: a photographed receipt and an
// official DIAN invoice PDF. Pure TypeScript, safe for both client and server.

/** True for a legacy PDF stored in transactions.receipt_url (before 1.65.0). */
export function isPdfReceiptUrl(url: string | null | undefined): boolean {
  return !!url && /\.pdf(\?|$)/i.test(url);
}

/**
 * A PDF uploaded before 1.65.0 lives in receipt_url; newer ones live in receipt_pdf_url.
 * The dedicated PDF slot wins, so legacy rows keep working without a data migration.
 */
export function resolveReceiptAttachments(
  receiptUrl?: string | null,
  receiptPdfUrl?: string | null,
): { activeImageUrl: string | null; activePdfUrl: string | null; hasImage: boolean; hasPdf: boolean } {
  const activeImageUrl = receiptUrl && !isPdfReceiptUrl(receiptUrl) ? receiptUrl : null;
  const legacyPdfUrl = receiptUrl && isPdfReceiptUrl(receiptUrl) ? receiptUrl : null;
  const activePdfUrl = receiptPdfUrl || legacyPdfUrl;
  return {
    activeImageUrl,
    activePdfUrl,
    hasImage: !!activeImageUrl,
    hasPdf: !!activePdfUrl,
  };
}
