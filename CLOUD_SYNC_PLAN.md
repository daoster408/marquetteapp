# Cloud Sync Plan

## Summary

This document is the implementation reference for the first shared-couple version of Fidelis. `PLAN.md` remains the broad product roadmap; this file describes the v1 architecture for cloud sync, roles, security, notifications, and intentionally deferred features.

The goal is to let two separate phones, owned by spouses, see and edit the same chart data without turning the app into a complex collaboration platform or custom cryptography project.

## Current State

December 29, 2026: local-first changes are in Android Dogfood testing only.
The stable phone remains the authoritative daily chart. There is no separate spouse
history to import. Use a spare Android for testing before onboarding a spouse.
The December behavior below supersedes the November limitations on offline edits
and compatible JSON imports. Firestore is still the shared convergence point.

The stable installed app remains local-only. The separate dogfood app now has Firebase Auth, a Firestore repository, family membership/invites, Google sign-in, and device app lock. Dogfood is not yet considered release-ready; see the reliability pass and device verification checklist below.

The original local-only baseline was:

- Cycle data is stored in a Zustand store persisted to `AsyncStorage`.
- The local store owns `cycles`, `currentCycleId`, and `settings`.
- Screens read and write through `useCycleStore`.
- Algorithm utilities are deterministic and local.
- Backup/export already exists through JSON backup, CSV export, and PDF chart export.
- Daily reminders already use local Expo notifications.
- There is no authentication, remote database, shared workspace, cloud sync, roles, or server-side notification system.

The local-only baseline has no backend copy of health data. Dogfood does store shared chart data in Firestore and needs an explicit identity, authorization, and data-access boundary.

## V1 Goal

V1 shared sync should support:

- Two separate authenticated user accounts.
- One shared couple workspace.
- `owner` and `member` roles only.
- Firebase Auth for identity.
- Firestore for shared chart storage and realtime sync.
- One-time invite codes for spouse onboarding.
- Local-only daily reminders on each device.
- A first security layer based on Firebase Auth, Firestore Security Rules, privacy hygiene, and account/workspace controls.

V1 should not include:

- Full end-to-end encryption.
- Photo storage.
- Instructor sharing.
- Remote spouse-update push notifications.
- Viewer/admin/instructor roles.
- Server-side fertility calculations.

## Proposed Firestore Shape

```text
users/{uid}
couples/{coupleId}
couples/{coupleId}/members/{uid}
couples/{coupleId}/inviteCodes/{codeId}
couples/{coupleId}/cycles/{cycleId}
couples/{coupleId}/settings/app
```

### `users/{uid}`

Stores non-health account metadata needed by the app.

Suggested fields:

```text
uid
displayName
email
photoURL
createdAt
lastSignedInAt
activeCoupleId
```

Avoid storing chart data here. The shared chart belongs to the couple workspace.

### `couples/{coupleId}`

Represents the shared private workspace.

Suggested fields:

```text
createdAt
createdBy
updatedAt
updatedBy
deletedAt?
```

The couple document should not need sensitive chart details. Use it as the workspace root and metadata record.

### `couples/{coupleId}/members/{uid}`

Authorizes a Firebase user to access the couple workspace.

Suggested fields:

```text
uid
role: "owner" | "member"
joinedAt
invitedBy?
removedAt?
```

Security rules should treat active membership as the primary access check.

### `couples/{coupleId}/inviteCodes/{codeId}`

Stores owner-created, one-time spouse invite codes.

Suggested fields:

```text
codeHash
createdAt
createdBy
expiresAt
usedAt?
usedBy?
```

Prefer storing a hash of the invite code rather than the raw code. The app can show the raw code once to the owner when created.

### `couples/{coupleId}/cycles/{cycleId}`

Stores shared cycle records.

This should be shaped around the existing `Cycle` type, plus sync metadata:

```text
id
startDate
endDate?
days
peakDay?
cycleLength?
lutealPhaseLength?
isComplete
createdAt
createdBy
updatedAt
updatedBy
```

For v1, keep the nested `days` array unless Firestore document size or merge conflicts become a real problem. If per-day collaboration becomes painful, move to `cycles/{cycleId}/days/{date}` later.

### `couples/{coupleId}/settings/app`

Stores settings shared by both spouses.

Suggested shared fields:

```text
conservativeMode
intention
updatedAt
updatedBy
```

Reminder settings should remain local per device, because each spouse may want a different reminder time and notification permission state.

## Roles

V1 has exactly two roles.

### Owner

An `owner` can:

- View and edit shared chart data.
- Start and complete cycles.
- Edit logs, notes, bleeding, monitor readings, and intercourse entries.
- Generate spouse invite codes.
- Remove members.
- Delete the shared workspace.
- Export shared data.

The first user who creates the couple workspace becomes the initial owner.

### Member

A `member` can:

- View and edit shared chart data.
- Start and complete cycles.
- Edit logs, notes, bleeding, monitor readings, and intercourse entries.
- Export shared data.

A `member` cannot:

- Generate invite codes.
- Remove members.
- Delete the shared workspace.

### Roles Deferred From V1

Do not add these roles in v1:

- Instructor.
- Viewer.
- Admin.
- Gendered husband/wife permissions.

Instructor sharing remains handled by intentional CSV/PDF export.

## Security Posture

V1 uses Firebase's standard security model rather than full app-layer encryption.

### Required Rules

Firestore Security Rules should:

- Deny all reads and writes by default.
- Require `request.auth.uid` for every cloud data access.
- Allow couple data reads/writes only when `request.auth.uid` is an active member of that `coupleId`.
- Allow invite-code creation only for active owners.
- Allow member removal and workspace deletion only for active owners.
- Prevent members from escalating their own role to owner.
- Prevent users from accessing any other couple workspace.

Rules should be tested with both allowed and denied examples before device testing with real data.

### Privacy Hygiene

Do not write health details to:

- Analytics events.
- Crash reports.
- Console logs.
- Bug-report email templates.
- Notification payloads.
- Invite-code records.
- User profile records.

Health details include:

- Monitor readings.
- Fertility status.
- Cycle dates.
- Bleeding entries.
- Notes.
- Intercourse entries.
- Peak day or countdown status.

Exported backups, CSVs, and PDFs remain intentional user-controlled sharing paths. The app should make it clear that exported files live outside the app's access controls.

### Delete And Removal Controls

V1 should include or explicitly schedule:

- Remove spouse/member access.
- Delete shared workspace data.
- Sign out.
- Preserve local JSON backup/export.

When a member is removed, Firestore rules should immediately block future access. V1 does not promise cryptographic revocation of data already synced to that person's device.

## End-to-End Encryption Decision

Full end-to-end encryption is deferred for v1.

This is not because the data is unimportant. Cycle history, fertility timing, notes, bleeding data, and intercourse logs are sensitive. However, full E2EE adds difficult product and recovery questions:

- How does the spouse's device receive the couple encryption key?
- How does a replacement phone join?
- What happens if both phones are lost?
- Can data be recovered?
- What does member removal mean for old data already decrypted on a removed device?
- How are encrypted backups handled?
- How are photos handled later?
- How much server functionality is lost?

For v1, the better tradeoff is:

- Strong Firebase Auth and Firestore Security Rules.
- Minimal data exposure outside Firestore.
- No health data in logs, analytics, bug reports, or notifications.
- A clean repository/data-access layer so app-layer field encryption can be added later.

Future encryption should be considered first for:

- Free-text notes.
- Photos.
- Any future instructor-sharing feature.

## Notifications

V1 notifications are local reminders only.

Each device should:

- Ask for notification permission locally.
- Store its own local reminder preference and reminder time.
- Schedule its own daily reminder.
- Cancel or reschedule its own reminder when settings change.

Reminder copy should stay neutral:

```text
Fidelis
Time to log today.
```

Do not include:

- Reading values.
- Fertility status.
- Cycle day.
- Peak or countdown status.
- Spouse activity.
- Intercourse or notes.

Remote spouse-update push notifications are deferred. If added later, they should also use neutral copy such as "There is an update in your shared chart."

## Data Access Architecture

The main code architecture change is that `src/store/index.ts` should stop being the database boundary.

Recommended shape:

```text
React Native screens
  -> Zustand store / app state
    -> cycleRepository interface
      -> Firestore implementation
      -> local implementation for migration/tests
```

The repository should own:

- Subscribing to shared cycles/settings.
- Writing cycle changes to Firestore.
- Creating workspaces.
- Joining workspaces.
- Updating member records.
- Running migration from local data.

The Zustand store should own:

- Current hydrated app state.
- Loading/error state.
- Calling repository methods.
- Exposing screen-friendly actions.

Algorithm utilities should remain pure and local. Firestore should store chart data; fertility calculations can continue to happen in the app.

## Migration From Local Data

Existing users may already have real local data in `AsyncStorage`.

Migration flow:

1. User signs in.
2. App detects local cycles that have not been uploaded.
3. User creates a couple workspace or joins an existing one.
4. If creating a workspace, app offers to upload local cycles/settings.
5. Uploaded records receive `createdAt`, `createdBy`, `updatedAt`, and `updatedBy`.
6. App marks migration complete locally.
7. App subscribes to Firestore as source of truth.

Do not silently overwrite an existing cloud workspace with local data. If a signed-in user already has cloud data and local data, show a deliberate import/merge choice.

## Conflict Behavior

For v1, use last-write-wins at the record level with metadata:

```text
updatedAt
updatedBy
```

This is acceptable for a two-person app if the UI refreshes quickly and records are small.

Important cases:

- If both spouses edit the same day, the latest saved version wins.
- If both spouses edit different days in the same cycle, nested-array writes may still conflict because the whole cycle document changes.
- If this becomes annoying, move daily logs to `cycles/{cycleId}/days/{date}` in a later iteration.

## Implementation Phases

1. Add Firebase project/config and Auth providers.
   - Configure Firebase Auth.
   - Configure Google sign-in.
   - Configure Sign in with Apple for iOS.
   - Add required Expo/EAS config and native credentials.

2. Add auth/session UI.
   - Signed-out screen.
   - Sign-in buttons.
   - Session loading state.
   - Sign out.

3. Add couple workspace creation.
   - First signed-in user can create a workspace.
   - Creator becomes `owner`.
   - Store active couple ID for the user.

4. Add invite-code join flow.
   - Owner generates a short expiring code.
   - Spouse signs in and enters the code.
   - Spouse becomes `member`.
   - Code is marked used or expires.

5. Add Firestore repository layer.
   - Implement read subscriptions.
   - Implement writes for cycle actions.
   - Preserve existing screen-facing store actions where practical.

6. Migrate existing `AsyncStorage` data.
   - Detect local data.
   - Upload once after explicit user confirmation.
   - Preserve JSON backup/export.

7. Add Firestore Security Rules and tests.
   - Member-only reads/writes.
   - Owner-only invite/removal/delete.
   - Deny non-members.
   - Deny role escalation.

8. Preserve local reminder settings per device.
   - Keep notification permission and reminder time local.
   - Do not sync reminder settings through shared app settings.

## Branching, Rollout, And Rollback

Cloud sync should be built and tested away from `main`.

Recommended git flow:

```text
main
  stable local-only app and released preview builds

codex/cloud-sync-v1
  Firebase/Auth/Firestore implementation work
```

Do not merge the cloud-sync branch into `main` until:

- Existing local-only tests still pass.
- Firestore Security Rules tests pass.
- Migration has been tested with a real local backup.
- Two-device sync has been tested on a development or preview build.
- Export/backup still works.
- Local reminders still work.
- A rollback path has been verified.

### EAS Channels

EAS environments supply variables. Update channels select installed clients.
The names are **not** interchangeable:

| Build profile | Environment | Update channel | Android runtime | Data |
| --- | --- | --- | --- | --- |
| development | development | dev client | 0.9.0 | local |
| preview | development | preview | 0.9.0 | local |
| production | production | production | 0.9.0 | local |
| dogfood / dogfoodPlay | preview | dogfood | 0.9.1 | family sync |

Only publish Android cloud updates to `dogfood`. The EAS `preview` **environment**
contains Dogfood variables including `APP_VARIANT`; never pair it with the
stable `preview` **channel**. OTA exports do not have a native build profile:
set the variant explicitly, check the resolved package and runtime first, and
restart Metro if switching variants. Do not publish a stable OTA as a test.

### Android Dogfood App

Because this project is being tested Android-first, the cloud-sync preview should install side-by-side with the current stable app instead of replacing it.

Use a separate Android package name for dogfood builds:

```text
Stable app:  com.daoster.app
Dogfood app: com.daoster.app.dogfood
```

The dogfood app should also use a visibly distinct app name/icon label, for example:

```text
Fidelis Dogfood
```

This protects the current local-only install and its `AsyncStorage` data while cloud sync is being tested. It also makes it obvious which app is connected to Firebase and which app is the stable fallback.

Dogfood builds should:

- Use a separate Firebase Android app registration for `com.daoster.app.dogfood`.
- Point at a development or dogfood Firebase project/environment.
- Use the dedicated `dogfood` channel only.
- Keep photo storage disabled.
- Keep remote spouse-update push notifications disabled.
- Keep local JSON backup/export enabled.

Do not require uninstalling the stable app to test cloud sync. If Android asks to replace the stable app, the dogfood build is configured incorrectly.

### Rollback Strategy

There are two rollback layers.

#### Code Rollback

If the branch goes badly before merge:

- Stop using the cloud-sync branch.
- Switch back to `main`.
- Keep using the last known-good local-only build.
- Keep using the stable `com.daoster.app` install; uninstall only the dogfood app if needed.

If cloud sync has already merged and caused problems:

- Revert the merge commit or problematic commits.
- Publish a new preview/production update from the reverted code.
- Keep the Firebase project data intact until the issue is understood.

Do not delete cloud data as a first rollback step. Code rollback and data rollback should be separate decisions.

#### App Update Rollback

If an EAS update causes problems:

- Republish the last known-good update to the affected channel, or use EAS rollback if available for that update path.
- If the issue is in native configuration, ship a new internal/preview build from the last known-good commit.

Because auth providers and native config can require a new build, do not assume every cloud-sync problem can be fixed with an over-the-air update.

### Data Safety During Testing

Before testing migration with real cycle data:

- Export a JSON backup from the current app.
- Save the backup outside the app.
- Test migration first with mock data.
- Test with a copied/imported backup before using the only live dataset.
- Prefer importing a copied backup into the dogfood app before attempting any migration path that touches the stable app.

During the first shared test:

- Use a dedicated Firebase project or clearly isolated Firebase environment for development.
- Avoid production Firestore rules until rules tests are in place.
- Keep photo storage disabled.
- Keep remote push notifications disabled.
- Keep instructor sharing disabled.

### Go/No-Go Checklist

Cloud sync is ready to merge only when:

- Both accounts can sign in on separate phones.
- Owner can invite the spouse.
- Spouse can join as member.
- Both phones see the same current cycle.
- Either phone can log a reading and the other receives it.
- Removed member loses access.
- Non-member access is denied by rules tests.
- Local JSON backup exists before migration.
- Reverting to the last local-only build has been rehearsed.

## Test Checklist

### Auth

- New user can sign in.
- Signed-out user cannot access cloud data.
- Auth session persists across app restart.
- User can sign out.

### Roles And Invites

- First workspace creator becomes owner.
- Owner can generate an invite code.
- Spouse can join with a valid invite code.
- Used invite code cannot be reused.
- Expired invite code is rejected.
- Invalid invite code is rejected.
- Member cannot generate invite codes.
- Member cannot remove another member.
- Member cannot delete the workspace.
- Member cannot promote self to owner.

### Firestore Security Rules

- Non-member cannot read couple document.
- Non-member cannot read cycles.
- Non-member cannot write cycles.
- Member can read/write only their own couple workspace.
- Member cannot access another couple workspace.
- Owner can remove member.
- Removed member loses access immediately after rules evaluate against updated membership.

### Sync

- Log created on one phone appears on the other.
- Log edited on one phone appears on the other.
- New cycle started on one phone appears on the other.
- Completed cycle history syncs.
- Settings shared between spouses sync, except local reminder settings.
- Offline edit syncs after reconnect.
- Same-day edit conflict resolves by latest `updatedAt`.

### Migration

- Existing local cycles upload once.
- Existing local `currentCycleId` is preserved.
- Existing shared settings are preserved where applicable.
- Local reminder settings remain local.
- App does not silently overwrite existing cloud data.

### Notifications

- Each device can enable local reminders.
- Each device can choose its own reminder time.
- Turning reminders off cancels local scheduled notifications.
- Reminder text contains no health details.

### Backup And Export

- JSON backup export still works.
- JSON backup import still works or has a clear cloud-aware flow.
- CSV export still works.
- PDF chart export still works.

## Deferred Features

These are intentionally not part of v1:

- Photo capture/storage.
- App-layer encryption or full E2EE.
- Instructor accounts.
- Instructor sharing portal.
- Viewer-only role.
- Admin role.
- Remote spouse-update push notifications.
- Server-side reminders.
- Server-side fertility calculations.

## Assumptions

- Firebase is the chosen backend.
- Firestore is the shared chart database.
- Firebase Auth is the identity provider.
- Google/Apple sign-in is the preferred auth direction.
- Apple sign-in is required for iOS if Google sign-in is offered there.
- One-time invite code is the spouse invite mechanism.
- V1 uses local reminders only.
- V1 security is based on Firebase Auth, Firestore Security Rules, privacy hygiene, and user-controlled export/delete/remove flows.

## Dogfood V1 Implementation Notes

Implemented on branch `codex/cloud-sync-v1`.

### Android Dogfood Build

- `app.config.js` now resolves the stable app as:
  - Name: `Fidelis`
  - Android package: `com.daoster.app`
- `APP_VARIANT=dogfood` resolves the dogfood app as:
  - Name: `Fidelis Dogfood`
  - Android package: `com.daoster.app.dogfood`
- `eas.json` includes a `dogfood` profile using `APP_VARIANT=dogfood`, APK output, and the `dogfood` EAS channel.
- `app.config.js` sets a dogfood native URL scheme of `com.daoster.app.dogfood`.
- `expo-local-authentication` is included for optional device biometric/passcode app lock. This is a native module and requires a new dogfood build; do not rely on OTA alone for this feature.
- Verified with `npx expo config --json` and `APP_VARIANT=dogfood npx expo config --json`; the dogfood package does not replace `com.daoster.app`.

### Firebase Configuration

Only Dogfood reads Firebase config from Expo public env vars into `extra.firebase`:

```text
EXPO_PUBLIC_FIREBASE_API_KEY
EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN
EXPO_PUBLIC_FIREBASE_PROJECT_ID
EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET
EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID
EXPO_PUBLIC_FIREBASE_APP_ID
EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID
EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID
EXPO_PUBLIC_DOGFOOD_ALLOWED_EMAILS
```

`EXPO_PUBLIC_DOGFOOD_ALLOWED_EMAILS` is an optional comma-separated belt-and-suspenders client-side dogfood allowlist. Firestore remains the server-side enforcement layer and always requires either `dogfoodAllowedEmails` or `dogfoodAllowedUsers` docs.

Manual Firebase Console setup still required:

- Create/register a Firebase Android app for package `com.daoster.app.dogfood`.
- Enable Firestore.
- Enable Firebase Auth. Email/password is implemented for dogfood. Google Sign-In app code is implemented but the UI remains disabled until OAuth client IDs are supplied.
- Before publishing the hardened dogfood rules, confirm `dogfoodAllowedUsers/{firebase-auth-uid}` with boolean `enabled: true` for each intended account, including the owner. Verified email fallback applies only if the UID document does not exist (see Phase 2A).
- Deploy `firestore.rules`.
- Add SHA-1/SHA-256 fingerprints required by Google Sign-In. For Play-installed dogfood builds, use the Google Play Console App signing certificate fingerprints for package `com.daoster.app.dogfood`; keeping the EAS upload-key fingerprints registered too is useful for direct/internal builds.
- Enable the Google provider in Firebase Auth.
- Create or locate the Android OAuth client for package `com.daoster.app.dogfood` and the Web OAuth client for the Firebase project.
- Set `EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID` and `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` in the dogfood EAS environment, then rebuild dogfood so the native scheme and env config are present.

Current dogfood Firebase Android app:

```text
Firebase project: fidelis-dogfood
Firebase Android app id: 1:1054762540951:android:e70c43a2b8f9cb852b2ed2
Android package: com.daoster.app.dogfood
```

Google OAuth setup checklist:

1. In Google Play Console, open the `com.daoster.app.dogfood` app and copy the App signing certificate SHA-1 and SHA-256 fingerprints.
2. Add those fingerprints to the Firebase Android app. CLI form:

   ```sh
   npx firebase-tools -P fidelis-dogfood apps:android:sha:create 1:1054762540951:android:e70c43a2b8f9cb852b2ed2 <SHA_FINGERPRINT>
   ```

   Run it once for SHA-1 and once for SHA-256. EAS upload-key fingerprints can also be added for direct APK/AAB testing, but Play-installed builds need the Play App signing certificate.
3. In Firebase Console > Authentication > Sign-in method, enable Google.
4. In Google Cloud Console > APIs & Services > Credentials, confirm an Android OAuth client exists for package `com.daoster.app.dogfood` using the Play SHA-1. Also confirm a Web OAuth client exists for the same project.
5. Set the two EAS preview environment variables:

   ```sh
   npx eas-cli env:create preview --name EXPO_PUBLIC_GOOGLE_ANDROID_CLIENT_ID --value <ANDROID_OAUTH_CLIENT_ID> --visibility plaintext --non-interactive
   npx eas-cli env:create preview --name EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID --value <WEB_OAUTH_CLIENT_ID> --visibility plaintext --non-interactive
   ```

6. Verify before building/updating:

   ```sh
   npx eas-cli env:list --environment preview
   npx firebase-tools apps:sdkconfig ANDROID 1:1054762540951:android:e70c43a2b8f9cb852b2ed2 --project fidelis-dogfood --json
   ```

   The Firebase Android config should show at least one `oauth_client` entry after the SHA/OAuth setup propagates.
7. Create a fresh dogfood Play build because App Lock and native Google Sign-In add native modules:

   ```sh
   npx eas-cli build --profile dogfoodPlay --platform android --non-interactive
   ```

### Product Language

Use "family chart" in user-facing copy instead of "workspace." "Workspace" remains acceptable in backend/data-access code and this technical plan when referring to the Firestore authorization container. The UI should feel like a shared chart for a married couple, not a work collaboration tool.

Preferred copy direction:

- "Create workspace" -> "Start your family chart"
- "Join workspace" -> "Join your family chart"
- "Workspace members" -> "Family members"
- "Delete workspace" -> "Delete family chart"
- "Shared workspace" -> "Shared family chart"

### Implemented App Behavior

- Firebase Auth + Firestore repository layer added under `src/services/cloudSync`.
- Firebase Auth is initialized with React Native AsyncStorage persistence instead of the default browser persistence path.
- Google Sign-In is wired through native `@react-native-google-signin/google-signin` and Firebase `GoogleAuthProvider`, and remains config-gated until OAuth client IDs are available.
- Optional App Lock is available in Settings > Privacy. It uses the device lock screen, fingerprint, or face unlock before showing local/cloud chart screens. The setting is local to each device and is not written to Firestore shared settings.
- Zustand remains the screen-facing state layer.
- Firestore becomes the source of truth after sign-in and workspace setup.
- Shared settings sync only `conservativeMode` and `intention`; notification permission, reminder time, and App Lock remain local.
- Owner/member roles are represented in `couples/{coupleId}/members/{uid}`.
- Owners can create one-time invite codes, remove members, and delete a workspace. Workspace deletion removes cycles, invite codes, and shared settings, marks members removed, and marks the couple document deleted.
- Members can read/write shared cycle data and shared app settings but cannot invite/remove/delete.
- Invite code records store `codeHash`, not the raw code. The raw code is shown once in Settings after creation.
- Migration prompts before uploading local cycle data and blocks automatic upload when the workspace already has cloud cycles.
- JSON backup, CSV export, and PDF export continue to read from the Zustand screen-facing state.
- Daily reminder notification copy is neutral: `Fidelis` / `Time to log today.`
- Console logging of backup/export/notification errors was removed to avoid accidental sensitive data leakage.
- Real-device dogfood onboarding was verified after deploying a rules fix that lets an allowlisted invitee read only their own pending member document during the invite transaction.

### Security Rules

Added:

- `firebase.json`
- `firestore.rules`
- `firestore.indexes.json`

Rules deny by default and enforce:

- Auth required for app data.
- Active members only for couple, cycle, and shared settings access.
- Owners only for invite creation, member removal, and workspace deletion.
- Member role cannot be changed through member updates.
- Join flow can create only the joining user's `member` record as `member`, tied to a same-batch invite-code use.
- User profile documents are restricted to non-health account metadata fields.
- Profile access and family data reads/writes require current tester approval as well as the applicable membership/role check. Authentication alone is not authorization.
- Invitees may read only `couples/{coupleId}/members/{request.auth.uid}` before joining so the client transaction can safely check whether the account is already a member. They cannot list members or read other member documents until active membership exists.

### Known Limitations / Follow-Up

- Google sign-in, app lock, and sign-in persistence were reported working on the owner's Play-installed dogfood build in earlier testing. Those reports are historical, not verification of the November reliability changes or of both phones.
- Builds predating native Google Sign-In and App Lock still require a native update. Verify the installed native build/runtime before publishing any OTA; do not assume all dogfood installs contain the same modules.
- Auth persistence uses React Native AsyncStorage. Re-verify restart and OTA behavior on both current devices.
- User-facing "workspace" copy has been replaced with "family chart"; backend collection names and repository concepts remain stable unless a later migration justifies renaming them.
- See Phase 2A for current emulator coverage. Live rule publication is separate from OTA delivery.
- Full E2EE, photo storage, instructor sharing, complex roles, server reminders, and remote push remain deferred.

## Reliability Pass - November 13, 2026

Local changes on `codex/cloud-sync-v1`; no OTA, AAB, Firebase deployment, or cloud data changes are part of this pass.

### Changes

- Startup explicitly awaits Zustand persistence hydration, replacing the fixed 500 ms delay. Storage failure blocks initialization with a retry action, without clearing stored data.
- Auth/profile/allowlist lookup failure preserves the Firebase Auth session. Chart access remains blocked until authorization succeeds; this is not an allowlist bypass. Client allowlist checks now require boolean `true`, matching the rules.
- Auth restoration (including after a fresh sign-in) and initial chart sync have bounded waits and a retry screen. Old callbacks after retry/unsubscribe cannot reopen a stale chart. The chart no longer appears in sync-error mode.
- Store chart mutations are blocked unless local-only or connected to a ready family. Failed writes stop chart access and explain that retry reloads cloud data and the failed edit must be checked/re-entered. Local device preferences are not shared.
- Cloud cache is tagged separately from original local data, so it does not become a new migration candidate every startup. This marker cannot retroactively identify untagged old caches; an older install may still need one explicit Keep Cloud decision.
- JSON/CSV imports into an empty family are staged separately from live cycles/settings and persisted until confirmation or dismissal. A new deliberate import reopens confirmation even after an earlier dismissal. Imports are bound to the target family; imports into non-empty families are rejected without changing chart data.
- Local reset and mock-data controls are disabled for cloud charts. Local backup restore preserves device app-lock preference. CSV file import uses Expo's legacy file API and no longer logs caught import errors.
- Migration rechecks server data, checks target IDs, and writes in a transaction. Cycle saves update family metadata atomically with the cycle, allowing concurrent current-client writes to invalidate the migration transaction. Existing cycle IDs are never overwritten by migration.

### Verification Commands

```sh
npm test -- --runInBand --no-watchman
npx --no-install tsc --noEmit
APP_VARIANT=dogfood npx --no-install expo export --platform android --output-dir /private/tmp/fidelis-reliability-android
git diff --check
```

New suites: `cloudLifecycle.test.ts` (store/session/hydration/import behavior) and `firestoreRepository.test.ts` (mocked Auth/Firestore failure, authorization, and migration paths). These are not emulator rules tests or device tests.

Results: 6 Jest suites / 99 tests passed; TypeScript and diff checks passed; Android Hermes bundle export passed. The initial sandboxed export was stopped after Watchman could not write its launch configuration; the approved local rerun succeeded. Non-blocking baseline-browser-mapping age and terminal-color warnings remain. Config evaluation confirmed stable `Fidelis` / `com.daoster.app` and dogfood `Fidelis Dogfood` / `com.daoster.app.dogfood`.

Files changed: `App.tsx`, `src/store/index.ts`, `src/services/cloudSync/{repository,firestoreRepository}.ts`, `src/screens/{MigrationScreen,SettingsScreen}.tsx`, `src/utils/{backupData,importData}.ts`, the two new test suites, this plan, and `CHECKLIST.md`. Existing-profile refresh no longer rewrites `activeCoupleId`, avoiding stale refreshes undoing a concurrent family selection.

### November Limits (historical)

- No durable offline write queue or automatic retry of failed chart edits. A failed optimistic write is not a confirmed cloud save; reload and inspect before re-entering it. Offline/reconnect and process-death behavior remain device acceptance tests.
- Migration supports empty families only, up to 450 cycles per atomic upload. There is no merge/replace workflow for a populated family. Concurrent older clients that write different cycle IDs without an atomic family metadata update are not fully serialized by the new migration guard; use updated clients and pause edits during import.
- The current cycle is still derived from the latest incomplete cloud cycle. Whole-cycle last-write-wins behavior and non-atomic rollover across two cycles remain follow-up work.
- Firestore Security Rules emulator coverage remains outstanding. No rules were changed or deployed in this pass.

### Before Release

1. Verify current Play build/runtime and native Google sign-in/app-lock modules on each phone. Keep stable `com.daoster.app` and exported backups intact.
2. With synthetic data, sign in, force-close/reopen, and verify no extra login or repeated migration prompt. Repeat with app lock enabled.
3. Launch without connectivity; verify a bounded retry screen, no false logout, and recovery after reconnection. Verify a failed save cannot be followed by untracked edits.
4. Confirm both accounts can access the same family and that an edit on either phone reaches the other after restart.
5. On a disposable empty test family, stage/import/cancel/restart a JSON backup. Confirm no upload before confirmation, no settings/lock changes, and no overwrite when the family already has data. Do not delete a real family to test this.
6. Verify JSON/CSV/PDF exports and local reminders on-device. Run rules emulator tests before a production merge.

References: [Zustand persistence lifecycle](https://zustand.docs.pmnd.rs/reference/integrations/persisting-store-data), [Firestore transaction behavior](https://firebase.google.com/docs/firestore/manage-data/transactions).

## Local-first Android dogfood - December 29, 2026

- First sign-in and the first verified snapshot need a connection. Later launches can
  show the saved family chart with a matching persisted Firebase account and the device
  lock satisfied, while the server rechecks access. No cached access on sign-out,
  account mismatch or confirmed denial. Revocation cannot be detected while offline.
- Zustand saves each local change and its pending operation together in AsyncStorage.
  Replay waits for server-backed family, membership, cycles and settings snapshots.
  Pending operations are scoped by UID and family; sign-out hides them rather than
  uploading them through another account. The data is not end-to-end encrypted.
- Each write transaction reads the current cycle and applies the intended day log
  or checkmark, preserving other days and the independent checkmark/log field.
  Same-field manual edits use last committed write. Cycle rollover is one transaction.
  The family root has one opaque last-operation receipt per installation under
  `syncReceipts` to handle restarts after server commit but before local acknowledgement.
- The header shows pending edits or reconnection. Transient failures retry while the
  app runs. No Android background service: force-closing stops sync until next launch.
  Only server-acknowledged data can be restored on a replacement phone. Sync is not
  versioned backup; retain separate JSON exports. See Phase 2B for recovery from
  competing rollovers and other rejected chart edits.
- Explicit JSON import: an owner may extend a populated family only when all existing
  cycle IDs and days are preserved. The preview counts additions and flags closing
  the current cycle. Recheck the reviewed history and role at commit; preserve family
  settings. No replacement, deletion or fuzzy matching. CSV remains empty-family only.
  A legacy cloud test cycle absent from the backup blocks extension; do not delete it
  to bypass this. Empty-family import still requires confirmation. Pause editing on
  older clients while importing. 450-cycle limit remains.

### Phase 2E: Reminder privacy and Android navigation (December 31, 2026)

Release target: Android Dogfood 0.9.1 only. No native or Firestore rules changes.

- After successful store hydration, check existing Android daily requests
  without delaying startup or asking for permission. Replace only the known
  old reminder with neutral copy using its existing ID and scheduled time.
  Remove it if reminders are disabled. A missing request stays missing.
  Settings changes take priority over a pending read. A native failure can
  leave an old request in place until a subsequent successful launch.
- The log form reserves the bottom system inset outside its scroll area.
  Save Log and Update Log remain reachable with three-button navigation.
- Repeated the offline stable upgrade on the Android 15 emulator described
  below. The single 08:15 request retained its ID and alarm time with neutral
  content after upgrade and cold restart. Verified scheduling, not delivery.
  Center taps on both actions worked and the edited entry survived restart.
- Nine new regression cases; 192 Jest tests passed. TypeScript and stable
  and Dogfood Android exports passed, including bundle isolation checks.

### Phase 2D: Offline replay and backup ownership (December 30, 2026)

Published December 30, 2026 to Android Dogfood 0.9.1. Verified the live
`dogfood` channel serves update `01a2cb0f-7a67-708e-850f-2c765981bb32`
(About: `5981bb32`). The owner confirmed this ID on-device. No native or Firestore
rules changes.

- Automatic second peaks only fill an empty, still-eligible day. Recheck the
  local chart, pending overlay and transaction snapshot. A stale automatic
  edit is acknowledged without rewriting the cycle. Recognize older queued
  automation by its generated note, auto flag and absent bleeding selection;
  manual entries can also carry the auto flag.
- Bind a staged backup to both the initiating UID and family, even for an
  empty chart. Recheck after file selection or repair, before showing or
  confirming the review, and against the user's active family in the upload
  transaction. Another account in the same family cannot confirm or dismiss it.
- The original account can resume after restart. A pre-2D cloud import with
  no recorded owner must be selected again. Pre-sign-in local charts still
  require explicit upload confirmation after the first verified family snapshot.
- 183 Jest tests passed, including 13 new regressions. TypeScript, both demo
  Firestore emulator suites and Android exports with bundle isolation passed.

### Phase 2C: Stable isolation (December 30, 2026)

Published Android Dogfood 0.9.1 / 67e64182. The owner confirmed the session
persisted and the chart displayed correctly.

- Named EAS builds take precedence over inherited variant variables. Stable
  uses the existing `com.daoster.app` sandbox. It does not load the Dogfood
  services file, include Firebase config, link Google Sign-In or include the
  Firebase/Google sign-in SDKs in its JS bundle. Local startup does not require
  the Dogfood crypto or biometric modules missing from the stable binary.
- Cloud activation requires Android, native application ID
  `com.daoster.app.dogfood`, a matching Expo package and the Dogfood flag.
  A Dogfood install with incompatible metadata or missing Firebase config
  cannot switch to editing cached family data as a local chart.
- Stable keeps the existing version-0 `marquette-storage` key and reads/writes
  cycles, current cycle ID and settings only. No migration snapshot, auth,
  pending writes or recovery queue. A family cache or unsent queue blocks
  hydration without overwriting storage. No change to the Dogfood storage key.
- Local checks: 170 Jest tests, TypeScript and diff checks. Synthetic tests
  cover opening a stable chart, local edits, JSON round-trip, CSV and completed
  cycle PDF generation, plus neutral reminders with mocked native services.
  Actual Android autolinking output showed Google Sign-In only for Dogfood.
  Both Hermes exports passed. Source maps showed zero Firebase and Google
  sign-in modules in stable, both SDKs present in Dogfood.
- Separately verify Dogfood login, unlock and sync on the new code.
  Never uninstall the daily app or clear its storage.

#### Stable rehearsal (December 31, 2026)

- Android 15 ARM64 emulator, airplane mode, synthetic data only. Used two
  test-signed copies of the stable 0.9.0 APK with the same native runtime,
  package and version code. Installed the original bundle, the stable Hermes
  export from `df13652`, then the original again with `adb install -r`.
  This checks bundle compatibility and local storage, not Play delivery,
  EAS OTA transport, a version-code downgrade or a new native build.
- Imported one closed and one open cycle via the old JSON picker. The
  persisted chart and settings were byte-identical after upgrade. A new
  entry survived offline restart. JSON matched the edited chart and settings,
  CSV contained both cycles and the PDF parsed as one page. No external
  sharing was tested. Rollback preserved the edited state byte for byte
  and the old app displayed the new entry after cold start.
- Resolved in 2E: an existing daily reminder retained the old wording after
  upgrade. Changing the time scheduled a neutral reminder. Verified the
  scheduled request, not notification delivery.
- Resolved in 2E: on a 720x1520 screen with three-button navigation, the system
  bar covered most of Save Log / Update Log even at maximum scroll. Also
  reproduced on the prior stable bundle.

Repeat local bundle checks, once with `VARIANT=stable` and once with
`VARIANT=dogfood` in a shell without `EAS_BUILD_PROFILE`:

```sh
APP_VARIANT="$VARIANT" npx --no-install expo config --type public
APP_VARIANT="$VARIANT" npx --no-install expo-modules-autolinking react-native-config --platform android --json
APP_VARIANT="$VARIANT" npx --no-install expo export --platform android --source-maps --output-dir "/private/tmp/fidelis-2c-$VARIANT"
```

Inspect the Android `.hbc.map` sources for `node_modules/@firebase/`,
`node_modules/firebase/` and `node_modules/@react-native-google-signin/`.
Keep config output and source maps private.

### Phase 2B: Chart integrity and recovery (December 30, 2026)

Published December 30, 2026 to Android Dogfood 0.9.1. The live manifest for
`01a2caf0-f2b5-7583-a7e9-ec6dc22191e6` matched the exported bundle and the owner
confirmed `c22191e6` in About. No rules change or live import.

- End dates are inclusive. A new cycle closes its predecessor the day before
  the new start. After confirmation when entries will move, split logs by date,
  keep their fields, renumber the moved days and recompute derived values.
  Replay splits the latest server cycle inside the transaction. Adding a past
  cycle checks for overlap locally and again against server data.
- JSON import, extension and Start Fresh validate history before writes. Require
  valid dates, distinct IDs and daily dates, no overlapping cycles, correct day
  indices and matching current cycle. For legacy JSON missing the current-cycle
  field, infer it only from an otherwise valid history.
- The picker can offer an in-memory repair when a stored length proves a
  one-day overlap, a logged day fills a one-day gap, or a misplaced entry belongs
  in the next cycle. Retain identical boundary duplicates once; reject differences
  instead of selecting a winner. The repaired copy must validate and the user
  must opt in. Cancelling leaves the original backup and chart untouched.
  Existing upload confirmation and owner replacement restrictions still apply.
- A form draft survives unrelated sync updates. Changed source entries require
  confirmation before saving over them. Same-field manual writes from separate
  phones still use last commit wins. Pending deletes require the reviewed closed
  cycle to match; legacy pending deletes without a comparison copy fail closed.
- Rejected chart edits (e.g. competing rollovers) and dependent changes stay in
  device storage, apart from the retry queue. Rebuild from the server snapshot
  plus remaining edits and continue unrelated uploads. Network failures still
  retry; permission failures still lock the chart. These checks are client
  safeguards, not server enforcement against modified clients.
- After pending changes settle, **Review** is visible only for the verified
  account and family. Re-enter changes manually where appropriate. Going back
  keeps the copies; removal requires confirmation and does not change Firestore.
  Export produces a separate private reference JSON, not an importable backup.
  Recovery edits are not included in normal backups, not end-to-end encrypted,
  and cannot be recovered from Firebase after uninstall or device loss.

Local checks: `npm test -- --runInBand --no-watchman` (150 passing),
`npx --no-install tsc --noEmit`, `git diff --check`, and Android Expo export
with `APP_VARIANT=dogfood`. Device check after publication, **disposable family
and synthetic entries only**:

1. Start with the same open cycle on both phones. Put B offline. Start a new
   cycle on B and save a test note. On A, start a new cycle before reconnecting B.
2. Reconnect B. Confirm the chart from A is intact, B's rejected changes appear
   under Review after restart, and a new unrelated edit syncs. Export the saved
   copies privately, then remove them and verify A's chart is unchanged.

### Phase 2A: Dogfood authorization (December 29, 2026)

Deployed December 29, 2026 (Pacific). Verified the default Firestore release on
`fidelis-dogfood` against the local rules (ruleset `a051b6f3-4b63-4764-ab5b-af946a733672`).
Verified the Android `dogfood` channel served runtime `0.9.1`, update
`01a2c5aa-9f45-7832-9f4c-3577e37f8bd2` (About: `e37f8bd2`), matching the exported bundle.
The owner reported normal operation after the update. Full two-account
verification on a disposable family remains separate.

- Prefer explicit Firebase Auth UID approval. If a UID document exists, only boolean
  `enabled: true` grants access. To revoke, set `enabled: false` rather than deleting
  the document. If absent, only a verified Firebase email with a matching lowercase
  `dogfoodAllowedEmails/{email}` document and boolean `enabled: true` qualifies.
  Revoking a UID overrides a matching email grant. Email/password users without
  verified addresses need UID approval. This gates Firestore, not creation of Auth
  accounts. Disabling access cannot erase previously downloaded or offline data.
- Only an owner can list invites. An approved invitee can get an unexpired,
  unused invite by its exact document ID. Treat both invite IDs and codes as
  sensitive. Acceptance writes the caller's member record and consumes the invite
  together. Clients issue seven-day codes; rules allow up to eight days for clock skew.
  Creator metadata is immutable; members may still edit chart data and sync receipts.
- Removal preserves the member record. On an access error, use Retry while online
  or sign back in. The app rechecks that record before opening the stored family.
  Removed users return to family selection without rewriting their profile pointer.
  Only a code created AFTER removal can reactivate the same UID, always as member.
  After a tester is disabled, re-enabling the UID restores any still-active membership;
  remove the member too if they must require a new invite.

Run with Java 21 and project dependencies installed; the synthetic project uses
the emulator only:

```sh
npx --yes firebase-tools@14 emulators:exec --only firestore --project demo-fidelis-restore "node --test --test-concurrency=1 scripts/test-access-rules.cjs scripts/test-restore-rules.cjs"
```

Rollout (not automatic): verify intended UID grants, review active members, and
let outstanding pre-hardening invites expire before sharing more codes. Old rules
allowed approved users to list invite records. Verify the target project and
compare the live rules with this branch before publishing Firestore rules only.
Publish the compatible Android Dogfood OTA separately (no native module changes).
Smoke-test owner sign-in, edit, removal and fresh rejoin on a disposable family;
do not remove real members or reset chart data for this test.

### Start Fresh from Backup (Android Dogfood only)

Published Android Dogfood OTA 0.9.1 / f797c984. The delivered bundle matched
the local export. Jest (133 tests), TypeScript and the local demo rules test
passed. Live rule deployment and device restore verification are separate steps.

This is a separate owner action, never a fallback for a failed import. Export both
charts privately first. Keep the stable app as the daily record until verified.
Pause edits, sign-ins and invites on other devices, and wait for pending sync.
Use Settings > Start Fresh from Backup only to discard a single open test cycle.
Review the outgoing cycle and incoming counts, then cancel or select Replace Test Cycle.
The review is memory-only and stays behind the app lock. It is not a queued edit.

- Requires the online creator/owner, no other active member, no outstanding unexpired
  invite and no pending edit for this account/family. The backup needs a different
  set of IDs, 1-450 cycles, daily data and a valid current cycle. Invalid dates,
  overlapping history and misplaced daily logs block the operation; no automatic repair.
- The repository checks the account, profile, family, owner, original chart and all
  target IDs before writing. One transaction replaces only the test cycle and touches
  family update metadata. Membership, settings, app lock and local reminders stay intact.
  Collection listings are not transactional; do not race an invite or an older client.
- A server readback compares normalized cycle IDs, dates, derived fields and daily
  logs. An inconclusive readback is not an instruction to retry. Reconnect, review
  history and export independently before editing. No automatic rollback.
- The local rules restrict direct deletion of open cycles to owners. The sole-member,
  review and backup checks are client safeguards, not security rules. Members can
  still edit charts, including completing a cycle. Publish rules separately from OTA.
  Local test (Java 21): `npx --yes firebase-tools@14 emulators:exec --only firestore --project demo-fidelis-restore "node scripts/test-restore-rules.cjs"`.

### Offline launch follow-up (December 29)

Play build 7 (0.9.1) showed the sign-in form after an airplane-mode launch and
remained there after reconnecting. Signing back in and restarting online worked.
An isolated SDK network failure did not reproduce the session loss. Device retest
is required; do not use real edits for acceptance testing.

On a cold Dogfood launch with a previously verified chart, check the default
Firebase JS 12 React Native session in AsyncStorage for the same UID and app.
This depends on the SDK's storage format: rerun the native persistence test on
SDK upgrades. No credentials are copied to Zustand. The first OTA (ID ending
`27decd0f`) was served by EAS, but the phone still showed sign-in. Its running
update ID was not confirmed. The Play and OTA Firebase project and API key match.

Follow-up: show a matching saved session under the usual device lock before the
network check finishes. A credential-free HEAD to the Auth host requests no cache
and has a four-second deadline. Require a real HTTP response before starting Auth
for a saved chart. Offline retries with a matching session run every 15 seconds.
An unreadable session or missing/mismatched offline identity locks the chart
and shows a retry message instead of erasing the cache. A live null user still
signs out. Server membership verification gates uploads. Offline mode cannot
detect a remote revocation until reconnect.

Settings > About, sign-in and the retry screen show the last eight characters of
the running Dogfood OTA ID (or bundled). Check this before airplane-mode testing.
Zustand's initial storage read now times out after 10 seconds and allows retry;
late results cannot overwrite a retry. This does not diagnose a native launch stall.

### Two-Android acceptance test (not yet run)

1. Keep the stable app and its backup untouched. Verify both dogfood build versions
   and native modules. Use two separate approved **test** UIDs and a disposable
   synthetic family, never a spare tester in the real family. No real backup needed.
2. Owner creates the test chart and invite. Spare Android joins with its own test
   account. Verify both see the same synthetic chart. Enable app lock; restart.
3. Put the spare offline. Log a test day, wait for local persistence, force-close,
   reopen offline and unlock. Confirm the edit is present. On the other phone edit a
   different date. Reconnect the spare and open both apps. Confirm both dates on
   both phones, pending cleared, and no duplicate edits after restart. Reverse roles.
4. Test denied access, account switch, rollover, local-only reminders and JSON
   preview/cancel with synthetic histories. Verify conflicts do not overwrite data.
5. Only after acceptance: export a fresh stable JSON and retain an independent copy.
   Preview once on the owner's dogfood account; stop on a conflict. Verify history
   before switching daily use. A spouse joins the same chart, no second import.

Checks: `npm test -- --runInBand --no-watchman`, `npx --no-install tsc --noEmit`,
`APP_VARIANT=dogfood npx --no-install expo export --platform android --output-dir /private/tmp/fidelis-offline-android`,
and `git diff --check`. Mocked tests do not replace device or security rules tests.
