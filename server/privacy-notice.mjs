// Public location of the privacy information shown to invitees before they
// enter any data.
//
// The link is published only when PRIVACY_NOTICE_URL points at the real,
// published notice. There is deliberately no default: /privacy answers 503
// while the in-app notice is not publishable, and no other page of this
// installation is an informativa, so linking one of them would present a page
// that is not a notice as if it were. Until the URL is configured the
// invitation flow states that the notice must be requested from the
// administrator, which is honest and cannot be mistaken for the notice itself.
//
// An invalid or non-http(s) value is treated as absent.
export function privacyNoticeUrl(env = process.env) {
  const configured = typeof env.PRIVACY_NOTICE_URL === 'string' ? env.PRIVACY_NOTICE_URL.trim() : '';
  if (!configured) return '';
  try {
    const url = new URL(configured);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return url.href;
  } catch {
    return '';
  }
}
