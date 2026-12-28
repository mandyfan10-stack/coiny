import { supabase, isSupabaseConfigured, isMockMode } from '../supabaseClient';
import { getPasswordRecoveryRedirectUrl } from '../utils/passwordRecovery';
import {
  validateAuthUsername,
  validateAuthEmail,
  buildSignupAuthEmail,
  buildSignInEmailCandidates,
  hashMockPassword,
  mockPasswordMatches,
  shouldTryNextAuthEmail,
  mapSupabaseAuthError
} from './authEmail';

export const authService = {
  signUp: async (username, password, displayName) => {
    const validated = validateAuthUsername(username);
    if (!validated.ok) return { error: new Error(validated.error) };
    const cleanUsername = validated.username;

    if (isSupabaseConfigured) {
      const email = buildSignupAuthEmail(cleanUsername);
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            username: cleanUsername,
            display_name: displayName,
            auth_email_scheme: 'modern_v1'
          }
        }
      });
      if (error) return { error: mapSupabaseAuthError(error, 'signup') };
      if (data?.session && data.user?.id) {
        return { data: { id: data.user.id, name: displayName, username: cleanUsername } };
      }
      // Hosted Confirm-email leaves signUp without a session even after the
      // synthetic-address auto-confirm trigger. Complete login immediately.
      const followUp = await authService.signIn(cleanUsername, password);
      if (followUp.error) return followUp;
      return { data: { id: followUp.data.id, name: displayName, username: cleanUsername } };
    }

    // Mock / offline demo
    const mockUsers = JSON.parse(localStorage.getItem('tg-mock-users') || '[]');
    if (mockUsers.some((u) => u.username === cleanUsername)) {
      return { error: new Error('Данное имя пользователя уже занято!') };
    }
    const passwordHash = await hashMockPassword(password);
    const newUser = {
      id: `user-mock-${Date.now()}`,
      username: cleanUsername,
      name: displayName,
      passwordHash,
      avatarColor: 'linear-gradient(135deg, #12c2e9 0%, #c471ed 50%, #f64f59 100%)',
      bio: '',
      theme: 'telegram-blue',
      wallpaper: 'classic',
      avatar: '🪙'
    };
    mockUsers.push(newUser);
    localStorage.setItem('tg-mock-users', JSON.stringify(mockUsers));
    const { passwordHash: _, ...publicUser } = newUser;
    return { data: publicUser };
  },

  signIn: async (identifier, password) => {
    const rawIdentifier = String(identifier || '').trim();
    const isEmailIdentifier = rawIdentifier.includes('@');
    const validated = isEmailIdentifier
      ? validateAuthEmail(rawIdentifier)
      : validateAuthUsername(rawIdentifier);
    if (!validated.ok) return { error: new Error(validated.error) };

    if (isSupabaseConfigured) {
      if (isEmailIdentifier) {
        const { data, error } = await supabase.auth.signInWithPassword({
          email: validated.email,
          password
        });
        if (error) return { error: mapSupabaseAuthError(error, 'signin') };
        return { data: { id: data.user.id } };
      }

      const cleanUsername = validated.username;
      // The legacy resolve_username_auth_email RPC is intentionally not
      // called: it exposed auth.users.email to unauthenticated callers.
      const candidates = buildSignInEmailCandidates(cleanUsername);
      let lastError = null;

      for (const email of candidates) {
        const { data, error } = await supabase.auth.signInWithPassword({
          email,
          password
        });
        if (!error) {
          return { data: { id: data.user.id } };
        }
        lastError = error;
        // Only fall through when this synthetic address is not the account.
        // email_not_confirmed / rate-limit / banned must not hide behind a
        // second 400 on the legacy domain.
        if (!shouldTryNextAuthEmail(error, email)) {
          return { error: mapSupabaseAuthError(error, 'signin') };
        }
      }

      // Accounts with a linked real email no longer have a synthetic Auth
      // address. Resolve it only inside the server, then verify the password
      // there. Never restore the public email-disclosing legacy resolver.
      try {
        const { data, error } = await supabase.functions.invoke('username-login', {
          body: { username: cleanUsername, password },
          timeout: 12_000
        });
        if (error || data?.error) {
          let failure = data?.error;
          if (!failure && error?.context?.json) {
            try { failure = (await error.context.json())?.error; } catch { /* Generic availability error below. */ }
          }
          const status = error?.context?.status;
          if (status === 401 || failure?.code === 'invalid_credentials') return { error: mapSupabaseAuthError(lastError, 'signin') };
          if (status === 429 || failure?.code === 'over_request_rate_limit') {
            return { error: mapSupabaseAuthError({ code: 'over_request_rate_limit' }, 'signin') };
          }
          return { error: new Error('Сервис входа временно недоступен. Попробуйте позже.') };
        }
        if (!data?.session?.access_token || !data?.session?.refresh_token) {
          return { error: new Error('Сервис входа временно недоступен. Попробуйте позже.') };
        }
        const result = await supabase.auth.setSession(data.session);
        if (result.error) return { error: mapSupabaseAuthError(result.error, 'signin') };
        return { data: { id: result.data.user.id } };
      } catch {
        return { error: new Error('Сервис входа временно недоступен. Попробуйте позже.') };
      }
    }

    if (isEmailIdentifier) {
      return { error: new Error('В демо-режиме вход по email недоступен. Используйте никнейм.') };
    }

    const cleanUsername = validated.username;

    // Mock / offline demo
    let mockUsers = JSON.parse(localStorage.getItem('tg-mock-users') || '[]');
    let user = null;
    for (const candidate of mockUsers) {
      if (candidate.username !== cleanUsername) continue;
      if (await mockPasswordMatches(candidate, password)) {
        user = candidate;
        break;
      }
    }

    // Demo convenience: first-time username+password creates a local account.
    // Only when mock mode is allowed (never on misconfigured production).
    if (!user) {
      if (!isMockMode) {
        return { error: new Error('Неверный логин или пароль.') };
      }

      const passwordHash = await hashMockPassword(password);
      const newUser = {
        id: `user-mock-${Date.now()}`,
        username: cleanUsername,
        name: cleanUsername,
        passwordHash,
        avatarColor: 'linear-gradient(135deg, #12c2e9 0%, #c471ed 50%, #f64f59 100%)',
        bio: '',
        theme: 'telegram-blue',
        wallpaper: 'classic',
        avatar: '🪙'
      };
      mockUsers.push(newUser);
      localStorage.setItem('tg-mock-users', JSON.stringify(mockUsers));
      user = newUser;
    } else if (user.password && !user.passwordHash) {
      // One-time migration: drop plaintext password from mock store
      const passwordHash = await hashMockPassword(password);
      mockUsers = mockUsers.map((u) => {
        if (u.username !== user.username) return u;
        const { password: _pw, ...rest } = u;
        return { ...rest, passwordHash };
      });
      localStorage.setItem('tg-mock-users', JSON.stringify(mockUsers));
      user = mockUsers.find((u) => u.username === cleanUsername);
    }

    const { password: _p, passwordHash: _h, ...cleanUser } = user;
    localStorage.setItem('tg-user-mock', JSON.stringify(cleanUser));
    return { data: cleanUser };
  },

  resetPasswordForEmail: async (emailOrUsername) => {
    const rawIdentifier = String(emailOrUsername || '').trim();
    if (!rawIdentifier) {
      return { error: new Error('Пожалуйста, укажите email или никнейм.') };
    }

    const isEmailIdentifier = rawIdentifier.includes('@');
    if (isEmailIdentifier) {
      const validated = validateAuthEmail(rawIdentifier);
      if (!validated.ok) return { error: new Error(validated.error) };

      if (isSupabaseConfigured) {
        const { data, error } = await supabase.auth.resetPasswordForEmail(validated.email, {
          redirectTo: getPasswordRecoveryRedirectUrl()
        });
        if (error) return { error: mapSupabaseAuthError(error, 'reset') };
        return { data: data || { ok: true, email: validated.email } };
      }

      // Mock / offline demo
      return { data: { ok: true, email: validated.email } };
    }

    const validated = validateAuthUsername(rawIdentifier);
    if (!validated.ok) return { error: new Error(validated.error) };
    const cleanUsername = validated.username;

    if (isSupabaseConfigured) {
      return { error: new Error('Для восстановления пароля укажите email, привязанный к аккаунту.') };
    }

    // Mock / offline demo
    return { data: { ok: true, email: `${cleanUsername}@demo.local` } };
  },

  resetPassword: async (emailOrUsername) => {
    return await authService.resetPasswordForEmail(emailOrUsername);
  },

  signOut: async () => {
    if (isSupabaseConfigured) {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
    } else {
      localStorage.removeItem('tg-user-mock');
    }
  },

  fetchProfile: async (userId) => {
    if (isSupabaseConfigured) {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, username, display_name, bio, avatar_color, theme, wallpaper, avatar, banner, banner_path, public_key, has_e2ee')
        .eq('id', userId)
        .maybeSingle();

      // Graceful fallback if banner column has not yet been added to Supabase DB
      if (error && (error.code === '42703' || String(error.message || '').includes('banner'))) {
        const fallback = await supabase
          .from('profiles')
          .select('id, username, display_name, bio, avatar_color, theme, wallpaper, avatar, public_key, has_e2ee')
          .eq('id', userId)
          .maybeSingle();
        if (!fallback.error) {
          return fallback.data;
        }
      }

      if (error) throw error;
      return data;
    }

    const savedUser = localStorage.getItem('tg-user-mock');
    return savedUser ? JSON.parse(savedUser) : null;
  },

  updateProfile: async (userId, fields) => {
    if (isSupabaseConfigured) {
      const payload = {
        display_name: fields.name,
        bio: fields.bio,
        avatar_color: fields.avatarColor,
        theme: fields.theme,
        wallpaper: fields.wallpaper,
        avatar: fields.avatar,
        banner: fields.banner,
        banner_path: fields.banner_path,
        // null explicitly clears the hosted column on reset; only undefined is omitted.
        public_key: fields.public_key === undefined ? fields.publicKey : fields.public_key,
        has_e2ee: fields.has_e2ee ?? fields.hasE2EE
      };
      Object.keys(payload).forEach((key) => payload[key] === undefined && delete payload[key]);

      const { error } = await supabase
        .from('profiles')
        .update(payload)
        .eq('id', userId);

      // If banner column does not exist yet in DB, retry without banner
      if (error && (error.code === '42703' || String(error.message || '').includes('banner')) && 'banner' in payload) {
        const fallbackPayload = { ...payload };
        delete fallbackPayload.banner;
        const retry = await supabase
          .from('profiles')
          .update(fallbackPayload)
          .eq('id', userId);
        if (!retry.error) return;
      }

      if (error) throw error;
      return;
    }

    const savedUser = localStorage.getItem('tg-user-mock');
    if (savedUser) {
      const parsed = JSON.parse(savedUser);
      const updated = { ...parsed, ...fields };
      localStorage.setItem('tg-user-mock', JSON.stringify(updated));

      const mockUsers = JSON.parse(localStorage.getItem('tg-mock-users') || '[]');
      const idx = mockUsers.findIndex((u) => u.username === parsed.username);
      if (idx !== -1) {
        const next = { ...mockUsers[idx], ...fields };
        delete next.password;
        mockUsers[idx] = next;
        localStorage.setItem('tg-mock-users', JSON.stringify(mockUsers));
      }
    }
  },

  saveE2EEBackup: async (userId, encryptedPrivKeyStr) => {
    if (isSupabaseConfigured) {
      const parsed = JSON.parse(encryptedPrivKeyStr);
      const targetTable = parsed.version === 2 ? 'e2ee_recovery_backups' : 'user_private_keys';
      const record = parsed.version === 2
        ? {
            user_id: userId,
            format_version: 2,
            kdf: 'argon2id',
            kdf_parameters: parsed.password_backup?.parameters || {},
            encrypted_backup: encryptedPrivKeyStr,
            updated_at: new Date().toISOString()
          }
        : { id: userId, encrypted_private_key: encryptedPrivKeyStr };
      const { error } = await supabase.from(targetTable).upsert(record);
      if (error) throw error;
    } else {
      localStorage.setItem(`coingram-backup-privkey-${userId}`, encryptedPrivKeyStr);
    }
  },

  getE2EEBackup: async (userId) => {
    if (isSupabaseConfigured) {
      const { data: current, error: currentError } = await supabase
        .from('e2ee_recovery_backups')
        .select('encrypted_backup')
        .eq('user_id', userId)
        .maybeSingle();
      if (currentError) throw currentError;
      if (current?.encrypted_backup) return current.encrypted_backup;
      const { data: legacy, error: legacyError } = await supabase
        .from('user_private_keys')
        .select('encrypted_private_key')
        .eq('id', userId)
        .maybeSingle();
      if (legacyError) throw legacyError;
      return legacy?.encrypted_private_key || null;
    }
    return localStorage.getItem(`coingram-backup-privkey-${userId}`);
  },

  deleteE2EEBackup: async (userId) => {
    if (isSupabaseConfigured) {
      const [current, legacy] = await Promise.all([
        supabase.from('e2ee_recovery_backups').delete().eq('user_id', userId),
        supabase.from('user_private_keys').delete().eq('id', userId)
      ]);
      if (current.error || legacy.error) throw current.error || legacy.error;
    } else {
      localStorage.removeItem(`coingram-backup-privkey-${userId}`);
    }
  }
};
