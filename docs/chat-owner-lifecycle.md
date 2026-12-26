# Account removal and owned chats

Account removal is not a routine cleanup operation. The original FK on
`public.chats.created_by` declares SET NULL. A later identity trigger forbids
owner changes, including that FK action. Consequently profile deletion can
fail with SQLSTATE 42501 for an owner. No automatic transfer or group
deletion is implied by a request to delete a profile.

Until an ownership/retention policy is chosen, **leave these profiles and
chat history intact**. An operator must not disable the trigger, cascade-delete
chats or rewrite the live migration ledger as a workaround.

Before implementing a dedicated account-removal flow, specify (1) whether
groups/channels move to a consenting successor or enter a read-only archived
state, (2) how an owner without a successor is handled, and (3) retention and
participant visibility for personal and Saved chats, messages, media, invites
and backups. Test the adopted operation transactionally with synthetic
populated data, ordinary owner/admin/member roles, rollback and old/new clients
in an isolated QA project. Preserve the existing prohibition on ordinary owner
reassignment. Deleting a profile without any owned chat is a separate case;
other foreign keys can independently restrict deletion.
