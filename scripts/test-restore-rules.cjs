const { readFileSync } = require('node:fs');
const { initializeTestEnvironment, assertFails, assertSucceeds } = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, writeBatch, setLogLevel, serverTimestamp } = require('firebase/firestore');
const assert = require('node:assert/strict');

async function run() {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Run with firebase emulators:exec.');
  setLogLevel('silent');
  const env = await initializeTestEnvironment({
    projectId: 'demo-fidelis-restore',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') },
  });
  const family = 'couples/demo';
  const source = family + '/cycles/source';
  const target = family + '/cycles/target';
  try {
    await env.withSecurityRulesDisabled(async context => {
      const db = context.firestore();
      await setDoc(doc(db, family), { createdBy: 'owner', deletedAt: null });
      for (const uid of ['owner', 'member', 'removed']) {
        await setDoc(doc(db, 'dogfoodAllowedUsers', uid), { enabled: true });
        await setDoc(doc(db, family, 'members', uid), {
          uid, role: uid === 'owner' ? 'owner' : 'member', removedAt: uid === 'removed' ? new Date() : null,
        });
      }
      await setDoc(doc(db, source), { isComplete: false, days: [] });
    });

    const replace = (db, uid) => {
      const batch = writeBatch(db);
      batch.set(doc(db, target), { isComplete: false, days: [] });
      batch.delete(doc(db, source));
      batch.update(doc(db, family), { updatedBy: uid, updatedAt: serverTimestamp() });
      return batch.commit();
    };
    const owner = env.authenticatedContext('owner').firestore();
    for (const uid of ['member', 'removed', 'outsider']) {
      await assertFails(replace(env.authenticatedContext(uid).firestore(), uid));
    }
    await assertFails(replace(env.unauthenticatedContext().firestore(), 'anonymous'));
    assert.equal((await getDoc(doc(owner, source))).exists(), true);
    assert.equal((await getDoc(doc(owner, target))).exists(), false);
    await assertSucceeds(replace(owner, 'owner'));
    assert.equal((await getDoc(doc(owner, source))).exists(), false);
    assert.equal((await getDoc(doc(owner, target))).exists(), true);
    console.log('Open-cycle replacement rules passed.');
  } finally {
    await env.cleanup();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
