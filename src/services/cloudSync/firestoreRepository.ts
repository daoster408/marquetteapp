import '../../polyfills/crypto';
import {
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithCredential,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updateProfile,
  User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  getDoc,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  Timestamp,
} from 'firebase/firestore';
import { AppSettings, CloudUser, CloudWorkspaceData, CoupleMember, CoupleWorkspace, Cycle, MigrationSnapshot, SharedAppSettings } from '../../types';
import { containsDate, normalizeCycleData, overlaps, splitCycle, validateHistory } from '../../utils/cycleData';
import { getCycleDay } from '../../utils/marquetteAlgorithm';
import { isEmailInDogfoodAllowlist, normalizeDogfoodAccessEmail } from './access';
import { createInviteCode as createRawInviteCode, hashInviteSecret, parseInviteCode } from './inviteCodes';
import { deferOfflineRestore, getDogfoodAllowedEmails, getFirebaseServices, isDogfoodBuild, isFirebaseConfigured, isGoogleConfigured } from './firebase';
import { AuthCredentials, CloudRepository, SessionReadError } from './repository';
import { reviewExtension, sameCycle, toSharedSettings, validateFreshStart } from './migration';
import { dayLogToFirestore } from './serialization';
import { applyDay, ChartConflictError, isAutomaticEntry, isTransient } from './edits';

const DOGFOOD_ACCESS_ERROR =
  'This dogfood build is limited to approved testers. Ask the family chart owner to add this account to the Firebase dogfood allowlist.';

function timestampToIso(value: unknown): string | undefined {
  if (value instanceof Timestamp) {
    return value.toDate().toISOString();
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  return typeof value === 'string' ? value : undefined;
}

function toCloudUser(user: User, profile?: Partial<CloudUser> | null): CloudUser {
  return {
    uid: user.uid,
    displayName: user.displayName || profile?.displayName || null,
    email: user.email || profile?.email || null,
    photoURL: user.photoURL || profile?.photoURL || null,
    activeCoupleId: profile?.activeCoupleId || null,
  };
}

function toMember(uid: string, data: Record<string, any>): CoupleMember {
  return {
    uid,
    role: data.role === 'owner' ? 'owner' : 'member',
    joinedAt: timestampToIso(data.joinedAt),
    invitedBy: typeof data.invitedBy === 'string' ? data.invitedBy : undefined,
    removedAt: timestampToIso(data.removedAt) || null,
  };
}

function toCouple(id: string, data: Record<string, any>): CoupleWorkspace {
  return {
    id,
    createdBy: String(data.createdBy || ''),
    createdAt: timestampToIso(data.createdAt),
    updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : undefined,
    updatedAt: timestampToIso(data.updatedAt),
    deletedAt: timestampToIso(data.deletedAt) || null,
  };
}

function toCycle(id: string, data: Record<string, any>): Cycle {
  return normalizeCycleData({
    id,
    startDate: String(data.startDate),
    endDate: typeof data.endDate === 'string' ? data.endDate : undefined,
    days: Array.isArray(data.days) ? data.days : [],
    peakDay: typeof data.peakDay === 'number' ? data.peakDay : undefined,
    cycleLength: typeof data.cycleLength === 'number' ? data.cycleLength : undefined,
    lutealPhaseLength: typeof data.lutealPhaseLength === 'number' ? data.lutealPhaseLength : undefined,
    isComplete: Boolean(data.isComplete),
  });
}

function cycleToFirestore(cycle: Cycle, uid: string) {
  return {
    id: cycle.id,
    startDate: cycle.startDate,
    endDate: cycle.endDate || null,
    days: cycle.days.map(dayLogToFirestore),
    peakDay: cycle.peakDay || null,
    cycleLength: cycle.cycleLength || null,
    lutealPhaseLength: cycle.lutealPhaseLength || null,
    isComplete: cycle.isComplete,
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };
}

async function assertDogfoodAccess({ email, uid, emailVerified }: User): Promise<void> {
  if (!isDogfoodBuild()) return;

  const normalizedEmail = normalizeDogfoodAccessEmail(email);
  if (!normalizedEmail) {
    throw new Error(DOGFOOD_ACCESS_ERROR);
  }

  const configuredEmails = getDogfoodAllowedEmails();
  if (configuredEmails.length > 0 && !isEmailInDogfoodAllowlist(normalizedEmail, configuredEmails)) {
    throw new Error(DOGFOOD_ACCESS_ERROR);
  }

  const { db } = getFirebaseServices();
  const uidAccessSnapshot = await getDocFromServer(doc(db, 'dogfoodAllowedUsers', uid));
  if (uidAccessSnapshot.exists()) {
    if (uidAccessSnapshot.data().enabled !== true) throw new Error(DOGFOOD_ACCESS_ERROR);
    return;
  }

  if (emailVerified !== true) throw new Error(DOGFOOD_ACCESS_ERROR);
  const accessSnapshot = await getDocFromServer(doc(db, 'dogfoodAllowedEmails', normalizedEmail));
  if (!accessSnapshot.exists() || accessSnapshot.data().enabled !== true) {
    throw new Error(DOGFOOD_ACCESS_ERROR);
  }
}

function assertConfiguredDogfoodAccess(email?: string | null): void {
  if (!isDogfoodBuild()) return;

  const configuredEmails = getDogfoodAllowedEmails();
  if (configuredEmails.length > 0 && !isEmailInDogfoodAllowlist(email, configuredEmails)) {
    throw new Error(DOGFOOD_ACCESS_ERROR);
  }
}

async function ensureUserProfile(user: User): Promise<CloudUser> {
  const { db } = getFirebaseServices();
  const userRef = doc(db, 'users', user.uid);
  const existing = await getDocFromServer(userRef);
  const existingData = existing.exists() ? (existing.data() as Partial<CloudUser>) : null;
  const profile = toCloudUser(user, existingData);
  if (profile.activeCoupleId) {
    // Removal leaves a tombstone. Don't retry a denied chart forever or write a
    // stale family selection over a concurrent join from a second phone.
    const member = await getDocFromServer(doc(db, 'couples', profile.activeCoupleId, 'members', user.uid));
    if (!member.exists() || member.data().removedAt !== null) profile.activeCoupleId = null;
  }

  await setDoc(userRef, {
    uid: user.uid,
    displayName: user.displayName || existingData?.displayName || null,
    email: user.email || existingData?.email || null,
    photoURL: user.photoURL || existingData?.photoURL || null,
    // Session refresh must not overwrite a family selected by a concurrent join.
    ...(!existingData ? { activeCoupleId: null, createdAt: serverTimestamp() } : {}),
    lastSignedInAt: serverTimestamp(),
  }, { merge: true });

  return profile;
}

export const firestoreCycleRepository: CloudRepository = {
  isConfigured() {
    return isFirebaseConfigured();
  },

  isGoogleSignInConfigured() {
    return isGoogleConfigured();
  },

  subscribeToAuth(onChange, onError, onRestoring, cachedUid) {
    if (!isFirebaseConfigured()) {
      onChange(null);
      return () => undefined;
    }

    let generation = 0;
    let cancelled = false;
    const observe = () => onAuthStateChanged(getFirebaseServices().auth, async user => {
      if (cancelled) return;
      const currentGeneration = ++generation;
      if (!user) {
        onChange(null);
        return;
      }

      onRestoring?.(user.uid);
      try {
        await assertDogfoodAccess(user);
        const profile = await ensureUserProfile(user);
        if (currentGeneration === generation) onChange(profile);
      } catch (error) {
        // Authorization/network failures must not destroy a valid Auth session.
        if (currentGeneration === generation) {
          onError?.(isTransient(error) && error instanceof Error ? error :
            new Error('Unable to open your family chart. Check your connection and retry. If this continues, confirm that this account is approved for dogfood.'));
        }
      }
    });
    let unsubscribe: (() => void) | undefined;
    if (cachedUid) {
      void deferOfflineRestore(cachedUid, () => {
        if (!cancelled) onRestoring?.(cachedUid);
      }).then(offline => {
        if (cancelled) return;
        if (offline) {
          onError?.(Object.assign(new Error('Waiting for a connection.'), { code: 'unavailable' }));
        } else {
          unsubscribe = observe();
        }
      }).catch(error => {
        if (!cancelled) onError?.(error instanceof SessionReadError ? error :
          new Error('Saved sign-in could not be opened. Restart Dogfood and retry.'));
      });
    } else {
      unsubscribe = observe();
    }
    return () => {
      cancelled = true;
      generation++;
      unsubscribe?.();
    };
  },

  async signInWithEmail({ email, password }) {
    const { auth } = getFirebaseServices();
    const normalizedEmail = normalizeDogfoodAccessEmail(email);
    assertConfiguredDogfoodAccess(normalizedEmail);
    await signInWithEmailAndPassword(auth, normalizedEmail, password);
  },

  async signUpWithEmail({ email, password, displayName }) {
    const { auth } = getFirebaseServices();
    const normalizedEmail = normalizeDogfoodAccessEmail(email);
    assertConfiguredDogfoodAccess(normalizedEmail);
    const credential = await createUserWithEmailAndPassword(auth, normalizedEmail, password);
    if (displayName?.trim()) {
      await updateProfile(credential.user, { displayName: displayName.trim() });
    }
  },

  async signInWithGoogle({ idToken, accessToken }) {
    if (!idToken && !accessToken) {
      throw new Error('Google sign-in did not return a usable credential.');
    }

    const { auth } = getFirebaseServices();
    const credential = GoogleAuthProvider.credential(idToken || undefined, accessToken || undefined);
    await signInWithCredential(auth, credential);
  },

  async signOut() {
    const { auth } = getFirebaseServices();
    await firebaseSignOut(auth);
  },

  async getUserProfile(uid) {
    const { db } = getFirebaseServices();
    const snapshot = await getDoc(doc(db, 'users', uid));
    if (!snapshot.exists()) return null;
    return snapshot.data() as CloudUser;
  },

  subscribeToWorkspace(coupleId, onChange, onError) {
    const { db } = getFirebaseServices();
    let couple: CoupleWorkspace | null = null;
    let cycles: Cycle[] = [];
    let settings: SharedAppSettings = { conservativeMode: false, intention: 'TTA' };
    let members: CoupleMember[] = [];
    let hasCoupleSnapshot = false;
    let hasCyclesSnapshot = false;
    let hasSettingsSnapshot = false;
    let hasMembersSnapshot = false;

    const emit = () => {
      if (!hasCoupleSnapshot || !hasCyclesSnapshot || !hasSettingsSnapshot || !hasMembersSnapshot) {
        return;
      }

      onChange({ couple, cycles, settings, members });
    };

    const unsubscribers = [
      onSnapshot(doc(db, 'couples', coupleId), { includeMetadataChanges: true }, snapshot => {
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        hasCoupleSnapshot = true;
        couple = snapshot.exists() ? toCouple(snapshot.id, snapshot.data()) : null;
        emit();
      }, onError),
      onSnapshot(query(collection(db, 'couples', coupleId, 'cycles'), orderBy('startDate', 'asc')), { includeMetadataChanges: true }, snapshot => {
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        hasCyclesSnapshot = true;
        cycles = snapshot.docs.map(item => toCycle(item.id, item.data()));
        emit();
      }, onError),
      onSnapshot(doc(db, 'couples', coupleId, 'settings', 'app'), { includeMetadataChanges: true }, snapshot => {
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        hasSettingsSnapshot = true;
        if (snapshot.exists()) {
          const data = snapshot.data();
          settings = {
            conservativeMode: Boolean(data.conservativeMode),
            intention: data.intention === 'TTC' ? 'TTC' : 'TTA',
          };
        }
        emit();
      }, onError),
      onSnapshot(collection(db, 'couples', coupleId, 'members'), { includeMetadataChanges: true }, snapshot => {
        if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
        hasMembersSnapshot = true;
        members = snapshot.docs.map(item => toMember(item.id, item.data()));
        emit();
      }, onError),
    ];

    return () => unsubscribers.forEach(unsubscribe => unsubscribe());
  },

  async createWorkspace(owner, settings) {
    const { db } = getFirebaseServices();
    const coupleRef = doc(collection(db, 'couples'));
    const batch = writeBatch(db);

    batch.set(coupleRef, {
      createdAt: serverTimestamp(),
      createdBy: owner.uid,
      updatedAt: serverTimestamp(),
      updatedBy: owner.uid,
      deletedAt: null,
    });
    batch.set(doc(coupleRef, 'members', owner.uid), {
      uid: owner.uid,
      role: 'owner',
      joinedAt: serverTimestamp(),
      removedAt: null,
    });
    batch.set(doc(coupleRef, 'settings', 'app'), {
      ...toSharedSettings(settings),
      updatedAt: serverTimestamp(),
      updatedBy: owner.uid,
    });
    batch.set(doc(db, 'users', owner.uid), {
      activeCoupleId: coupleRef.id,
      lastSignedInAt: serverTimestamp(),
    }, { merge: true });

    await batch.commit();
    return coupleRef.id;
  },

  async uploadMigration(coupleId, user, snapshot, reviewed = []) {
    const { db, auth } = getFirebaseServices();
    if (!snapshot.cycles.length || snapshot.cycles.length > 450) {
      throw new Error('Upload requires between 1 and 450 cycles. Your backup has not been changed.');
    }
    validateHistory(snapshot.cycles, snapshot.currentCycleId);
    const plan = reviewExtension(snapshot.cycles, reviewed);
    if (!plan.writes.length) throw new Error('Your family chart is already up to date.');
    const coupleRef = doc(db, 'couples', coupleId);
    const stale = new Error('The account, family or chart changed. Check the latest chart before importing again.');
    await runTransaction(db, async transaction => {
      if (auth.currentUser?.uid !== user.uid) throw stale;
      const profile = await transaction.get(doc(db, 'users', user.uid));
      if (!profile.exists() || profile.data().activeCoupleId !== coupleId) throw stale;
      const couple = await transaction.get(coupleRef);
      if (!couple.exists() || couple.data().deletedAt) {
        throw new Error('This family chart is not available.');
      }
      // Current clients update the root atomically with cycle writes, so concurrent
      // changes retry this check. Read each target too, including for older clients.
      const existing = await getDocsFromServer(collection(db, 'couples', coupleId, 'cycles'));
      const previous = new Map(reviewed.map(cycle => [cycle.id, cycle]));
      if (reviewed.length) {
        const owner = await transaction.get(doc(db, 'couples', coupleId, 'members', user.uid));
        if (!owner.exists() || owner.data().role !== 'owner' || owner.data().removedAt ||
            existing.docs.length !== reviewed.length || existing.docs.some(item => !previous.has(item.id))) throw stale;
      } else if (!existing.empty) throw new Error('This family chart already has cloud data. Nothing was uploaded.');
      for (const cycle of snapshot.cycles) {
        const target = await transaction.get(doc(db, 'couples', coupleId, 'cycles', cycle.id));
        const prior = previous.get(cycle.id);
        if (prior) {
          if (!target.exists() || !sameCycle(toCycle(cycle.id, target.data()), prior)) throw stale;
        } else if (target.exists()) throw new Error('A cycle already exists. Nothing was uploaded.');
      }
      if (auth.currentUser?.uid !== user.uid) throw stale;
      for (const cycle of plan.writes) {
        const ref = doc(db, 'couples', coupleId, 'cycles', cycle.id);
        const values = cycleToFirestore(cycle, user.uid);
        if (previous.has(cycle.id)) transaction.update(ref, values);
        else transaction.set(ref, { ...values, createdAt: serverTimestamp(), createdBy: user.uid });
      }
      if (!reviewed.length) transaction.set(doc(db, 'couples', coupleId, 'settings', 'app'), {
        ...toSharedSettings(snapshot.settings),
        updatedAt: serverTimestamp(),
        updatedBy: user.uid,
      }, { merge: true });
      transaction.update(coupleRef, {
        updatedAt: serverTimestamp(),
        updatedBy: user.uid,
      });
    });
  },

  async replaceTestCycle({ uid, coupleId, previous, backup }) {
    validateFreshStart(backup, previous);
    const { db, auth } = getFirebaseServices();
    const root = doc(db, 'couples', coupleId);
    const cycles = collection(db, 'couples', coupleId, 'cycles');
    const cycleRef = (id: string) => doc(db, 'couples', coupleId, 'cycles', id);
    const stale = new Error('The account, family or chart changed. Review the chart again.');
    if (auth.currentUser?.uid !== uid) throw stale;

    await runTransaction(db, async tx => {
      const family = await tx.get(root);
      const owner = await tx.get(doc(db, 'couples', coupleId, 'members', uid));
      const profile = await tx.get(doc(db, 'users', uid));
      if (!family.exists() || family.data().deletedAt || family.data().createdBy !== uid ||
          !owner.exists() || owner.data().role !== 'owner' || owner.data().removedAt ||
          !profile.exists() || profile.data().activeCoupleId !== coupleId) throw stale;

      // Joins consume an invite atomically. Check outstanding invites before listing members.
      const invites = await getDocsFromServer(collection(db, 'couples', coupleId, 'inviteCodes'));
      if (invites.docs.some(item => {
        const { usedAt, expiresAt } = item.data();
        return !usedAt && !(Date.parse(timestampToIso(expiresAt) || '') <= Date.now());
      })) throw new Error('Wait for outstanding invite codes to expire before starting fresh.');
      const members = await getDocsFromServer(collection(db, 'couples', coupleId, 'members'));
      if (members.docs.some(m => m.id !== uid && !m.data().removedAt)) throw stale;

      // Collection reads are outside the transaction. Pin the root (updated on every
      // chart edit), the reviewed source, and every proposed destination by ID.
      const existing = await getDocsFromServer(cycles);
      if (existing.docs.length !== 1 || existing.docs[0].id !== previous.id) throw stale;
      const source = await tx.get(cycleRef(previous.id));
      if (!source.exists() || !sameCycle(toCycle(previous.id, source.data()), previous)) throw stale;
      for (const cycle of backup.cycles) {
        if ((await tx.get(cycleRef(cycle.id))).exists()) throw stale;
      }
      if (auth.currentUser?.uid !== uid) throw stale;
      for (const cycle of backup.cycles) {
        tx.set(cycleRef(cycle.id), {
          ...cycleToFirestore(cycle, uid), createdAt: serverTimestamp(), createdBy: uid,
        });
      }
      tx.delete(cycleRef(previous.id));
      tx.update(root, { updatedAt: serverTimestamp(), updatedBy: uid });
    });

    // A failed readback is not a failed commit. Never retry the replacement here.
    try {
      const saved = await getDocsFromServer(cycles);
      const byId = new Map(backup.cycles.map(c => [c.id, c]));
      return saved.docs.length === byId.size && saved.docs.every(item => {
        const expected = byId.get(item.id);
        return expected && sameCycle(expected, toCycle(item.id, item.data()));
      });
    } catch {
      return false;
    }
  },

  async commitEdit({ uid, coupleId, id, deviceId, edit }) {
    const { db, auth } = getFirebaseServices();
    const root = doc(db, 'couples', coupleId);
    const cycleRef = (key: string) => doc(db, 'couples', coupleId, 'cycles', key);
    await runTransaction(db, async tx => {
      const family = await tx.get(root);
      if (auth.currentUser?.uid !== uid || !family.exists() || family.data().deletedAt) {
        throw new Error('Family access changed.');
      }
      // One opaque receipt per installation. A restart between commit and
      // local acknowledgement must not replay an edit over a newer spouse edit.
      if (family.data().syncReceipts?.[deviceId] === id) return;
      const conflict = new ChartConflictError();
      const metadata = { updatedBy: uid, updatedAt: serverTimestamp() };
      if (edit.kind === 'settings') {
        tx.set(doc(db, 'couples', coupleId, 'settings', 'app'), {
          ...edit.values, ...metadata,
        }, { merge: true });
      } else if (edit.kind === 'add') {
        let incoming = edit.cycle;
        try {
          validateHistory([incoming]);
        } catch {
          throw conflict;
        }
        const target = cycleRef(edit.cycle.id);
        if ((await tx.get(target)).exists()) throw conflict;
        if (edit.closing) {
          const previous = cycleRef(edit.closing.id);
          const existing = await tx.get(previous);
          if (!existing.exists() || existing.data().isComplete) throw conflict;
          const source = toCycle(edit.closing.id, existing.data());
          if (incoming.isComplete || incoming.days.length || source.startDate >= incoming.startDate) throw conflict;
          const { closed, opened } = splitCycle(source, incoming);
          if (closed.endDate !== edit.closing.endDate) throw conflict;
          try {
            validateHistory([closed, opened], opened.id);
          } catch {
            throw conflict;
          }
          incoming = opened;
          tx.update(previous, cycleToFirestore(closed, uid));
        } else {
          const current = await getDocsFromServer(collection(db, 'couples', coupleId, 'cycles'));
          if (current.docs.some(item => overlaps(toCycle(item.id, item.data()), incoming))) throw conflict;
        }
        tx.set(target, {
          ...cycleToFirestore(incoming, uid), createdBy: uid, createdAt: serverTimestamp(),
        });
      } else {
        const ref = cycleRef(edit.cycleId);
        const existing = await tx.get(ref);
        if (edit.kind === 'delete') {
          if (existing.exists()) {
            const current = toCycle(edit.cycleId, existing.data());
            if (!current.isComplete || !edit.expected || !sameCycle(current, edit.expected)) throw conflict;
            tx.delete(ref);
          }
        } else {
          const cycle = existing.exists() ? toCycle(edit.cycleId, existing.data()) : null;
          if (!cycle || !containsDate(cycle, edit.day.date) || getCycleDay(cycle, edit.day.date) !== edit.day.cycleDay) {
            if (!isAutomaticEntry(edit)) throw conflict;
          } else {
            // A superseded automatic entry needs only the receipt below.
            const updated = applyDay(cycle, edit);
            if (updated !== cycle) tx.update(ref, cycleToFirestore(updated, uid));
          }
        }
      }
      if (auth.currentUser?.uid !== uid) throw new Error('Account changed.');
      tx.update(root, { ...metadata, ['syncReceipts.' + deviceId]: id });
    });
  },

  async createInviteCode(coupleId, owner) {
    const { db } = getFirebaseServices();
    const invite = await createRawInviteCode(coupleId);

    await setDoc(doc(db, 'couples', coupleId, 'inviteCodes', invite.codeId), {
      codeHash: invite.codeHash,
      createdAt: serverTimestamp(),
      createdBy: owner.uid,
      expiresAt: invite.expiresAt,
      usedAt: null,
      usedBy: null,
    });

    return invite.code;
  },

  async joinWorkspaceWithInvite(user, inviteCode) {
    const { db } = getFirebaseServices();
    const parsed = parseInviteCode(inviteCode);
    const codeHash = await hashInviteSecret(parsed.coupleId, parsed.secret);
    const codeId = codeHash.slice(0, 24);
    const inviteRef = doc(db, 'couples', parsed.coupleId, 'inviteCodes', codeId);
    const memberRef = doc(db, 'couples', parsed.coupleId, 'members', user.uid);
    const userRef = doc(db, 'users', user.uid);

    await runTransaction(db, async transaction => {
      const inviteSnapshot = await transaction.get(inviteRef);
      if (!inviteSnapshot.exists()) {
        throw new Error('Invite not found. Paste the original text, not a screenshot. Capitalization before the dot matters.');
      }

      const invite = inviteSnapshot.data();
      const expiresAt = invite.expiresAt instanceof Timestamp ? invite.expiresAt.toDate() : new Date(invite.expiresAt);
      if (invite.codeHash !== codeHash || invite.usedAt || expiresAt.getTime() < Date.now()) {
        throw new Error('Invite code is invalid or expired.');
      }

      const memberSnapshot = await transaction.get(memberRef);
      if (memberSnapshot.exists() && !memberSnapshot.data().removedAt) {
        throw new Error('This account is already a member of the family chart.');
      }

      transaction.set(memberRef, {
        uid: user.uid,
        role: 'member',
        inviteCodeId: codeId,
        joinedAt: serverTimestamp(),
        invitedBy: invite.createdBy,
        removedAt: null,
      });
      transaction.update(inviteRef, {
        usedAt: serverTimestamp(),
        usedBy: user.uid,
      });
      transaction.set(userRef, {
        uid: user.uid,
        displayName: user.displayName || null,
        email: user.email || null,
        photoURL: user.photoURL || null,
        activeCoupleId: parsed.coupleId,
        lastSignedInAt: serverTimestamp(),
      }, { merge: true });
    }).catch(error => {
      if (error?.code === 'permission-denied') {
        throw new Error('Cannot use this invite. Check your account is approved and ask the owner for a fresh code.');
      }
      throw error;
    });

    return parsed.coupleId;
  },

  async removeMember(coupleId, owner, memberUid) {
    if (owner.uid === memberUid) {
      throw new Error('Owners cannot remove themselves. Delete the family chart instead.');
    }

    const { db } = getFirebaseServices();
    await updateDoc(doc(db, 'couples', coupleId, 'members', memberUid), {
      removedAt: serverTimestamp(),
    });
  },

  async deleteWorkspace(coupleId, owner) {
    const { db } = getFirebaseServices();
    const batch = writeBatch(db);
    const cycleSnapshots = await getDocs(collection(db, 'couples', coupleId, 'cycles'));
    const inviteSnapshots = await getDocs(collection(db, 'couples', coupleId, 'inviteCodes'));
    const memberSnapshots = await getDocs(collection(db, 'couples', coupleId, 'members'));

    cycleSnapshots.docs.forEach(snapshot => batch.delete(snapshot.ref));
    inviteSnapshots.docs.forEach(snapshot => batch.delete(snapshot.ref));
    batch.delete(doc(db, 'couples', coupleId, 'settings', 'app'));
    memberSnapshots.docs.forEach(snapshot => {
      batch.update(snapshot.ref, { removedAt: serverTimestamp() });
    });
    batch.update(doc(db, 'couples', coupleId), {
      deletedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: owner.uid,
    });
    await batch.commit();
  },
};
