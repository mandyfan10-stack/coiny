begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(12);
insert into public.profiles(id, username, display_name) values
 ('d1000000-0000-4000-8000-000000000001','delivery_author','Author'),
 ('d1000000-0000-4000-8000-000000000002','delivery_reader','Reader'),
 ('d1000000-0000-4000-8000-000000000003','delivery_viewer','Viewer');
insert into public.chats(id, name, type, created_by)
values ('d2000000-0000-4000-8000-000000000001', 'Delivery', 'group','d1000000-0000-4000-8000-000000000001');
insert into public.chat_members(chat_id,profile_id) values
 ('d2000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001'),
 ('d2000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000002'),
 ('d2000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000003');
insert into public.messages(id,chat_id,sender_id,text,created_at) values
 ('d3000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','first',now() - interval '1 minute'),
 ('d3000000-0000-4000-8000-000000000002','d2000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','second',now() - interval '1 minute');
set local role authenticated;
select set_config('request.jwt.claim.sub','d1000000-0000-4000-8000-000000000002',true);
select is((select unread_count from public.get_my_unread_chat_counts(array['d2000000-0000-4000-8000-000000000001'::uuid])), 2::bigint, 'reader initially sees two unread messages');
select is(public.mark_chat_as_read_through('d2000000-0000-4000-8000-000000000001','d3000000-0000-4000-8000-000000000001'), 1, 'reader acknowledges the displayed anchor');
select is((select unread_count from public.get_my_unread_chat_counts(array['d2000000-0000-4000-8000-000000000001'::uuid])), 1::bigint, 'second message at the same timestamp remains unread');
select is(public.mark_chat_as_read_through('d2000000-0000-4000-8000-000000000001','d3000000-0000-4000-8000-000000000001'), 0, 'repeat acknowledgement is idempotent');
select set_config('request.jwt.claim.sub','d1000000-0000-4000-8000-000000000003',true);
select is((select unread_count from public.get_my_unread_chat_counts(array['d2000000-0000-4000-8000-000000000001'::uuid])), 2::bigint, 'reader did not change another viewer’s unread count');
select is(public.mark_chat_as_read_through('d2000000-0000-4000-8000-000000000001','d3000000-0000-4000-8000-000000000001'), 1, 'another viewer can acknowledge the same anchor');
select is((select unread_count from public.get_my_unread_chat_counts(array['d2000000-0000-4000-8000-000000000001'::uuid])), 1::bigint, 'each viewer retains their own unread count');
-- An upgraded chat can contain legacy history followed by v2 messages. Seed a
-- pre-existing route only inside this rolled-back fixture; do not flip the
-- deployment's activation switch or weaken the append-only trigger.
reset role;
insert into public.user_devices(id,user_id,device_name,credential,certificate,certificate_signature,status,approved_at)
values ('d4000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','fixture',
  decode(repeat('01',32),'hex'),decode(repeat('02',32),'hex'),decode(repeat('03',64),'hex'),'active',now());
insert into public.e2ee_conversations(chat_id,mls_group_id,activation_epoch,created_by)
values ('d2000000-0000-4000-8000-000000000001',decode(repeat('04',32),'hex'),1,'d1000000-0000-4000-8000-000000000001');
set local role authenticated;
select set_config('request.jwt.claim.sub','d1000000-0000-4000-8000-000000000001',true);
insert into public.messages(id,chat_id,sender_id,crypto_version,sender_device_id,encrypted_payload)
values ('d3000000-0000-4000-8000-000000000003','d2000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001',
  2,'d4000000-0000-4000-8000-000000000001',decode(repeat('05',32),'hex'));
select set_config('request.jwt.claim.sub','d1000000-0000-4000-8000-000000000002',true);
select is(public.mark_chat_as_read_through('d2000000-0000-4000-8000-000000000001','d3000000-0000-4000-8000-000000000003'), 2,
  'a mixed range adds a receipt for its unread v1 and v2 messages');
select is((select read from public.messages where id='d3000000-0000-4000-8000-000000000002'), true, 'legacy read flag is still updated');
select is((select read from public.messages where id='d3000000-0000-4000-8000-000000000003'), false, 'the v2 envelope remains immutable');
select is((select unread_count from public.get_my_unread_chat_counts(array['d2000000-0000-4000-8000-000000000001'::uuid])), 0::bigint,
  'per-viewer receipts clear the reader badge even for v2');
select is(public.mark_chat_as_read_through('d2000000-0000-4000-8000-000000000001','d3000000-0000-4000-8000-000000000003'), 0,
  'retrying the mixed-range acknowledgement is idempotent');
select * from finish();
rollback;
