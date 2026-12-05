// Public location of the privacy information shown to invitees before they
// enter any data. It must be a page that is readable without authentication and
// without the in-app notice: /privacy answers 503 while the notice is not
// publishable, so the invitation flow points at the documentation site.
//
// PRIVACY_NOTICE_URL overrides the location for installations that publish
// their own notice. An invalid or non-http(s) value is treated as absent: the
// link is then omitted instead of pointing somewhere unusable.
const DEFAULT_NOTICE = {
  it: 'https://as76.github.io/SiteAssistant/amministrazione/privacy-responsabilita/',
  en: 'https://as76.github.io/SiteAssistant/en/amministrazione/privacy-responsabilita/',
};

export function privacyNoticeUrl(locale = 'en', env = process.env) {
  const configured = typeof env.PRIVACY_NOTICE_URL === 'string' ? env.PRIVACY_NOTICE_URL.trim() : '';
  const candidate = configured || DEFAULT_NOTICE[locale === 'it' ? 'it' : 'en'];
  if (!candidate) return '';
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    return url.href;
  } catch {
    return '';
  }
}
