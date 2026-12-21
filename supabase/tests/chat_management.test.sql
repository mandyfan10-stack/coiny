begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(16);

insert into public.profiles(id, username, display_name) values
  ('b1000000-0000-4000-8000-000000000001', 'manage_owner', 'Owner'),
  ('b1000000-0000-4000-8000-000000000002', 'manage_peer', 'Peer'),
  ('b1000000-0000-4000-8000-000000000003', 'manage_member', 'Member');
insert into public.chats(id, name, type, created_by) values
  ('b2000000-0000-4000-8000-000000000001', 'Personal', 'personal', 'b1000000-0000-4000-8000-000000000001'),
  ('b2000000-0000-4000-8000-000000000002', 'Group', 'group', 'b1000000-0000-4000-8000-000000000001');
insert into public.chat_members(chat_id, profile_id, role) values
  ('b2000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'member'),
  ('b2000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002', 'member'),
  ('b2000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000001', 'admin'),
  ('b2000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000002', 'admin'),
  ('b2000000-0000-4000-8000-000000000002', 'b1000000-0000-4000-8000-000000000003', 'member');
insert into public.messages(id, chat_id, sender_id, text, reply_to) values
  ('b3000000-0000-4000-8000-000000000001', 'b2000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000001', 'Hello', null),
  ('b3000000-0000-4000-8000-000000000002', 'b2000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002', 'Hi', 'b3000000-0000-4000-8000-000000000001');

set local role authenticated;
select set_config('request.jwt.claim.sub','b1000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"b1000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select lives_ok($$select public.remove_chat_message('b3000000-0000-4000-8000-000000000001')$$,'author can delete a message that received a reply');
select is((select count(*) from public.messages where id='b3000000-0000-4000-8000-000000000001'),0::bigint,'parent was removed');
select is((select text from public.messages where id='b3000000-0000-4000-8000-000000000002'),'Hi','reply body is preserved');
select is((select reply_to from public.messages where id='b3000000-0000-4000-8000-000000000002'),null::uuid,'deleted parent reference is cleared');
select is((select edited_at from public.messages where id='b3000000-0000-4000-8000-000000000002'),null::timestamptz,'referential update is not a content edit');
select lives_ok($$select public.set_personal_chat_hidden('b2000000-0000-4000-8000-000000000001',true)$$,'a personal chat can be hidden');
select is((select count(*) from public.get_hidden_personal_chats()),1::bigint,'only the current user has a hidden entry');
select is((select count(*) from public.chat_members where chat_id='b2000000-0000-4000-8000-000000000001'),2::bigint,'hide keeps both memberships');
select lives_ok($$select public.set_personal_chat_hidden('b2000000-0000-4000-8000-000000000001',false)$$,'opening a personal chat restores its visibility');
select is((select count(*) from public.get_hidden_personal_chats()),0::bigint,'hidden entry was cleared');

select lives_ok($$select public.set_personal_chat_hidden('b2000000-0000-4000-8000-000000000001',true)$$,'the chat can be hidden again');
reset role;
select set_config('request.jwt.claim.sub','',true);
select set_config('request.jwt.claims','{}',true);
insert into public.messages(id, chat_id, sender_id, text) values
  ('b3000000-0000-4000-8000-000000000003', 'b2000000-0000-4000-8000-000000000001', 'b1000000-0000-4000-8000-000000000002', 'This reopens the chat');
set local role authenticated;
select set_config('request.jwt.claim.sub','b1000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"b1000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select is((select count(*) from public.get_hidden_personal_chats()),0::bigint,'a new message restores the hidden chat');

select set_config('request.jwt.claim.sub','b1000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"b1000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select ok(public.remove_chat_member('b2000000-0000-4000-8000-000000000002','b1000000-0000-4000-8000-000000000003',true),'admin can remove and prevent immediate rejoining');
select lives_ok($$select public.rotate_chat_invite('b2000000-0000-4000-8000-000000000002')$$,'admin can rotate a group invite');
select is(public.revoke_chat_invites('b2000000-0000-4000-8000-000000000002'),1,'admin can revoke active invites');
select set_config('request.jwt.claim.sub','b1000000-0000-4000-8000-000000000001',true);
select set_config('request.jwt.claims','{"sub":"b1000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
select ok(public.restore_chat_member_access('b2000000-0000-4000-8000-000000000002','b1000000-0000-4000-8000-000000000003'),'owner can clear the rejoin restriction');
select * from finish();
rollback;
