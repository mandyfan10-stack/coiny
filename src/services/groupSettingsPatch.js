// Merge one explicit preference into the current row. A conditional UPDATE is
// the serialization point, including when several clients edit different fields.
const allowed = new Set(['only_admins_can_post', 'allow_media', 'allow_add_members']);

export async function saveGroupPreference(client, chatId, field, checked, isCurrent = () => true) {
  if (!allowed.has(field) || typeof checked !== 'boolean') throw Error('Некорректная настройка чата.');
  if (!client) return { [field]: checked };
  for (let attempt = 0; attempt < 4; attempt++) {
    if (!isCurrent()) return null;
    const { data: row, error } = await client.from('chats')
      .select('settings').eq('id', chatId).single();
    if (error) throw error;
    if (!isCurrent()) return null;
    const original = row.settings;
    const settings = { ...original, [field]: checked };
    let mutation = client.from('chats').update({ settings }).eq('id', chatId);
    mutation = original == null ? mutation.is('settings', null) : mutation.eq('settings', JSON.stringify(original));
    const { data: changed, error: writeError } = await mutation.select('settings');
    if (writeError) throw writeError;
    if (changed?.length === 1) return changed[0].settings;
    // Another writer may have won after our read. Rebase, never blindly overwrite.
  }
  throw Error('Настройки изменились или недоступны. Обновите чат и повторите.');
}
