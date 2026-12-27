import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeletionJournal, excludeDeleted } from '../src/utils/messageDeletionJournal.js';

test('a read observes only applicable deletions confirmed after its own start', () => {
  const journal = createDeletionJournal();
  journal.confirm('a', 'earlier');
  const snapshot = journal.checkpoint();
  const watches = ['earlier', 'removed', 'keep', 'scoped'].map(id => journal.watch('a', id));
  journal.confirm('b', 'scoped');
  journal.confirm('a', 'keep-another');
  assert.deepEqual(watches.map(poll => poll()), [false, false, false, false]);
  journal.confirm(undefined, 'removed');
  assert.deepEqual(watches.map(poll => poll()), [false, true, false, false]);
  assert.deepEqual(watches.map(poll => poll()), [false, true, false, false]);
  assert.equal(journal.watch('a', 'removed')(), false);
  assert.deepEqual(excludeDeleted(['earlier', 'removed', 'keep', 'scoped'].map(id => ({id})), 'a', snapshot)
    .map(row => row.id), ['earlier', 'keep', 'scoped']);
});

test('a confirmed local delete arriving between decode and UI commit invalidates the second check', () => {
  const journal = createDeletionJournal();
  const pending = journal.watch('room', 'msg');
  assert.equal(pending(), false);
  journal.confirm('room', 'msg');
  assert.equal(pending(), true);
});
