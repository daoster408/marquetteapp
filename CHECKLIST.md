# Marquette Method Fertility Tracker - Progress Checklist

## Phase 1: MVP

### Setup
- [x] Create PLAN.md
- [x] Create CHECKLIST.md
- [x] Initialize React Native Expo project (TypeScript)
- [x] Install dependencies (AsyncStorage, zustand, react-navigation, react-native-paper)
- [x] Set up project folder structure

### Marquette Algorithm
- [x] Define TypeScript types (Cycle, DayLog, MonitorReading, etc.)
- [x] Implement fertility window opening logic (first 6 cycles)
- [x] Implement fertility window opening logic (after 6 cycles - earliest Peak lookback)
- [x] Implement Peak detection and auto-2nd-Peak logic
- [x] Implement fertile window closing (Peak + 1 + 3 days)
- [x] Implement CD25 no-Peak detection and reset flow
- [x] Implement rolling 6-cycle lookback calculation
- [x] Write unit tests for algorithm, backup parsing, and cycle-store integrity (56 tests passing)

### Data Layer
- [x] Set up Zustand store
- [x] Implement cycle storage with AsyncStorage
- [x] Implement cycle history persistence
- [x] Implement Peak day tracking per cycle
- [x] Recalculate derived cycle fields from actual logs to prevent stale Peak data
- [x] Normalize imported backup data before restoring it

### Screens & UI
- [x] Create app navigation structure
- [x] Build Dashboard screen (cycle day, fertility status, countdown)
- [x] Build Daily Logging screen (Low/High/Peak/No Test, notes)
- [x] Add intercourse logging (Log screen & Calendar view)
- [x] Add date picker for backfilling past logs
- [x] Build Calendar View screen (color-coded monthly view)
- [x] Add P, P2, 1, 2, 3 labels on calendar
- [x] Build Cycle History screen (past cycles list)
- [x] Add Trends and Marquette-style Chart views to History
- [x] Build Settings screen (conservative mode toggle)
- [x] Build New Cycle flow (start cycle, save previous)

### Alerts & UX
- [x] Implement CD25 no-Peak warning
- [x] Implement monitor reset guidance
- [x] **Inclusive Language Review ("Low Fertility" vs "Infertile")**
- [x] **Goal Selection (TTC vs TTA Modes)**
- [x] Add helpful tooltips/explanations
- [x] **Daily Testing Reminders (Local Notifications)**

### Data Management & Beta Features
- [x] Add reset all data functionality
- [x] Confirmation dialog for destructive actions
- [x] **Export Data to CSV (Wide Format for Doctors)**
- [x] **Export Marquette-style Chart to PDF**
- [x] **Export/Import Exact Backup (JSON)**
- [x] **Bug Report & Feedback System**
- [x] **Import Historical Cycles (Manual Entry Wizard)**
- [x] **Delete Completed Cycles from History**
- [x] Block invalid same-day past cycles
- [x] Import Raw CSV (Developer Tool only)
- [x] **EAS Update (OTA) Support Configured**

### Cloud Sync Dogfood V1

- [x] Create cloud-sync branch `codex/cloud-sync-v1`
- [x] Add Android side-by-side dogfood variant (`Fidelis Dogfood`, `com.daoster.app.dogfood`)
- [x] Add Firebase config placeholders via Expo public env vars
- [x] Add Firebase Auth and Firestore dependencies
- [x] Add repository/data-access boundary under `src/services/cloudSync`
- [x] Keep Zustand as the screen-facing state layer
- [x] Add signed-out, workspace setup, invite join, and migration prompt screens
- [x] Add owner/member role helpers and UI controls
- [x] Add one-time invite code creation/join flow with hashed invite records
- [x] Add dogfood tester allowlist gate for Firebase Auth/Firestore writes
- [x] Sync cycles and shared app settings through Firestore after workspace setup
- [x] Keep notification permission/reminder time local per device
- [x] Update reminder copy to neutral text only
- [x] Preserve JSON backup, CSV export, and PDF export paths
- [x] Add Firestore Security Rules denying by default
- [x] Add Jest coverage for migration, role, and invite helpers
- [x] Deploy dogfood Firestore rules and verify owner/spouse invite join on real devices
- [x] Run Firestore Security Rules tests in Firebase Emulator Suite
- [x] Add Google Sign-In app/repository implementation behind OAuth config gate
- [x] Configure Google Sign-In OAuth client IDs/SHA fingerprints in Firebase/EAS
- [x] Add React Native AsyncStorage-backed Firebase Auth persistence
- [ ] Device-verify Firebase Auth persistence across app restarts and OTA updates
- [x] Rename user-facing "workspace" language to "family chart"
- [x] Add optional biometric/device-passcode app lock for local chart access
- [ ] Create new dogfood Play build with native app-lock module and Google OAuth redirect scheme
- [x] Fill Firebase Console values for dogfood project/app
- [x] Device-test two-account/two-phone join and shared sync with exported backup in hand
- [ ] Device-test explicit local-to-cloud migration on a fresh dogfood workspace

### Reliability Revisit - November 13, 2026
- [x] Wait for actual local-store hydration before initializing cloud sync
- [x] Preserve Auth sessions on profile/allowlist/network lookup failure; keep chart access blocked
- [x] Add retryable auth/sync error state and ignore stale subscription callbacks
- [x] Block chart mutations while sync is unavailable; surface failed cloud writes
- [x] Distinguish cloud cache from local migration candidates
- [x] Stage/persist JSON and CSV imports without replacing live cloud chart data
- [x] Reject imports into non-empty families and transactionally check migration targets
- [x] Add mocked repository/store regression tests for these failure paths
- [ ] Re-verify both current phones: Google sign-in, restart, app lock, two-way edits, offline/reconnect
- [ ] Verify staged import/cancel/restart on a synthetic empty family
- [x] Run Firestore rules emulator tests (unit mocks are not rules verification)
- [ ] Verify installed native build/runtime before deciding OTA versus a new Play release

No update or Firebase change was published by this reliability pass. Earlier device checkmarks above are historical, not acceptance of these changes.

### Local-first Dogfood - December 29, 2026
- [x] Restore the verified account's cached chart under device lock while reconnecting.
- [x] Add an offline cold-start guard and test a React Native Firebase session with simulated network loss.
- [ ] Retest airplane-mode launch on updated Dogfood. Build 7 and the first OTA attempt still showed login. Verify the running update ID in Settings > About before testing. Confirm automatic reconnect, then repeat after explicit sign-out on a test account and check that no chart opens.
- [ ] Verify cold-start timing and storage retry on Android. A simulated hung read and late completion are covered by Jest.
- [x] Persist scoped edits and retry transient failures after verified snapshots.
- [x] Merge independent daily changes transactionally; commit cycle rollover together.
- [x] Preview matching owner JSON extensions; reject conflicting or missing history.
- [x] Separate owner-only Start Fresh review for one unrelated open test cycle, with transaction and server readback.
- [x] Test cancellation, sign-out, pending edits, stale data, invite and membership changes, duplicate submit and verification failure.
- [x] Run open-cycle replacement rules test on demo Firestore; verify Android Dogfood OTA 0.9.1 / f797c984 against the exported bundle.
- [x] Publish updated open-cycle deletion rule with the Phase 2A Firestore rules.
- [ ] Compare restored Dogfood history to the stable chart before daily use.
- [x] Test simulated restart, two-phone changes, account isolation and stale import review.
- [ ] Run the two-Android acceptance test in CLOUD_SYNC_PLAN.md using a spare phone and synthetic data.
- [ ] Verify hard-conflict recovery on Android before daily use (see Phase 2B).
- [ ] Keep stable history separate until review and two-phone acceptance pass.

### Phase 2A: Dogfood authorization
- [x] Require tester access for family operations; explicit UID denial overrides verified email fallback.
- [x] Restrict invite listing to owners, bind invite use to joining, and protect family creator fields.
- [x] Recheck stale profile membership and require a fresh post-removal invite for rejoining.
- [x] Test access, revocation, role boundaries, edits, invites, rejoin, replacement and family deletion in the demo emulator.
- [x] Confirm family owner UID approval, check outstanding invites, deploy and verify Firestore rules and Android Dogfood OTA 0.9.1 / e37f8bd2.
- [ ] Smoke-test on a disposable family with two Android accounts.

### Phase 2B: Chart integrity and recovery
- [x] Require real calendar dates, unique cycles and daily entries, consistent day numbers and a matching open cycle at import.
- [x] Offer a reviewed repair for known legacy JSON boundary errors. Refuse conflicting entries and keep the source file unchanged.
- [x] Preserve and reindex existing entries on rollover, including entries added by another phone before commit.
- [x] Guard drafts on sync refresh and compare completed cycles again before deletion.
- [x] Save conflicting edits and dependent changes separately, resume unrelated writes, and limit review to the verified account and family.
- [x] Local verification: 150 Jest tests, TypeScript and Android Dogfood bundle export (December 30, 2026).
- [x] Publish Phase 2B to Android Dogfood and confirm update 0.9.1 / c22191e6 on the owner's phone.
- [ ] Verify the short disposable-family test in CLOUD_SYNC_PLAN.md.

### Phase 2C: Stable isolation
- [x] Separate stable profiles and channels from the Dogfood environment, sign-in plugin and Firebase settings.
- [x] Check native Android identity and manifest before starting Dogfood services. Block unverified caches.
- [x] Keep the original local storage key, chart, settings and backup path without creating cloud migrations.
- [x] Test stable startup without Dogfood native modules and exercise local JSON, CSV, PDF and reminder paths.
- [x] Verify Android autolinking and both Hermes bundle source maps. 170 tests, TypeScript and diff checks passed.
- [x] Confirm Android Dogfood 0.9.1 / 67e64182 retained the session and displayed the chart.
- [x] Rehearse the stable bundle upgrade and rollback offline on an Android 15 emulator with synthetic data (December 31, 2026). See CLOUD_SYNC_PLAN.md for scope.

### Phase 2D: Offline replay and backup ownership
- [x] Recheck automatic second peaks locally and at commit. Skip stale automation without overwriting another phone's entry.
- [x] Restrict staged backups to the initiating account and family, including after restart and during file selection.
- [x] Add 13 regression tests. Verify 183 Jest tests, TypeScript, both Firestore emulator suites and both Android exports.
- [x] Publish 2D and verify the Android Dogfood channel serves 0.9.1 / 5981bb32.
- [x] Owner confirmed 5981bb32 on-device.

### Phase 2E: Reminder privacy and Android navigation
- [x] Replace existing legacy Android reminders in place after hydration. Do not create missing reminders or enable disabled ones.
- [x] Keep Save Log and Update Log clear of three-button navigation using the bottom safe-area inset.
- [x] Verify both fixes on an offline Android 15 emulator upgrading from stable 0.9.0. Confirm one neutral reminder after restart.
- [x] Nine new regression cases, 192 Jest tests passing, TypeScript and both Android exports with bundle isolation verified.

### Build & Deployment
- [x] Set up EAS Build
- [x] Create standalone Android APK (preview build)
- [ ] iOS build (requires Apple Developer account)
- [x] App icon and splash screen
- [ ] Refine adaptive icon (prevent cropping)

### Testing & Polish
- [ ] Test full cycle flow (CD1 through fertile window close)
- [x] Test no-Peak scenario (CD25 reset)
- [x] Test 6-cycle lookback after first 6 cycles
- [x] **Fix Date/Timezone bugs (LogScreen & CalendarScreen)**
- [x] **Fix Intercourse Logging persistence bug**
- [x] **Fix monitor reset recording on wrong selected date**
- [x] **Fix stale Peak data after editing a Peak log**
- [x] UI/UX polish pass (Icons, Calendar visibility, Date Picker)

---

## Phase 1.5: Analytics & Insights

- [x] Average cycle length calculation (in History screen)
- [x] Average Peak day calculation (in History screen)
- [x] Luteal phase length calculation
- [x] Cycle length trend chart
- [x] Historical data visualization
- [ ] **Implement smart reset warning (based on first actual test day)**
- [ ] Analytics screen UI

---

## Phase 2: AI Features

- [ ] Research on-device ML options (TensorFlow Lite)
- [ ] Define AI feature boundaries (what AI does/doesn't do)
- [ ] Implement chart interpretation helper
- [ ] Implement anomaly detection (flag irregular patterns)
- [ ] Implement personalized education system
- [ ] Add disclaimers and guardrails
- [ ] Test AI features thoroughly

---

## Phase 3: Future Features

- [ ] Cloud sync infrastructure (Supabase/Firebase)
- [ ] User accounts/authentication
- [ ] Couples sharing feature
- [ ] Instructor connectivity
- [ ] **Implement photo storage for daily logs (Test sticks)**
- [ ] Breastfeeding protocol
- [ ] Perimenopause protocol
- [ ] Transition off hormones protocol
- [ ] Mucus cross-check option
- [ ] Chart export/print functionality

---

## Notes

*   **Beta Status:** Stabilization, backup, history, PDF export, and cycle data integrity fixes are merged to `main` and published to the `preview` OTA channel.
*   **Cloud Dogfood Status:** Cloud sync v1 is implemented on `codex/cloud-sync-v1` for Android dogfood builds only. Stable `com.daoster.app` remains configured as the default package.
*   **Known Issues:** Adaptive icon might be slightly cropped on some Androids (Todo). Raw CSV import is developer-oriented; JSON backup is the reliable restore path. Auth persistence now uses React Native AsyncStorage and needs device verification through app restarts/OTA reloads. App lock and native Google Sign-In use native modules, so they need a new dogfood build and should not be shipped by OTA alone.
*   **Dogfood Access:** Explicit `dogfoodAllowedUsers/{firebase-auth-uid}` decisions take precedence. Only verified lowercase email fallback is allowed without a UID document. See Phase 2A in CLOUD_SYNC_PLAN.md before publishing.
*   **Dogfood Language:** Backend/data model names stay stable for now (`couples`, workspace-oriented repository names); user-facing copy now says "family chart."
*   **Google OAuth Setup:** Firebase project `fidelis-dogfood`, Android app id `1:1054762540951:android:e70c43a2b8f9cb852b2ed2`, and package `com.daoster.app.dogfood` have Play App signing SHA-1/SHA-256 fingerprints, Google Auth, and EAS `preview` Google client IDs configured.
*   **Next Priority:** Complete remaining device and rollback checks in CLOUD_SYNC_PLAN.md before a merge to `main`.
