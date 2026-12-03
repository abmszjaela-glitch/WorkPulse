# Foreground activity agent

From the repository root, open the desktop, sign in and explicitly start tracking:

```powershell
.\agent\venv\Scripts\python.exe agent/start_agent.py
```

Importing a module does not start tracking. The low-level `ActivityAgent` requires
an explicit authorization callback; without one it stays paused and starts no
listeners. The desktop supplies a callback bound to the verified employee and
checks expiry on every input/foreground privacy gate. A cached token or a visible
Start button is never sufficient authorization.

The agent announces when tracking starts, prints cumulative mouse movement,
mouse click and anonymous key press counts with `ACTIVE`/`IDLE` status and the
current foreground process name, and prints a final summary on normal shutdown.
It stores no window titles, document names, URLs, coordinates, individual keys,
typed text or screenshots. Tracking totals stay in memory; authentication uses
the backend, while activity uploads remain unconnected. No persistent tracking
files, services or autostart entries are created by starting a session.

Set `TRACKING_INTERVAL`, `IDLE_THRESHOLD`, and `ACTIVE_WINDOW_INTERVAL` environment
variables (seconds) before launch to override the defaults in `config/config.py`.
Foreground detection uses the existing Windows `pywin32` and `psutil` dependencies.
It checks the foreground handle, resolves the process ID, and reads only the
process name. Inaccessible or terminated processes yield `Unavailable`.

`ActiveWindowTracker.get_active_app()` returns the current process name or `None`.
`get_snapshot()` returns an immutable name/monotonic-start-time pair. The start
time changes when a different app is observed; switching windows within the same
application does not reset it. Only the current snapshot is retained. Polling can
miss changes shorter than its interval, and app changes do not reset input idle
timing.

Press **Ctrl+C** to request shutdown. The CLI also handles SIGTERM. Embedded
callers can use `ActivityAgent.stop()` to interrupt the reporting wait. Both
listeners are stopped in cleanup, including when startup or reporting fails.
Listener shutdown is bounded; failures are reported with a nonzero exit code.
Forced process termination or operating-system failure cannot guarantee cleanup.

`ActivityAgent.run()` blocks the calling thread and creates no reporting thread.
The foreground tracker has one explicitly started, interruptible polling worker
which is stopped during the same cleanup as both input listeners. Create a new
agent instance for a fresh run after stopping an existing instance.

## Application usage durations

The foreground agent also starts `AppUsageTracker`, which reuses foreground
observations without creating an additional thread. Console summaries show
cumulative active seconds per process name. Only app names and numeric duration
totals are exposed; the tracker does not store a window/input timeline.

- `get_usage_summary()` returns seconds accumulated in the current interval.
- `get_usage_summary(cumulative=True)` returns lifetime totals across resets.
- `reset_interval()` atomically returns completed interval totals and clears that
  interval, retaining lifetime totals and splitting ongoing usage at the reset.
- `stop()` finalizes usage and unsubscribes without stopping dependencies it does
  not own. The foreground agent stops all dependencies during its normal cleanup.

All elapsed calculations use monotonic time. The shared activity state maintains
an aggregate active-time clock, so idle gaps remain excluded even if input resumes
between summary calls. The clock uses the configured `IDLE_THRESHOLD` for the
session; restart the agent to change that threshold. Unknown/inaccessible app
periods are not assigned to another app. Attribution follows observed foreground
changes and therefore has the same polling resolution as `ActiveWindowTracker`.

## Interval activity summaries

`ActivityCalculator` is started by the foreground agent and checked by its existing
reporting loop. It adds no worker thread. The interval uses `TRACKING_INTERVAL`
(default 60 seconds). JSON-compatible summaries contain interval counts, actual
elapsed seconds, active/idle seconds, current status, score calibration, per-app
interval duration deltas and separate lifetime application-duration totals.

The activity score describes **input event intensity only**. It is not a measure
of productivity, employee performance, work quality or effort. Device event rates,
OS auto-repeat and non-input work affect the observed values.

For each signal, calculate:

```text
component = min(1, (interval_count / elapsed_seconds * 60) / reference_per_minute)
score = 100 * sum(weight * component) / sum(weights)
```

Scores are clamped to 0–100 and rounded to two decimal places. Full elapsed time,
including idle time, is used for rates. Zero-duration intervals produce a zero
score. No input does not immediately mean idle: active/idle duration still follows
the configured inactivity threshold.

| Signal | Weight environment variable (default) | Reference environment variable (default per minute) |
| --- | --- | --- |
| Mouse movements | `ACTIVITY_MOVEMENT_WEIGHT` (0.2) | `ACTIVITY_MOVEMENTS_PER_MINUTE` (120) |
| Mouse clicks | `ACTIVITY_CLICK_WEIGHT` (0.3) | `ACTIVITY_CLICKS_PER_MINUTE` (30) |
| Anonymous key presses | `ACTIVITY_KEY_WEIGHT` (0.5) | `ACTIVITY_KEYS_PER_MINUTE` (120) |

Weights must be finite and nonnegative with a positive sum. References must be
finite and positive. These are calibration defaults, not activity targets.
Set environment overrides before launching the agent.

For standalone use, construct the calculator with the input trackers, shared idle
detector and optional app-usage tracker, then call `start()` and
`calculate_summary()`. It returns `None` until due. `force=True` flushes a partial
interval; `stop()` flushes and ends the calculator without stopping dependencies.
Delayed calls summarize actual elapsed time rather than fabricating fixed bins.

A successfully built, JSON-valid summary commits new interval counter cursors.
The next interval therefore starts from zero while cumulative input counters and
application usage remain intact. Failed summary creation does not commit those
cursors. Do not externally reset raw input counters while a calculator session is
running; construct/start a fresh calculator session after such a reset. Summary
creation is not an upload acknowledgment; reliable transport is not implemented.

## Explicit offline activity queue (Windows)

`core/offline_queue.py` provides `OfflineQueue`, an opt-in SQLite queue. Importing
it creates no files. The foreground agent is not silently switched to persistence;
an integration caller must supply the authenticated employee ID, timezone-aware
interval boundaries and an aggregate summary. No employee identity or API endpoint
contract is invented, and this module never makes network requests.

```python
from agent.core.offline_queue import OfflineQueue

# employee_id and UTC boundaries come from the caller, not embedded credentials.
with OfflineQueue() as queue:
    record_id = queue.enqueue(employee_id, interval_start, interval_end, summary)
    pending_records = queue.retrieve_pending(limit=100)
    # Send each record with its record_id as the backend idempotency key.
    # Only after the backend confirms particular IDs:
    queue.mark_synchronized(confirmed_record_ids)
    queue.delete_synchronized(confirmed_record_ids)
```

`retrieve_pending()` does not acknowledge, lease or delete records. Failed uploads
require no queue changes, so the same pending IDs survive retries and restarts.
Use one upload worker; permanent retry deduplication also requires the backend to
enforce uniqueness of `record_id`. Default IDs are deterministic UUIDs for an
employee/normalized interval. If an explicit UUID is supplied, callers must reuse
that UUID on retry. Conflicting payloads for an existing interval/ID are rejected.
Acknowledged-payload deletion retains bounded, expiring metadata receipts to
suppress local re-enqueues. A receipt holds only IDs/hashes/acknowledgment time.

Record payloads include employee ID, UTC interval start/end, anonymous aggregate
counts, active/idle durations, optional activity-intensity score/status and
interval app-name/duration totals. The schema rejects unknown content/credential
fields and individual-key fields. Cumulative app totals and score calibration
metadata in calculator summaries are not persisted, avoiding unnecessary copies.
The calculator's monotonic elapsed duration remains authoritative; UTC boundaries
are supplied separately and need not be inferred from monotonic clock values.

### Windows protection

- The dedicated queue directory has a protected DACL granting access only to the
  current Windows user and SYSTEM. Database ACLs are restricted as well; SQLite
  journals inherit directory protection. Existing non-private directories are
  rejected without rewriting their permissions. No parent ACLs are changed.
- Entire employee/activity payloads are encrypted with current-user Windows DPAPI
  before insertion. SQLite metadata contains UUIDs, hashes, retention timestamps
  and synchronization state, not plaintext employee IDs or application names.
- There is no plaintext fallback when permissions, DPAPI or decryption fail.
  Passwords, tokens, raw keys, titles, URLs, document content and screenshots are
  never accepted as stored record fields. No custom encryption keys are saved.
- DPAPI and ACLs are Windows account protections, not defenses against a process
  already controlling the same account or a fully compromised administrator.
  Decryption requires the appropriate Windows profile/DPAPI keys; do not assume
  the database is portable to another account or machine.

### Bounds and failures

| Environment variable | Default |
| --- | --- |
| `OFFLINE_QUEUE_PATH` | `%LOCALAPPDATA%/WorkPulse/queue/activity.sqlite3` |
| `OFFLINE_QUEUE_RETENTION_DAYS` | 7 |
| `OFFLINE_QUEUE_MAX_RECORDS` | 10,000 queued payloads |
| `OFFLINE_QUEUE_MAX_BYTES` | 64 MiB of encrypted payloads |
| `OFFLINE_QUEUE_MAX_RECORD_BYTES` | 64 KiB of canonical aggregate content |
| `OFFLINE_QUEUE_DB_TIMEOUT` | 5 seconds |

The path's parent must be a dedicated queue directory, not an existing shared
project or user directory. If `LOCALAPPDATA` is absent, set an explicit local path.
Network paths, symlinks and junctions at queue storage locations are rejected.
Record limits and byte limits reject new data via `QueueFullError`; pending
records are not silently evicted. Keep the summary/ID available for retry if an
enqueue fails. Aggregate data still expires under the explicit retention policy,
even when unsynchronized. Retention is enforced on open and queue operations;
`prune_expired()` allows explicit maintenance, without a hidden maintenance thread.
Expiry is based on interval end (bounded by insertion time for future intervals).

Sync receipts are bounded separately to at most `OFFLINE_QUEUE_MAX_RECORDS` and
expire after the same retention duration. The byte limit measures encrypted
payloads, not SQLite page/index overhead or the file's allocated high-water size.
SQLite transactions, parameterized values and serialized access protect concurrent
operations. Busy/corrupt databases and encryption failures raise sanitized queue
errors rather than clearing/replacing the database or logging record contents.

## Authentication integration status

The compact desktop Sign In form is connected to the existing custom-JWT backend:
POST `/api/v1/auth/login` accepts email/password, followed by GET `/auth/me` with
the returned bearer token. The server verifies its signature, expiry, session and
account status. Only the verified `/me` identity is displayed; the agent does not
decode/trust unsigned claims or ship a signing secret. Device-token responses are
not accepted as employee sessions. No backend or frontend code is changed here.

`SERVER_URL` defaults to `http://localhost:5000/api/v1`. The backend must be running
on that computer. Override it with the actual HTTPS API base for remote deployment;
HTTP is accepted only on loopback for development. The legacy `/api` base is not
the implemented API. Redirects are rejected to avoid forwarding credentials.
`AUTH_CONNECT_TIMEOUT` (3 seconds) and `AUTH_READ_TIMEOUT` (10 seconds) bound network
waits on the existing tray control worker, outside Tk and input listeners.

`auth/client.py` implements the actual login/refresh contract. Verified access and rotated refresh tokens are stored only in server-scoped Windows Credential Manager through `auth/token_store.py`; passwords and identity profiles are never persisted there. Cached credentials are reverified through the server on launch, and launching never starts tracking.

The control worker renews access tokens before expiry through POST `/auth/refresh`. Normal access-token renewal preserves the current employee, counters, queue and tracking state. Temporary network failures retain the secure refresh credential and retry. If access expires while offline, collection pauses until authentication is verified again; recovery requires explicit Resume. Manual logout, account/device revocation, password changes and the backend's configured maximum refresh-session lifetime still apply. Existing access-only caches need one fresh sign-in after installing this update.

`AUTH_REFRESH_LEAD_SECONDS` (30) and `AUTH_REFRESH_RETRY_SECONDS` (15) are centralized in `config/config.py`. The Agent does not ship a signing secret or extend expired/revoked server sessions locally.

Temporary-password accounts open a change-password screen using the existing
PUT `/auth/change-password` contract. They are not cached or authorized to start
tracking until the required change is completed. The backend revokes sessions;
the employee then signs in again with their new password. Sign out pauses input
listeners before clearing the credential and attempting POST `/auth/logout`.
Offline remote logout cannot be guaranteed and is reported without claiming it
succeeded. Local tracking still requires explicit authorization and work-hours
checks. Employee sign-in does not enable device authentication or upload data.

The summary shows a verified account in a green "Signed in successfully" card
with its email, followed by local activity totals and tracking controls. Sync,
last-upload and queue diagnostics are available under Details, outside the main
summary. The device uploader remains unconnected; employee login never creates
an upload acknowledgement or turns a default sync value into a network diagnosis.

`ui/login.py` remains a reusable standalone form/preview; the installed entry
point is `start_agent.py` and uses the connected `ui/compact.py` screens. Do not
use `python -m agent.ui.login` as the full application launch command.

Tests use fabricated values and mocks for backend authentication. The existing
Credential Manager test writes/reads/deletes only a unique synthetic test entry.
No real employee password, token or account was used to claim a successful login.

Run the synthetic test suite without recording real input:

```powershell
.\agent\venv\Scripts\python.exe -B -m unittest discover -s agent/tests -p "test_*.py" -v
```
# Visible system tray

Install `agent/requirements.txt`, then run `python -m agent.ui.tray` from the
repository root. WorkPulse starts **Tracking PAUSED**; right-click the W icon
to start local tracking, pause, view status, open the dashboard, logout locally,
or exit. The green badge and **Tracking ON** tooltip indicate confirmed running
listeners; the amber badge accompanies paused/transition/error text. Windows
may place icons in the overflow area; pin WorkPulse in taskbar tray settings.
The desktop window and tray remain visible. Windows auto-start is optional
and is never enabled automatically; see the startup section below.

Set `DASHBOARD_URL` to the actual web dashboard URL. No frontend route is guessed.
Lifecycle commands execute on a worker, separate from the tray and input callbacks.
Pause stops every listener and freezes the employee's accumulated counts and
active/idle/application-duration totals. Resume uses new listener instances and
adds their run totals to completed totals, without re-adding a polled value or
counting any paused wall time. Totals remain in memory for the same employee until
sign-out or application exit. A different employee starts with zero totals.

Employee authentication and authorized device synchronization use the backend.
Logout stops tracking, removes the server-scoped employee token and attempts
revocation. The sender reports actual connectivity/acknowledgements; last sync
remains Never until at least one server-acknowledged interval. After activation
and consent, aggregate intervals enter the encrypted queue and device uploader.
The tray does not invent connection status or synchronization timestamps.

# Transparent working-hours controls

Working-hours settings live in `config/config.py`. Defaults are Monday–Friday,
09:00–17:30 in **Asia/Colombo**. Configure before launching, for example:

```powershell
$env:WORKING_TIMEZONE = 'Asia/Colombo'
$env:WORKING_START = '09:00'
$env:WORKING_END = '17:30'
$env:WORKING_DAYS = '0,1,2,3,4'
.\agent\venv\Scripts\python.exe agent/start_agent.py
```

Days use Monday=0 through Sunday=6. Times use 24-hour `HH:MM`; start is included,
end is excluded. Overnight shifts (e.g. 22:00–06:00) belong to the day they start.
Equal start/end is rejected, rather than silently enabling all-day tracking.
Invalid settings or an unavailable IANA timezone prevent startup. Install the
requirements, including `tzdata` on Windows. No backend policy endpoint is assumed.

The tray always starts paused. After verified employee sign-in, an explicit
**Start / resume tracking** during allowed hours enables the current session and
its scheduled resumption.
At closing time, listeners stop and status says **Tracking PAUSED: outside working
hours**. If the tray remains open, an automatically paused session resumes at the
next allowed window with a visible **Tracking ON** notification. Start outside
hours is rejected and does not arm a future automatic start.

**Pause**, **EMERGENCY STOP**, **Logout**, and **Exit** cancel scheduled resumption.
Only another explicit Start can enable it again; relaunching also starts paused.
An emergency stop request immediately vetoes input collection and queued starts;
cleanup runs on the worker so the tray menu remains responsive. A listener failure
also disables automatic resumption. Windows may put the icon in its overflow
area; pin WorkPulse to keep its status visible. The console remains visible too.

The low-level console entry (`python -m agent.core.agent`) cannot authenticate an
employee and therefore stays paused. Launch the desktop to sign in. Embedded
callers must supply an authorization callback; a listener run still applies the
working-hours and authentication gates and never automatically restarts itself.
The tray preserves totals across these runs for the same employee; no interval
payload is changed into a cumulative upload payload.

Input events check the policy before updating counters or the activity timestamp.
Foreground sampling checks it before querying and publishing process names.
The agent checks for closure every 250 ms, independently of the reporting interval;
the tray refreshes within 500 ms. Once paused, all listeners have been stopped;
paused time is not carried into the next session's durations or counters.
Cleanup failures are reported instead of claiming a confirmed pause.

The configured IANA policy zone is explicit and independent of the Windows display
timezone. UTC instants are converted for each decision, including daylight-saving
offset changes. During a repeated hour both occurrences follow the same local
wall-clock schedule; nonexistent spring-forward times are skipped. A shift's real
elapsed length can therefore differ on DST days. Stop and relaunch with updated
configuration to change the policy/timezone; this requires an explicit restart
and cannot covertly resume a manually stopped session.

# Optional Windows sign-in startup (Windows 10 / 11)

Right-click the visible WorkPulse tray icon and choose:

- **Enable Windows auto-start (opens paused)** to opt in for the current user.
- **Disable / remove Windows startup entry** to opt out and delete the entry.
- **Refresh Windows startup status** to read the current registration.

Only this clearly named registry value is managed:

```text
HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Run
Value: WorkPulse Agent
Type: REG_SZ
```

There are no machine-wide entries, scheduled tasks, hidden names, administrator
prompts, startup-approval overrides, or automatic re-registration. A missing entry
is disabled, and removal is idempotent. Registry access errors are shown in the
tray without changing tracking state. Other applications' entries are untouched.
An unexpected existing value under the same name is not overwritten: explicitly
remove it first. Disable/remove remains available even if the executable moved.

The startup command uses the actual running executable (`sys.executable`) in a
packaged installation. Build a Windows executable with `agent/start_agent.py` as
its entry point; no packaged binary or installer is supplied in this repository.
For source installations, registration uses the current visible `python.exe`,
`-I`, and the absolute `agent/start_agent.py` path. This resolves imports without
depending on the Windows logon working directory or `PYTHONPATH`. Paths with spaces
are quoted using Windows command-line rules. Missing executable/launcher files,
windowless source interpreters and commands exceeding the Windows Run-key limit
are rejected before any registry write. Re-register explicitly after relocating
the installation; uninstallers should remove the named current-user value.

Launches at sign-in always open the visible tray **Tracking PAUSED**, display a
notification, and leave scheduled tracking disabled until the employee explicitly
chooses Start. `--startup` identifies the launch origin: it does not restore
tracking consent, upload, or start listeners. The normal desktop may verify a
cached employee token, while keeping monitoring paused. Working-hours checks
still apply to Start. Auto-start and employee authentication do not grant tracking
authorization or device upload permissions. Emergency Stop and manual-stop
behavior are unchanged.

WorkPulse reports whether its expected entry is **registered**, rather than
claiming Windows will execute it. Windows Settings / Task Manager, organization
policy, and sign-in delays can independently prevent or delay startup. Windows
may also place the tray icon in the overflow area; pin it to keep status visible.
Settings supplied only to an interactive PowerShell session are not inherited at
the next Windows sign-in: use centralized defaults or persistent current-user
environment configuration for the intended schedule, timezone and dashboard URL.

Startup tests mock all registry calls and never create a real Run entry. Installing,
running tests, importing the module, and ordinary application launches do not opt
the employee into startup. This implementation has not enabled auto-start for you.

# Opt-in performance monitoring and measured report

Run the visible benchmark from the repository root:

```powershell
.\agent\venv\Scripts\python.exe -B -m agent.performance_test
```

It writes `agent/reports/performance-report.md` and machine-readable
`performance-results.json`. These are actual measurements of this Python process,
not estimates. Only `psutil.Process(current_pid)` CPU times, resident memory and
thread counts are read. The test never enumerates employee processes, reads
foreground windows, uploads data, changes startup registration or starts the
normal production agent. Stop with Ctrl+C; cleanup attempts every listener.

The three controlled phases are paused (no listeners), idle tracking, and active
tracking. Real native `pynput` listener threads are used, but their OS callbacks
discard all real input arguments. Active workload invokes the anonymous counter
callbacks with fabricated events at a configurable rate. Foreground detection
returns a fixed synthetic name without querying another process. Idle detection
uses a disclosed one-second test threshold rather than changing the production
idle threshold. This exercises actual listener lifecycle and tracker code but
does not represent the full UI, authorization/policy controller, production input
dispatch workload or real foreground-app discovery overhead.

Backend synchronization is explicitly **not measured** while the checkout has no
implemented sender, upload API contract or authenticated session. No fake HTTP
benchmark is reported as backend synchronization. Once those exist, wrap the real
authorized operation with `core.performance.ProcessPerformanceMonitor` (context
manager), then call `result()` after the block for the same resource metrics.
Sampling itself runs off the listener thread and is opt-in; it never runs merely
because a tracking module was imported.

CPU average uses total process user+system CPU-time deltas divided by monotonic
elapsed seconds. CPU 100% means one logical CPU fully occupied; multi-core CPU can
exceed 100%. Peak CPU is the largest sampled interval, so shorter spikes may be
missed. RSS memory uses decimal MB (1,000,000 bytes); average RSS is time-weighted
between samples, and start/end/peak and growth are also recorded. Measurements
include the sampler/test overhead. Scalar online accumulators keep sampling memory
bounded; the sampler sleeps using an interruptible event, with no busy-wait loop.

Environment configuration (centralized in `config/config.py`):

| Setting | Default | Meaning |
|---|---:|---|
| `PERF_SAMPLE_SECONDS` | 1 | Process resource sample period |
| `PERF_PHASE_SECONDS` | 15 | Seconds per controlled phase |
| `PERF_LIFECYCLE_CYCLES` | 10 | Native listener start/stop repetitions |
| `PERF_EVENT_HZ` | 20 | Synthetic ticks/sec; each adds one movement, click and key count |
| `PERF_MAX_AVG_CPU_PERCENT` | 5 | CPU average warning threshold |
| `PERF_MAX_PEAK_CPU_PERCENT` | 25 | Sampled CPU peak warning threshold |
| `PERF_MAX_MEMORY_MB` | 200 | RSS peak warning threshold |
| `PERF_MAX_RSS_GROWTH_MB` | 10 | RSS growth warning threshold |
| `PERF_MAX_PYTHON_GROWTH_MB` | 2 | Retained Python allocation growth warning threshold |
| `PERF_MAX_ADDITIONAL_THREADS` | 8 | Maximum OS thread increase relative to phase start |
| `PERF_REPORT_DIRECTORY` | `agent/reports` | Output directory |

All numeric settings are positive integers. Thresholds are configurable review
budgets, not claims that those costs are acceptable for every deployment.
The lifecycle phase warms native backends first, then uses GC, weak references,
current-process RSS, `tracemalloc`, and this process's Python thread inventory.
Unexpected remaining threads, retained tracker fixtures, or excessive retained
growth are flagged. Tracemalloc is enabled only for lifecycle checks, not the CPU
phases. Native allocator caching can grow RSS without a leak, and a short run with
no growth cannot establish leak absence. Use longer phases and more lifecycle
cycles for soak testing. The command returns nonzero on measured threshold
violations, sampling/listener failures, suspected leaks or interruption. An
unavailable backend scenario remains explicitly incomplete even if measured
scenarios finish within thresholds.

# Centralized privacy-restricted logging

`utils/logger.py` uses Python's built-in `logging` and `RotatingFileHandler`.
Visible console/tray entry points configure it once, record startup/shutdown,
and close their handlers on exit. Imports and standalone tracker tests do not
create log files. The default dedicated directory is
`%LOCALAPPDATA%\WorkPulse\logs`; if LOCALAPPDATA is unavailable it falls back to
`agent/logs`. Set `LOG_DIRECTORY` to override it. Files are `workpulse.log`,
`workpulse.log.1`, etc. No administrator privileges are requested.

| Environment setting | Default | Purpose |
|---|---|---|
| `LOG_DIRECTORY` | Dedicated directory above | Log file location |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING`, or `ERROR` |
| `LOG_MAX_BYTES` | `2097152` | Rotation size (2 MiB) |
| `LOG_BACKUP_COUNT` | `3` | Retained rotated files, plus the active file |
| `LOG_REPEAT_SECONDS` | `30` | Minimum period between repeated high-frequency error/sync events |

Reuse the shared logger with a catalog event code, not a free-form message:

```python
from agent.utils.logger import get_logger

get_logger().info('tracking_on')
get_logger().warning('sync_offline')
get_logger().error('sync_failed')
```

The fixed `EVENTS` catalog documents accepted codes and messages. DEBUG records
configuration completion; INFO records lifecycle/state changes and acknowledged
sync results; WARNING covers offline/authentication/startup problems; ERROR
covers tracking/control/cleanup failures. Actual backend upload integration is
still absent: the tray's existing synchronization status hook logs only supplied
server acknowledgements/offline transitions. A future sender must call the
corresponding event only after the real result; no sync success is fabricated.

Never pass passwords, JWTs, typed text, key objects, window titles, application
names, employee IDs, emails, paths, summary payloads, request/response bodies or
exception objects to the logger. The event allowlist rejects unknown/free-form
messages, formatting arguments, `exc_info`/`logger.exception()` and stack info.
Only UTC timestamp, log level, and fixed catalog text reach the file. Extra fields
are not formatted. No root logger or third-party library logging is captured.
This intentionally favors privacy over detailed stack-trace diagnostics; adding
events requires keeping their messages fixed and free of personal data.

No logging occurs inside input callbacks or resource-sampling loops. Repeated
sync/error events are throttled per fixed event code using bounded state; real
lifecycle/state transitions are not throttled. File writes use the standard
handler lock without adding another worker thread. Rotation bounds normal disk
usage to the active file plus configured backups (individual records are not
split if the size limit is smaller than a single line).

Directory/permission/disk/rotation failures never dump exceptions, paths or log
records to stderr. A single generic warning is shown when possible. A handler
that fails at runtime stops further disk-write attempts until explicit logging
shutdown/reconfiguration. Tracking and emergency controls remain available.
Tests cover privacy rejection, levels, root isolation, bounded rotation,
idempotent setup, repeated-event throttling and setup/runtime disk failures.

# Windows compatibility plan and execution reports

See `WINDOWS_COMPATIBILITY_TEST_PLAN.md` for the Windows 10/11 matrix, native and
manual test procedures, acceptance criteria, blockers and evidence rules. Run:

```powershell
.\agent\venv\Scripts\python.exe -B -m agent.compatibility_test
# Opt-in native paused tray smoke and controlled resource/listener benchmark:
.\agent\venv\Scripts\python.exe -B -m agent.compatibility_test --native-tray-smoke --performance
```

The runner writes `agent/reports/windows-compatibility-report.md` and
`windows-compatibility-results.json`, including actual host build/Python/dependency
metadata and per-test **PASS**, **FAIL**, or **NOT TESTED**. Each run overwrites the
latest reports; use `--output agent/reports/<your-run-label>` or archive outputs
per build. Performance output location is controlled separately by
`PERF_REPORT_DIRECTORY`. Native smoke displays a real icon paused and exits;
startup writes remain mocked and no real startup entry is enabled.

Only the OS actually executing the runner receives an automated result. A Windows
11 run leaves Windows 10 NOT TESTED, and vice versa. Mocked version tests do not
count as running the mocked OS. Clean-machine installs, physical input and app
switching, full tray UX, sign-in/reboot startup, real OS recovery, packaged builds,
and long soaks require separate plan execution. Backend employee auth/JWT and
sync/retries remain NOT TESTED until their real implementations/contracts exist.
Exit zero means executed automated checks did not fail; it does not certify full
compatibility or turn NOT TESTED gaps into PASS.

# Windows executable packaging

The main entry point is `start_agent.py`. Console-enabled PyInstaller one-folder
and one-file specs, explicit Windows hidden imports, resource handling, smoke
verification and build commands are in `packaging/BUILDING.md`. Build and verify
onedir first, then onefile. No venv folders, `.env`, queues, logs, reports or test
credentials are included as application data. Required config is compiled code;
timezone and public CA resources are bundled. Executables open visibly PAUSED.
The smoke test is explicit (`--smoke-test`) and never starts activity tracking.

# Windows installer and release version

The desktop now opens the compact Paused/session-summary screen, with matching
Sign In and Before we start consent pages. Rounded cards use CustomTkinter 6.0.0;
the existing tray worker, tracking agent, emergency stop and working-hours policy
remain in control. Sign In uses the actual WorkPulse backend. No
employee identity, logged shift, offline cache size or successful upload is
fabricated. Details shows actual anonymous counters, application name and last
acknowledged sync; the main card shows actual current-session durations.
Consent alone never starts tracking. A local start still requires explicit
authorization and allowed working hours. The tray exposes Open WorkPulse,
Today's summary, Privacy policy and Sign out, retaining emergency controls.
Green means enabled tracking, amber means idle, gray means paused; paused input
listeners remain stopped. The next work-window display handles IANA/DST policy.

Build `packaging/WorkPulseAgent-gui.spec` and run
`packaging/verify_desktop.py --exe dist/gui/WorkPulseAgent/WorkPulseAgent.exe`
from the agent directory, then compile `installer/build_release.py`. This includes
the CustomTkinter theme/font resources and keeps the executable windowed.

`version.py` is the single Agent release-metadata source: WorkPulse Agent 1.0.0,
publisher display WorkPulse, description WorkPulse Employee Activity Tracking
Agent. The initial Agent version is independent of the backend package. The tray
About entry, executable version resources and installer use these same values.
The publisher display name is configurable and is not a verified legal identity.
No digital signing is configured or claimed.

`WorkPulseAgent.iss` packages the existing versioned PyInstaller onedir
output. It defaults to Program Files, adds Start Menu shortcuts, displays the
installation/privacy notice, and offers unchecked current-user startup. It never
starts tracking on installation and preserves all employee data on uninstall.
Build commands, compiler licensing status, startup account-scope caveats and
actual Windows test coverage are documented in `installer/README.md`.

# Device synchronization and dashboard data

The desktop controller now connects interval summaries to the DPAPI-encrypted
SQLite queue and a separate device-authenticated upload worker. Administrator
activation, server-recorded current privacy consent and explicit Start are all
required. Employee JWTs never authorize telemetry uploads. Backend policy supplies
working hours, idle threshold, input toggles and collection/sync intervals.

Follow `../backend/setup/AGENT_INTEGRATION.md` for the complete activation flow,
real API contracts, database prerequisites and test evidence. The live project
currently needs the reviewed 003–007 migrations; no live SQL was applied. The
complete guarded SQL bundle is `../backend/setup/AGENT_INTEGRATION_REVIEW.sql`.
