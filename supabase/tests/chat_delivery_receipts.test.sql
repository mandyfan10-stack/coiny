begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select plan(7);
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
 ('d3000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','first','2026-12-20T13:00:00Z'),
 ('d3000000-0000-4000-8000-000000000002','d2000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','second','2026-12-20T13:00:00Z');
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
select * from finish();
rollback;
