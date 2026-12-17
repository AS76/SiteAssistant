// Shared privacy fixtures for onboarding tests.
//
// The controller, the contact and the review metadata are synthetic and
// fictional: no real person, address or account appears here. `approved` is the
// state that opens onboarding, and only together with an HTTPS notice URL.

export const NOTICE_URL = 'https://invite.example.invalid/privacy';

export function approvedPrivacyConfig() {
  return {
    notice: {
      state: 'approved', scope: 'instance', version: '1.0-synthetic', changeClass: 'editorial', approvedBy: 'Synthetic reviewer',
      approvedAt: '2026-11-24', reviewRef: 'TEST-SYNTHETIC-ONBOARDING',
    },
    updatedAt: '2026-11-25',
    operator: {
      name: 'Synthetic Controller', address: 'Fictional postal address', privacyEmail: 'privacy@controller.test',
    },
    purposes: [{ purpose: 'Manage synthetic accounts', legalBasis: 'Synthetic contract basis' }],
    legalBases: ['Synthetic contract basis'],
    services: [],
    retention: { signupRequests: { period: '30 days', basis: 'Synthetic review window' } },
    rights: 'Synthetic rights description',
    complaintAuthority: 'Fictional supervisory authority',
  };
}

// Same complete notice with another state. An unknown or absent state degrades
// to `example` inside the validator, which is exactly what the gate must see.
export function privacyConfigIn(state) {
  return { ...approvedPrivacyConfig(), notice: { ...approvedPrivacyConfig().notice, state } };
}

// Set PRIVACY_NOTICE_URL for one test and restore the previous value afterwards.
// A `null` URL removes the variable instead of setting it.
export function useNoticeUrl(t, url = NOTICE_URL) {
  const previous = process.env.PRIVACY_NOTICE_URL;
  if (url === null) delete process.env.PRIVACY_NOTICE_URL;
  else process.env.PRIVACY_NOTICE_URL = url;
  t.after(() => {
    if (previous === undefined) delete process.env.PRIVACY_NOTICE_URL;
    else process.env.PRIVACY_NOTICE_URL = previous;
  });
}
