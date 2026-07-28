// Mail clients (Gmail, Outlook, Apple Mail, Thunderbird) append the entire
// quoted original message below a reply. Left untouched, that means our own
// outbound template comes straight back into the ticket thread as if it were
// part of the customer's new message. These strip the quoted portion so only
// the newly-typed text is ingested. Best-effort: an unrecognized client falls
// through untouched rather than risk cutting real content.

const HTML_QUOTE_MARKERS = [
  /<div[^>]+class="[^"]*gmail_quote[^"]*"[^>]*>/i, // Gmail
  /<div[^>]+id="divRplyFwdMsg"[^>]*>/i, // Outlook desktop/web
  /<div[^>]+id="mail-editor-reference-message-container"[^>]*>/i, // Outlook.com
  /<div[^>]+class="[^"]*moz-cite-prefix[^"]*"[^>]*>/i, // Thunderbird
  /<blockquote[^>]+type="cite"[^>]*>/i, // Apple Mail / generic
];

// "On <date>, <name> wrote:" quote-header line that precedes the quoted body
// in plain-text replies. Add a language variant here as customers on that
// Gmail/Outlook locale start showing up (currently: English, Turkish).
const TEXT_QUOTE_HEADER = /^.{0,150}?(wrote:|yazdı:)\s*$/im;

export function stripQuotedReplyHtml(html: string): string {
  for (const marker of HTML_QUOTE_MARKERS) {
    const match = html.match(marker);
    if (match?.index !== undefined) return html.slice(0, match.index).trim();
  }
  return html;
}

export function stripQuotedReplyText(text: string): string {
  const match = text.match(TEXT_QUOTE_HEADER);
  if (match?.index !== undefined) return text.slice(0, match.index).trim();
  return text;
}
