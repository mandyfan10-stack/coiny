import Button from './ui/Button';
import IconButton from './ui/IconButton';
import './AuthScreen.css';
import React, { useState, useMemo, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { isSupabaseConfigured, isMockMode, allowMockInProduction, authStorage } from '../supabaseClient';
import { getPendingInvite } from '../utils/inviteLink';
import coinyLogo from '../assets/logo.png';
import {
  Lock,
  User,
  UserPlus,
  LogIn,
  AlertCircle,
  Eye,
  EyeOff,
  Check,
  ShieldCheck,
  Zap,
  CheckCircle2,
  ArrowUp
} from 'lucide-react';

// The normal production deployment (even with ?mock=1) never exposes a guest
// entry. Only development and explicitly built, offline demo bundles may do so.
const canUseLocalDemo = isMockMode && !isSupabaseConfigured && (!import.meta.env.PROD || allowMockInProduction);

export default function AuthScreen() {
  const { signInWithIdentifier, signUpWithUsername, resetPasswordForEmail } = useAuth();
  const [isLogin, setIsLogin] = useState(true);
  const [loginIdentifier, setLoginIdentifier] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(() => authStorage.getRememberMe());
  const [errorMsg, setErrorMsg] = useState('');
  const [loading, setLoading] = useState(false);
  const [capsLockActive, setCapsLockActive] = useState(false);

  // Email recovery mode states
  const [isResetPassword, setIsResetPassword] = useState(false);
  const [resetIdentifier, setResetIdentifier] = useState('');
  const [resetSent, setResetSent] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const pendingInvite = useMemo(() => getPendingInvite(), []);

  const passwordInputRef = useRef(null);

  const handleResetSubmit = async (e) => {
    e.preventDefault();
    if (resetLoading) return;
    setErrorMsg('');

    const identifier = resetIdentifier.trim();
    if (!identifier) {
      setErrorMsg(isSupabaseConfigured ? 'Укажите email, привязанный к аккаунту.' : 'Укажите email или никнейм.');
      return;
    }

    setResetLoading(true);
    try {
      const { error } = await resetPasswordForEmail(identifier);
      if (error) {
        setErrorMsg(error.message || 'Ошибка при отправке ссылки для восстановления.');
      } else {
        setResetSent(true);
      }
    } catch (err) {
      console.error(err);
      setErrorMsg('Произошла непредвиденная ошибка. Попробуйте еще раз.');
    } finally {
      setResetLoading(false);
    }
  };

  // Real-time password requirement analysis for registration
  const passwordCriteria = useMemo(() => {
    const minLength = password.length >= 10;
    const upperLower = /[a-z]/.test(password) && /[A-Z]/.test(password);
    const hasDigit = /\d/.test(password);
    const hasSpecial = /[^A-Za-z0-9]/.test(password);

    let score = 0;
    if (minLength) score++;
    if (upperLower) score++;
    if (hasDigit) score++;
    if (hasSpecial) score++;

    let strengthLabel = 'Слабый';
    let strengthColor = '#ef4444';
    if (score === 4) {
      strengthLabel = 'Надёжный';
      strengthColor = '#10b981';
    } else if (score >= 2) {
      strengthLabel = 'Средний';
      strengthColor = '#f59e0b';
    }

    return {
      minLength,
      upperLower,
      hasDigit,
      hasSpecial,
      score,
      strengthLabel,
      strengthColor
    };
  }, [password]);

  // Concise unmet password requirements for registration
  const unmetHints = useMemo(() => {
    const hints = [];
    if (!passwordCriteria.minLength) hints.push('от 10 символов');
    if (!passwordCriteria.upperLower) hints.push('a-z и A-Z');
    if (!passwordCriteria.hasDigit) hints.push('цифра');
    if (!passwordCriteria.hasSpecial) hints.push('спецсимвол');
    return hints;
  }, [passwordCriteria]);

  const handlePasswordKey = (e) => {
    if (e.getModifierState) {
      setCapsLockActive(e.getModifierState('CapsLock'));
    }
  };

  const handleTogglePassword = (e) => {
    // Prevent focus loss from password input
    if (e?.preventDefault) {
      e.preventDefault();
    }
    setShowPassword((prev) => !prev);
    if (passwordInputRef.current) {
      passwordInputRef.current.focus();
      try {
        const len = passwordInputRef.current.value.length;
        passwordInputRef.current.setSelectionRange(len, len);
      } catch {
        // Ignore environments where setSelectionRange is unsupported
      }
    }
  };

  const handleDemoLogin = async () => {
    if (!canUseLocalDemo || loading) return;
    setIsLogin(true);
    setLoading(true);
    setErrorMsg('');
    try {
      // The offline demo service creates an isolated local guest on first login.
      // No shared account, hardcoded password, or live authentication request.
      const id = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
      const { error } = await signInWithIdentifier(`guest_${id}`, crypto.randomUUID(), { rememberMe });
      if (error) setErrorMsg(error.message);
    } catch (err) {
      console.error(err);
      setErrorMsg('Ошибка входа в демо-режиме.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (loading) return;
    setErrorMsg('');

    const identifier = (isLogin ? loginIdentifier : username).trim();

    if (!identifier || !password.trim()) {
      setErrorMsg('Пожалуйста, заполните все обязательные поля.');
      return;
    }

    if (!isLogin || !identifier.includes('@')) {
      if (identifier.length < 3) {
        setErrorMsg('Имя пользователя должно быть не менее 3 символов.');
        return;
      }

      if (!/^[a-zA-Z0-9_]+$/.test(identifier)) {
        setErrorMsg('Имя пользователя: только латиница, цифры и _.');
        return;
      }
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier)) {
      setErrorMsg('Укажите корректный email или никнейм.');
      return;
    }

    if (!isLogin) {
      if (!passwordCriteria.minLength) {
        setErrorMsg('Пароль должен быть не менее 10 символов.');
        return;
      }

      if (!passwordCriteria.upperLower || !passwordCriteria.hasDigit || !passwordCriteria.hasSpecial) {
        setErrorMsg('Пароль должен содержать строчную и заглавную буквы, цифру и специальный символ.');
        return;
      }
    }

    setLoading(true);
    try {
      if (isLogin) {
        const { error } = await signInWithIdentifier(identifier.toLowerCase(), password, { rememberMe });
        if (error) {
          setErrorMsg(error.message || 'Ошибка при входе. Проверьте логин и пароль.');
        }
      } else {
        const { error } = await signUpWithUsername(
          username.trim().toLowerCase(),
          password,
          displayName.trim() || username.trim(),
          { rememberMe }
        );
        if (error) {
          setErrorMsg(error.message || 'Ошибка при регистрации. Возможно, имя пользователя уже занято.');
        } else {
          setIsLogin(true);
          setPassword('');
          setErrorMsg('Регистрация успешна! Теперь вы можете войти в систему.');
        }
      }
    } catch (err) {
      console.error(err);
      setErrorMsg('Произошла непредвиденная ошибка. Попробуйте еще раз.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-screen-container">
      {/* Account form */}
      <div className="auth-card-wrapper">
        <div className="auth-card">
            {/* Logo Branding Section */}
            <div className="auth-logo-section">
              <div className="auth-logo-svg-wrapper">
                <img src={coinyLogo} alt="Coiny" className="auth-logo-img" width="76" height="76" />
              </div>
              <h2>Coiny</h2>
              <p className="auth-subtitle">Войдите, чтобы продолжить общение.</p>
            </div>

            {/* Pending invite banner */}
            {pendingInvite && (
              <div className="auth-invite-banner" role="status">
                {/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(pendingInvite) ? (
                  <span>Приглашение в чат</span>
                ) : (
                  <span>Приглашение в диалог с <strong>@{pendingInvite}</strong></span>
                )}
              </div>
            )}

            {/* Feedback message banner */}
            {errorMsg && (
              <div className={`auth-error-alert ${errorMsg.includes('успешна') ? 'success' : ''}`}>
                {errorMsg.includes('успешна') ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
                <span>{errorMsg}</span>
              </div>
            )}

            {!isResetPassword ? (
              <>
                {/* Segmented Switcher with Sliding Pill Indicator */}
                <div className="auth-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isLogin}
                    className={`auth-tab ${isLogin ? 'active' : ''}`}
                    onClick={() => {
                      setIsLogin(true);
                      setErrorMsg('');
                    }}
                  >
                    <LogIn size={15} />
                    <span>Вход</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!isLogin}
                    className={`auth-tab ${!isLogin ? 'active' : ''}`}
                    onClick={() => {
                      setIsLogin(false);
                      setErrorMsg('');
                    }}
                  >
                    <UserPlus size={15} />
                    <span>Регистрация</span>
                  </button>
                </div>

                <form onSubmit={handleSubmit} className="auth-form" noValidate={false}>
                  {/* Identifier input (login: email/username, register: username) */}
                  <div className="auth-input-group">
                    <label htmlFor={isLogin ? 'loginIdentifier' : 'username'}>
                      {isLogin ? 'Email или никнейм' : 'Никнейм (username)'}
                    </label>
                    <div className="auth-input-wrapper">
                      <User size={18} className="input-icon" />
                      <input
                        id={isLogin ? 'loginIdentifier' : 'username'}
                        type="text"
                        placeholder={isLogin ? 'никнейм или user@domain.com' : 'ваш_никнейм'}
                        value={isLogin ? loginIdentifier : username}
                        onChange={(e) => (isLogin ? setLoginIdentifier(e.target.value) : setUsername(e.target.value))}
                        disabled={loading}
                        autoComplete={isLogin ? 'username' : 'new-username'}
                        required
                      />
                    </div>
                  </div>

                  {/* Display Name Input (Registration only) */}
                  {!isLogin && (
                    <div className="auth-input-group animate-fade-in">
                      <label htmlFor="displayName">Отображаемое имя (необязательно)</label>
                      <div className="auth-input-wrapper">
                        <User size={18} className="input-icon" />
                        <input
                          id="displayName"
                          type="text"
                          placeholder="Александр"
                          value={displayName}
                          onChange={(e) => setDisplayName(e.target.value)}
                          disabled={loading}
                        />
                      </div>
                    </div>
                  )}

                  {/* Password Input with Caps Lock detector and focus retention toggle */}
                  <div className="auth-input-group">
                    <div className="auth-label-row">
                      <label htmlFor="password">Пароль</label>
                      {capsLockActive && (
                        <span className="auth-capslock-indicator" role="status">
                          <ArrowUp size={11} />
                          <span>Caps Lock</span>
                        </span>
                      )}
                    </div>
                    <div className="auth-input-wrapper">
                      <Lock size={18} className="input-icon" />
                      <input
                        ref={passwordInputRef}
                        id="password"
                        type={showPassword ? 'text' : 'password'}
                        placeholder={isLogin ? '••••••' : 'Введите надёжный пароль'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        onKeyDown={handlePasswordKey}
                        onKeyUp={handlePasswordKey}
                        onClick={handlePasswordKey}
                        onFocus={handlePasswordKey}
                        onBlur={() => setCapsLockActive(false)}
                        disabled={loading}
                        aria-describedby={!isLogin ? 'password-requirements' : undefined}
                        required
                      />
                      <IconButton
                        type="button"
                        className="auth-password-toggle-btn"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={handleTogglePassword}
                        title={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                        aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
                      >
                        {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                      </IconButton>
                    </div>

                    {/* 4-Segment Password Strength Progress Bar & Concise Hints (Registration only) */}
                    {!isLogin && password && (
                      <div className="auth-password-strength-box animate-fade-in" id="password-requirements">
                        <div className="auth-strength-header-row">
                          <span className="auth-strength-label-text">Надёжность пароля</span>
                          <strong style={{ color: passwordCriteria.strengthColor }}>
                            {passwordCriteria.strengthLabel}
                          </strong>
                        </div>

                        <div className="auth-strength-segments" aria-hidden="true">
                          {[1, 2, 3, 4].map((level) => (
                            <div
                              key={level}
                              className={`auth-strength-segment ${passwordCriteria.score >= level ? 'filled' : ''}`}
                              style={{
                                backgroundColor: passwordCriteria.score >= level ? passwordCriteria.strengthColor : undefined
                              }}
                            />
                          ))}
                        </div>

                        <div className="auth-requirements-compact">
                          {unmetHints.length > 0 ? (
                            <div className="auth-req-tags-row">
                              <span className="auth-req-label">Требуется:</span>
                              <div className="auth-req-tags">
                                {unmetHints.map((hint, idx) => (
                                  <span key={idx} className="auth-req-tag">{hint}</span>
                                ))}
                              </div>
                            </div>
                          ) : (
                            <div className="auth-req-all-valid">
                              <Check size={12} className="auth-req-valid-icon" />
                              <span>Все требования к паролю соблюдены</span>
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Remember Me Toggle and Forgot Password Link */}
                  {isLogin && (
                    <div className="auth-extra-row">
                      <label className="auth-remember-label">
                        <input
                          type="checkbox"
                          checked={rememberMe}
                          onChange={(e) => setRememberMe(e.target.checked)}
                        />
                        <span>Запомнить меня</span>
                      </label>
                      <button
                        type="button"
                        className="auth-forgot-password-link"
                        onClick={() => {
                          setIsResetPassword(true);
                          setErrorMsg('');
                          setResetSent(false);
                          setResetIdentifier(loginIdentifier || '');
                        }}
                      >
                        Забыли пароль?
                      </button>
                    </div>
                  )}

                  {/* Submit Button */}
                  <Button type="submit" className="auth-submit-btn" disabled={loading}>
                    {loading ? (
                      <span className="spinner"></span>
                    ) : isLogin ? (
                      <>
                        <LogIn size={18} />
                        <span>Войти в аккаунт</span>
                      </>
                    ) : (
                      <>
                        <UserPlus size={18} />
                        <span>Создать аккаунт</span>
                      </>
                    )}
                  </Button>

                  {/* Compact Demo Mode Button positioned below main submit button */}
                  {canUseLocalDemo && (
                    <div className="auth-demo-compact-section">
                      <Button variant="quiet"
                        type="button"
                        className="auth-demo-quick-btn"
                        onClick={handleDemoLogin}
                        disabled={loading}
                        title="Вход в демонстрационном режиме с локальным профилем"
                      >
                        <Zap size={14} />
                        <span>Быстрый вход в демо-режим</span>
                      </Button>
                      <span className="auth-demo-subtext">Локальный профиль без сетевой синхронизации</span>
                    </div>
                  )}
                </form>
              </>
            ) : (
              <div className="auth-reset-flow animate-fade-in">
                <div className="auth-reset-header">
                  <h3 className="auth-reset-title">Восстановление пароля</h3>
                  <p className="auth-reset-subtitle">
                    {isSupabaseConfigured ? 'Укажите email, привязанный к аккаунту. Мы отправим ссылку для сброса пароля.' : 'Введите ваш email или никнейм для получения ссылки на сброс пароля.'}
                  </p>
                </div>

                {resetSent ? (
                  <div className="auth-reset-success-box">
                    <div className="auth-reset-success-banner">
                      <CheckCircle2 size={16} />
                      <span>Инструкции по сбросу пароля отправлены на ваш email. Проверьте входящие сообщения.</span>
                    </div>
                    <Button
                      type="button"
                      className="auth-submit-btn"
                      style={{ marginTop: '16px' }}
                      onClick={() => {
                        setIsResetPassword(false);
                        setResetSent(false);
                        setErrorMsg('');
                      }}
                    >
                      <LogIn size={18} />
                      <span>Вернуться ко входу</span>
                    </Button>
                    <div className="auth-reset-actions" style={{ marginTop: '4px' }}>
                      <button
                        type="button"
                        className="auth-link-btn"
                        onClick={() => {
                          setIsResetPassword(false);
                          setResetSent(false);
                          setErrorMsg('');
                        }}
                      >
                        Вернуться ко входу
                      </button>
                    </div>
                  </div>
                ) : (
                  <form onSubmit={handleResetSubmit} className="auth-form">
                    <div className="auth-input-group">
                      <label htmlFor="resetIdentifier">{isSupabaseConfigured ? 'Email для восстановления' : 'Email или никнейм'}</label>
                      <div className="auth-input-wrapper">
                        <User size={18} className="input-icon" />
                        <input
                          id="resetIdentifier"
                          type={isSupabaseConfigured ? 'email' : 'text'}
                          placeholder={isSupabaseConfigured ? 'user@domain.com' : 'никнейм или user@domain.com'}
                          value={resetIdentifier}
                          onChange={(e) => setResetIdentifier(e.target.value)}
                          disabled={resetLoading}
                          autoComplete={isSupabaseConfigured ? 'email' : 'username'}
                          required
                        />
                      </div>
                    </div>

                    <Button type="submit" className="auth-submit-btn" disabled={resetLoading}>
                      {resetLoading ? <span className="spinner"></span> : <span>Отправить инструкции</span>}
                    </Button>

                    <div className="auth-reset-actions">
                      <button
                        type="button"
                        className="auth-link-btn"
                        onClick={() => {
                          setIsResetPassword(false);
                          setErrorMsg('');
                        }}
                        disabled={resetLoading}
                      >
                        Вернуться ко входу
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {/* Footer Security Badge */}
            <div className="auth-footer-security">
              <ShieldCheck size={14} className="security-shield-icon" />
              <span>Сквозное шифрование</span>
            </div>
        </div>
      </div>
    </div>
  );
}
