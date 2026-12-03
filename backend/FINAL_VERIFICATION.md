# WorkPulse verification — 2026-12-03

## Results

Reviewed the frontend, backend and Windows Agent together. Active test suites,
configuration and dependencies remain, following the clarified cleanup request.
No live migration, employee-data deletion, Git commit or push was performed.

| Check | Observed result |
|---|---|
| Backend tests | 163 PASS, 0 FAIL |
| Agent tests | 234 PASS, 0 FAIL |
| Frontend unit tests | 10 PASS, 0 FAIL |
| Playwright desktop/mobile tests | 28 PASS, 0 FAIL |
| Frontend lint and production build | PASS |
| Backend and frontend full npm audits | 0 findings each, including dev dependencies |
| Express health/auth/404 smoke | Valid JSON: 200 / 401 / 404 |
| Compiled GUI and error logging | PASS; visible window/tray, PAUSED, no console |
| Isolated installer, shortcut and uninstall checks | PASS on Windows 11 build 26200 |
| Windows 10 execution | NOT TESTED |

The 435 automated cases include isolated HTTP, database, Socket.IO, Agent and
browser tests. Employee browser tests were also repeated after consolidating role
constants. Existing live read-only checks confirmed uploaded Agent aggregates can
be queried by backend analytics. These checks do not establish a bug-free system
or substitute for intended-volume production testing.

## Session changes

The dashboard no longer logs out after five minutes of inactivity. Existing
rotating refresh tokens renew before access expiry; tab-scoped sessions are
verified on reload. Offline retry does not impose an inactivity logout.

The Agent stores both access and refresh credentials only in Windows Credential
Manager. Renewal uses the actual backend refresh contract on the existing control
worker. Normal renewal preserves tracking state. An expired access token during
an outage grants no tracking authorization; recovery after a pause requires
explicit Resume. Late refresh responses cannot undo logout. An old access-only
cache requires one fresh sign-in after installing this update.

Backend signature checks, expiration, revocation, refresh rotation and maximum
session lifetime remain enforced. AUTH_REFRESH_SECONDS defaults to 604800 seconds
(seven days). This change does not create permanent credentials. Agent renewal
lead and retry delays are centralized configuration values. No schema change was
needed. Manual logout, password changes and revoked sessions still require login.

## Other fixes and unused-code cleanup

- Disabled working days accept empty times; enabled days require valid times.
  Settings form validation follows the same rule.
- Agent remote policy rejects missing timezone and malformed schedules. Paused
  messaging explains allowed days. Finished failed workers permit explicit
  restart after safe cleanup; manual stop never silently resumes tracking.
- UUID normalization rejects case-variant duplicates in bulk employee operations.
- Invalid system configuration errors do not echo private values. Dashboard date
  labels match the rolling reporting period.
- Preserved API polling/readiness fixes, including employee directory refresh and
  authentication-storage diagnostics.
- Consolidated role mappings in Frontend/src/config/roles.js and removed unused
  Frontend/src/data/employees.js. Removed unused direct PostCSS/autoprefixer
  dependencies and unused Python Socket.IO-stack requirement pins. Transitive
  build dependencies and used test/performance tools remain; the existing Python
  virtual environment was not pruned.
- Updated compatible npm dependencies and scoped ws/minimatch overrides. Both
  full audits returned zero findings. No forced major downgrade was used.

## Coverage and security

The inventory test verifies all 99 documented HTTP method/path pairs against
reports/api-document-manifest.json and detects duplicate routes. Seven documented
server events remain covered: employee:status, dashboard:stats, activity:update,
device:online, device:offline, notification:new and settings:updated. Existing
Postman artifacts and their required fixtures remain. Postman/Newman execution
was not performed in this review.

Tests cover JWT/refresh/logout, RBAC and Manager scope, CRUD, device authentication,
upload idempotency, analytics, CSV/PDF reports, settings, notifications, audit
access, validation and errors. Agent tests cover anonymous counters, durations,
idle handling, offline queueing, policy and listener lifecycle.

A scan of 179 tracked production JS/Python files found no candidate embedded
secrets. Backend .env is ignored. Tests cover credential hashing, safe logging,
parameterized persistence, RLS denial, rate limits, CSV formula escaping and
server-owned socket scopes. This is not an independent penetration test.

Existing tables/RPCs remain those defined in migrations 001–007: auth,
employee/profile, department, consent, device, activity, application usage,
summary/reporting and system data. Refer to SQL for exact columns, constraints,
indexes and RLS. No table or productivity formula was introduced;
productivity_score remains null pending an approved business rule.

## Release and rollout

The one-folder GUI build uses agent/packaging/WorkPulseAgent-gui.spec and
agent/start_agent.py. It was built and tested before Inno Setup compilation.

- Installer: agent/release/WorkPulseAgentSetup.exe
- Version: 1.0.0; WorkPulse publisher display name is provisional, unsigned.
- SHA-256: 5f59ee21219791f1bcacc9db1fe04a43789993396e7405b7bcbac83208e74505
- Compilation evidence: agent/release/build-report.json
- Install evidence: agent/release/verification.json
- GUI evidence: agent/reports/desktop-windowed-results.json

The isolated current-user installation verified runtime dependencies, privacy
notice, Start Menu/desktop shortcuts, paused GUI/tray launch, uninstall and
retention of a synthetic data file. The existing employee installation was not
replaced and monitoring was not started. Elevated Program Files installation,
a clean machine and Windows 10 remain NOT TESTED.

Restart the backend after dependency updates, then reload/rebuild the frontend.
Exit the old Agent yourself, install this release and sign in once to securely
save the refresh credential. Consent, authorization, working-hours policy and
emergency stop remain in force.

Remaining deployment checks include verified SMTP delivery, actual HTTPS release
hosting, Windows 10/clean-machine acceptance and intended-volume load testing.
SQL aggregation, bounded/idempotent batches, pagination, CSV backpressure and
multipage PDF tests pass; production throughput was not benchmarked here.
