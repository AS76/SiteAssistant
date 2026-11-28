// Node 24 resolves an explicit `tests/` argument through this directory entry.
// Keep one direct import per suite. CI checks this list with check-discovery.mjs.
import './domain.test.mjs';
import './api.test.mjs';
import './diary-api.test.mjs';
import './diary-retroactive.test.mjs';
import './pg-storage.test.mjs';
import './migrations.test.mjs';
import './db-open.test.mjs';
import './physical-types.test.mjs';
import './operational-day.test.mjs';
import './increment-4-http.test.mjs';
import './repository.test.mjs';
import './parity.test.mjs';
import './server.test.mjs';
import './server-bind.test.mjs';
import './schema.test.mjs';

import './auth.test.mjs';
import './auth-bypass.test.mjs';
import './login-rate-limit.test.mjs';
import './responsibles.test.mjs';
import './limits.test.mjs';
import './auth-schema.test.mjs';
import './create-user.test.mjs';
import './secure-cookie.test.mjs';

import './signup.test.mjs';
import './signup-schema.test.mjs';
import './signup-decision.test.mjs';
import './invitations.test.mjs';
import './roles-demo-user.test.mjs';
import './stats.test.mjs';
import './auth-mail.test.mjs';
import './mail-relay.test.mjs';
import './attachments.test.mjs';
import './attachment-evidence.test.mjs';
import './attachments-schema.test.mjs';
import './s3.test.mjs';
import './wbs.test.mjs';
import './wbs-operational.test.mjs';
import './wbs-upgrade.test.mjs';
import './hr.test.mjs';
import './site-progress.test.mjs';
import './deviations.test.mjs';
import './deviation-reconciliation.test.mjs';
import './deviation-registry.test.mjs';
import './deviation-registry.pg.test.mjs';
import './time-bookings.test.mjs';
import './booking-hours.test.mjs';
import './cost-impacts.test.mjs';
import './increment-17-progress-types.test.mjs';
import './progress-verification-conflict.test.mjs';
import './progress-curve.test.mjs';
import './xlsx.test.mjs';
import './xlsx-write.test.mjs';
import './import-template.test.mjs';
import './assistant.test.mjs';
import './assistant-toggle.test.mjs';
import './assistant-suggestions.test.mjs';
import './assistant-usage.test.mjs';
import './language.test.mjs';
import './planning-import.test.mjs';
import './planning-import-retention.test.mjs';
import './retention.test.mjs';
import './import-mappings.test.mjs';
import './offline.test.mjs';

import './task-verification-ui.test.mjs';
import './increment-16-ui.test.mjs';
import './increment-25-today.test.mjs';
import './view-settings.test.mjs';
import './account-settings-ui.test.mjs';
import './saved-views-ui.test.mjs';
import './dialog-ui.test.mjs';

import './report.test.mjs';
import './reporting.test.mjs';
import './reporting-ui.test.mjs';
import './earned-value.test.mjs';

import './tools.test.mjs';
import './tools-ui.test.mjs';
import './certifications.test.mjs';
import './static-dev.test.mjs';
import './hse.test.mjs';
import './audit.test.mjs';
import './audit-ui.test.mjs';
import './hse-ui.test.mjs';

import './dashboard-layouts.test.mjs';
import './dashboard-coverage.test.mjs';
import './module-access.test.mjs';
import './workforce-permissions.test.mjs';
import './date-fields-ui.test.mjs';
import './desktop-navigation.test.mjs';
import './increment-40-ui.test.mjs';

import './increment-41-ui.test.mjs';

import './site-jurisdiction.test.mjs';
import './site-registry.test.mjs';
import './site-registry-pg.test.mjs';
import './tool-reconciliation.test.mjs';
import './task-reconciliation.test.mjs';
import './task-reconciliation.pg.test.mjs';
import './site-timezone.test.mjs';
import './checklists.test.mjs';
import './hse-assets.test.mjs';
import './places-assets.test.mjs';
import './places-ui.test.mjs';
import './places-read.test.mjs';
import './places-c01a.test.mjs';
import './task-locations.test.mjs';
import './assets-ui.test.mjs';
import './assets-read.test.mjs';
import './assets-write-contract.test.mjs';
import './assets-install.test.mjs';
import './assets-replacement.test.mjs';
import './assets-history.test.mjs';
import './hse-inspections.test.mjs';
import './increment-42-ui.test.mjs';
import './increment-43-ui.test.mjs';
import './increment-44-ui.test.mjs';
import './increment-45-ui.test.mjs';
import './increment-46-ui.test.mjs';

import './render-core-resources.test.mjs';
import './purchase-orders.test.mjs';
import './purchase-orders-ui.test.mjs';
import './packages.test.mjs';
import './shipments.test.mjs';

import './webauthn.test.mjs';
import './webauthn-schema.test.mjs';
import './webauthn-ui.test.mjs';

import './identity-evidence.test.mjs';
import './seed-northline.test.mjs';
import './demo-seed-classification.test.mjs';
import './demo-seed-safety.test.mjs';

import './demo-notice-ui.test.mjs';
import './privacy.test.mjs';
import './privacy-notice.test.mjs';
import './retention-auth-events.test.mjs';
import './demo-identity-hygiene.test.mjs';
import './ux-76-dates.test.mjs';
