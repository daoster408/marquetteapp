const { readFileSync } = require('node:fs');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const {
  collection, doc, getDocFromServer, getDocsFromServer, runTransaction,
  serverTimestamp, setDoc, setLogLevel, updateDoc, writeBatch,
} = require('firebase/firestore');

const family = 'couples/accessTest';
const invitations = family + '/inviteCodes';
const member = uid => family + '/members/' + uid;
const cycle = family + '/cycles/open';
const settings = family + '/settings/app';
const audit = uid => ({ updatedBy: uid, updatedAt: serverTimestamp() });
const profile = uid => ({ uid, activeCoupleId: 'accessTest', lastSignedInAt: serverTimestamp() });
const invite = key => ({
  codeHash: key.repeat(64), createdBy: 'owner', createdAt: serverTimestamp(),
  expiresAt: new Date(Date.now() + 3600000), usedAt: null, usedBy: null,
});
const code = key => key.repeat(24);
const invitePath = key => invitations + '/' + code(key);
const read = (db, path) => getDocFromServer(doc(db, path));
const list = (db, path) => getDocsFromServer(collection(db, path));
const createInvite = (db, key) => setDoc(doc(db, invitePath(key)), invite(key));
const joinRecord = (uid, key) => ({
  uid, role: 'member', inviteCodeId: code(key), joinedAt: serverTimestamp(),
  invitedBy: 'owner', removedAt: null,
});

// Match the app's three-document join, including reading one's own missing or
// removed membership. These are public client operations, not admin writes.
function join(db, uid, key, overrides = {}) {
  return runTransaction(db, async tx => {
    const inviteRef = doc(db, invitePath(key));
    const memberRef = doc(db, member(uid));
    await tx.get(inviteRef);
    await tx.get(memberRef);
    tx.set(memberRef, { ...joinRecord(uid, key), ...overrides });
    tx.update(inviteRef, { usedAt: serverTimestamp(), usedBy: uid });
    tx.set(doc(db, 'users', uid), profile(uid), { merge: true });
  });
}

async function run() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run with firebase emulators:exec.');
  setLogLevel('silent');
  const env = await initializeTestEnvironment({
    projectId: 'demo-fidelis-restore',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
  const account = (uid, verified = true) => env.authenticatedContext(uid, {
    email: uid + '@example.org', email_verified: verified,
  }).firestore();
  const owner = account('owner', false);
  const partner = account('partner');
  const outsider = account('outsider');
  const grant = (uid, enabled) => env.withSecurityRulesDisabled(context =>
    setDoc(doc(context.firestore(), 'dogfoodAllowedUsers', uid), { enabled }));
  try {
    await grant('owner', true);
    await grant('partner', true);
    await grant('outsider', true);
    await env.withSecurityRulesDisabled(async context => {
      const db = context.firestore();
      for (const uid of ['email', 'partner']) {
        await setDoc(doc(db, 'dogfoodAllowedEmails', uid + '@example.org'), { enabled: true });
      }
      await setDoc(doc(db, invitePath('e')), { ...invite('e'), expiresAt: new Date(0) });
    });
    await assertFails(setDoc(doc(account('email', false), 'users/email'), { uid: 'email' }));
    await assertSucceeds(setDoc(doc(account('email'), 'users/email'), { uid: 'email' }));
    await assertFails(setDoc(doc(outsider, 'dogfoodAllowedUsers/outsider'), { enabled: true }));
    const create = writeBatch(owner);
    create.set(doc(owner, family), { createdBy: 'owner', createdAt: serverTimestamp(), deletedAt: null, ...audit('owner') });
    create.set(doc(owner, member('owner')), { uid: 'owner', role: 'owner', joinedAt: serverTimestamp(), removedAt: null });
    create.set(doc(owner, settings), { intention: 'TTA', conservativeMode: false, ...audit('owner') });
    create.set(doc(owner, 'users/owner'), profile('owner'));
    await assertSucceeds(create.commit());
    await assertSucceeds(setDoc(doc(owner, cycle), { isComplete: false, days: [] }));
    await assertFails(read(env.unauthenticatedContext().firestore(), cycle));
    await assertFails(read(outsider, family));
    await assertFails(list(outsider, family + '/members'));
    await assertFails(read(outsider, cycle));
    await assertFails(updateDoc(doc(outsider, cycle), { days: [] }));
    await assertFails(read(outsider, settings));
    console.log('Tester, owner bootstrap and family isolation checks passed.');

    await assertSucceeds(createInvite(owner, 'a'));
    await assertSucceeds(list(owner, invitations));
    await assertFails(list(outsider, invitations));
    await assertFails(join(partner, 'partner', 'e'));
    await assertFails(setDoc(doc(partner, member('partner')), joinRecord('partner', 'a')));
    await assertFails(updateDoc(doc(partner, invitePath('a')), { usedAt: serverTimestamp(), usedBy: 'partner' }));
    await assertFails(join(partner, 'partner', 'a', { role: 'owner' }));
    await assertSucceeds(join(partner, 'partner', 'a'));
    await assertFails(join(outsider, 'outsider', 'a'));
    await assertFails(list(partner, invitations));
    await assertFails(createInvite(partner, 'b'));
    await assertFails(updateDoc(doc(partner, member('partner')), { role: 'owner' }));
    await assertFails(updateDoc(doc(partner, member('owner')), { removedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(partner, family), { ...audit('partner'), createdBy: 'partner' }));
    await assertFails(updateDoc(doc(partner, family), { ...audit('partner'), deletedAt: serverTimestamp() }));
    await assertSucceeds(list(partner, family + '/members'));
    await assertSucceeds(read(partner, cycle));
    const edit = writeBatch(partner);
    edit.update(doc(partner, cycle), { days: [], ...audit('partner') });
    edit.update(doc(partner, settings), { conservativeMode: true, ...audit('partner') });
    edit.update(doc(partner, family), { ...audit('partner'), 'syncReceipts.phone': 'test-edit' });
    await assertSucceeds(edit.commit());
    console.log('Invite privacy, atomic redemption, role and chart editing checks passed.');

    // Explicit UID denial takes precedence over a verified matching email grant.
    await grant('partner', false);
    for (const path of [family, cycle, settings, member('partner'), 'users/partner']) {
      await assertFails(read(partner, path));
    }
    await assertFails(updateDoc(doc(partner, cycle), { days: [] }));
    await grant('partner', true);
    await assertSucceeds(createInvite(owner, 'b'));
    await assertSucceeds(updateDoc(doc(owner, member('partner')), { removedAt: serverTimestamp() }));
    await assertFails(read(partner, cycle));
    await assertFails(list(partner, invitations));
    await assertSucceeds(read(partner, member('partner')));
    await assertFails(updateDoc(doc(partner, member('partner')), { removedAt: null }));
    await assertFails(join(partner, 'partner', 'a'));
    await assertFails(join(partner, 'partner', 'b'));
    await assertSucceeds(createInvite(owner, 'c'));
    await assertSucceeds(join(partner, 'partner', 'c'));
    await assertSucceeds(read(partner, cycle));
    await assertFails(join(outsider, 'outsider', 'c'));
    const remove = writeBatch(owner);
    remove.delete(doc(owner, cycle));
    remove.delete(doc(owner, settings));
    remove.delete(doc(owner, invitePath('c')));
    for (const uid of ['partner', 'owner']) {
      remove.update(doc(owner, member(uid)), { removedAt: serverTimestamp() });
    }
    remove.update(doc(owner, family), { ...audit('owner'), deletedAt: serverTimestamp() });
    await assertSucceeds(remove.commit());
    await assertFails(join(outsider, 'outsider', 'b'));
    console.log('Revocation, removal, fresh rejoin and family deletion checks passed.');
  } finally {
    await env.cleanup();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
