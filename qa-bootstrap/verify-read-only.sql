begin read only;
do $accept$
declare v text;
begin
 if (select count(*) from coiny_qa_install.applied)<>60 then raise exception 'Incomplete QA schema'; end if;
 if exists(select from cron.job where jobname='cleanup-orphaned-media-daily') then raise exception 'Unexpected cleanup job'; end if;
 if not exists(select from pg_trigger where tgrelid='public.messages'::regclass and tgname='notify_web_push_message' and tgenabled='D') then raise exception 'Unexpected push transport'; end if;
 if not exists(select from pg_trigger where tgrelid='auth.users'::regclass and tgname='on_auth_user_created' and tgenabled='O') then raise exception 'Missing Auth provisioning hook'; end if;
 if (select count(*) from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename in ('messages','message_reads','chat_members','stories'))<>4 then raise exception 'Realtime publication incomplete'; end if;
 if (select count(*) from pg_policies where schemaname='realtime' and tablename='messages' and policyname in ('Messenger call topics can receive','Messenger call topics can send','Coiny group members receive call presence','Coiny group members track call presence'))<>4 then raise exception 'Realtime call policies incomplete'; end if;
 if exists(select from pg_class c where c.relnamespace='public'::regnamespace and c.relkind in ('r','p') and not c.relrowsecurity and not exists(select from pg_depend d where d.classid='pg_class'::regclass and d.objid=c.oid and d.deptype='e')) then raise exception 'Public application table without RLS'; end if;
 if not has_schema_privilege('authenticated','public','usage') or not has_schema_privilege('authenticated','private','usage') then raise exception 'Missing schema grant'; end if;
 if not has_column_privilege('authenticated','public.profiles','username','select') or not has_column_privilege('authenticated','public.messages','text','insert') or not has_column_privilege('authenticated','public.messages','sender_id','select') or not has_table_privilege('authenticated','public.user_private_keys','insert') or not has_table_privilege('authenticated','public.chat_members','select') then raise exception 'Incomplete authenticated API grants'; end if;
 if has_column_privilege('anon','public.messages','text','select') or has_schema_privilege('anon','coiny_qa_install','usage') then raise exception 'Unexpected anonymous grant'; end if;
 foreach v in array array['ensure_personal_chat','ensure_saved_messages_chat','get_latest_chat_messages','get_my_unread_chat_counts','mark_chat_as_read_through','remove_chat_message','toggle_message_reaction','get_hidden_personal_chats','set_personal_chat_hidden','create_managed_chat','create_chat_invite','join_chat_by_invite','edit_message_text','mark_chat_as_read','activate_e2ee_conversation','activate_initial_e2ee_device','approve_e2ee_device','register_web_push_subscription','remove_chat_member','remove_web_push_subscription','restore_chat_member_access','revoke_chat_invites','revoke_e2ee_device','rotate_chat_invite'] loop
  if not exists(select from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=v and has_function_privilege('authenticated',p.oid,'execute')) then raise exception 'Missing app RPC grant: %',v; end if;
 end loop;
 if (select count(*) from storage.buckets where (id in ('chat-attachments','public-media','avatars','stories','wallpapers','group-avatars','history-transfers','banners') and not public) or (id='stickers' and public))<>9 then raise exception 'Storage bucket classification mismatch'; end if;
end; $accept$;

select target,source,step,(select count(*) from coiny_qa_install.applied) as applied from coiny_qa_install.state;
commit;
