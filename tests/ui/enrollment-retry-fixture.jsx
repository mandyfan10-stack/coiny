import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthContext } from '../../src/context/AuthContext';
import { E2EEContext, E2EEProvider, useE2EE } from '../../src/context/E2EEContext';
import E2EESetupModal from '../../src/components/E2EESetupModal';
import {savePrivateKey, getPrivateKey, deletePrivateKeyForProfile} from '../../src/utils/indexedDbHelper';
import { dataService } from '../../src/services/dataLayer';

// Only locally generated disposable identities, no network or user backup.
const backups = new Map(), profiles = new Map();
const profile = id => profiles.get(id) || { id, has_e2ee: false };
const state = window.enrollmentFixture = { backups: 0, profiles: 0, failLocal: true };
state.resetStorageCheck = async () => {
  const id = 'disposable-storage-contract';
  await savePrivateKey(id, {fixture:true}, 'old-profile');
  await deletePrivateKeyForProfile(id, 'old-profile');
  const matching = Boolean(await getPrivateKey(id));
  await savePrivateKey(id, {fixture:true}, 'new-profile');
  await deletePrivateKeyForProfile(id, 'old-profile');
  const newer = (await getPrivateKey(id))?.publicKey;
  await savePrivateKey(id, {fixture:true}, null);
  await deletePrivateKeyForProfile(id, 'old-profile');
  return [matching, newer, Boolean(await getPrivateKey(id))];
};
const put = IDBObjectStore.prototype.put;
IDBObjectStore.prototype.put = function (...args) {
  if (state.failLocal && this.name === 'e2ee-keys') throw new DOMException('fixture quota', 'QuotaExceededError');
  return put.apply(this, args);
};
dataService.isLive = () => true;
dataService.saveE2EEBackup = async (id, value) => { backups.set(id, value); state.backups++; };
dataService.deleteE2EEBackup = async id => { backups.delete(id); };
dataService.updateProfile = async (id, fields) => {
  profiles.set(id, { ...profile(id), ...fields });
  state.profiles++;
  if (state.holdReset && fields.has_e2ee === false) await new Promise(resolve => { state.resumeReset = resolve; });
  if (state.hold) await new Promise(resolve => { state.release = resolve; });
};
dataService.getE2EEBackup = async id => {
  if (state.holdRead) { await new Promise(resolve => { state.resumeRead = resolve; }); }
  if (state.failRead) throw new Error('fixture offline');
  return backups.get(id);
};

function View() {
  const api = useE2EE();
  const { e2eePrivateKey } = api;
  const observed = { ...api };
  for (const method of ['setupE2EE', 'unlockE2EE', 'resetE2EE']) {
    observed[method] = (...args) => {
      const task = api[method](...args);
      state.pending = task.then(() => undefined);
      if (method === 'resetE2EE') state.resetPending = state.pending;
      return task;
    };
  }
  state.repeatSetup = () => api.setupE2EE('Disposable-Fixture-A');
  return <><output data-testid="local">{e2eePrivateKey ? 'ready' : 'locked'}</output><E2EEContext.Provider value={observed}><E2EESetupModal /></E2EEContext.Provider></>;
}
function App() {
  const [user, setUser] = useState(() => profile('local-a'));
  state.visit = id => setUser({ ...profile(id) });
  state.incompleteProfile = () => setUser({ id: 'local-incomplete', has_e2ee: true });
  return <AuthContext.Provider value={{ currentUser: user, setCurrentUser: setUser, authLoading: false }}>
    <output data-testid="owner">{user.id}</output><E2EEProvider><View /></E2EEProvider>
  </AuthContext.Provider>;
}
createRoot(document.getElementById('root')).render(<App />);
