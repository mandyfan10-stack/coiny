# Live E2E: два пользователя, сообщения и WebRTC

Live-набор запускает два изолированных браузерных контекста:

- `tests/e2e/two-user-call.spec.mjs` — установка WebRTC-звонка, **live remote audio tracks** (fake media devices), hangup;
- `tests/e2e/two-user-read-receipt.spec.mjs` — отправка, получение, прочтение, reload, двойная галочка.

В CI обязательны **четыре** успешных сценария: обычный звонок и звонок с задержкой подписки получателя (в обоих — рост RTP в обе стороны), прочтение после reload и геометрия панели реакций. Пропущенный или исключённый из запуска обязательный сценарий не засчитывается. В Actions сохраняются только JSON с этапами звонка и размерами элементов, на 7 дней; трассы, видео, скриншоты и HTML-отчёты с данными тестовых аккаунтов не загружаются.

После прогона синтетические данные остаются **только в QA**: в общем личном чате добавляются одно сообщение для проверки прочтения и три для панели реакций, а также может оставаться история звонков. Повторные попытки могут создавать дополнительные строки. Тесты не стирают весь чат: старые записи нужны, в том числе для проверки прокрутки. Очистка накопленной истории при необходимости — отдельная операция только по идентификаторам тестовых аккаунтов в QA, а не сброс базы.

Тесты намеренно не регистрируют и не удаляют пользователей. Для них нужны две постоянные QA-учётки с уже настроенным E2EE.

## Разделение staging и production

Для доверенного CI и для выпуска нужен **отдельный** размещённый QA-проект Supabase с миграциями кандидата, включёнными Auth/Realtime и двумя синтетическими аккаунтами. Создание/миграция проекта и заполнение секретов не выполняются workflow. Не используйте чужие или боевые аккаунты. На QA заранее проверьте вход, разблокировку E2EE и поиск собеседника.

| GitHub Actions secret | Значение |
|---|---|
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | Существующий production URL и **публичный** ключ; не заменять настройками QA |
| `QA_SUPABASE_URL`, `QA_SUPABASE_PUBLISHABLE_KEY` | Канонический HTTPS URL и отдельный публичный ключ QA-проекта |
| `QA_E2E_USER_A`, `QA_E2E_PASSWORD_A`, `QA_E2E_ENCRYPTION_PASSWORD_A` | Логин, пароль и пароль разблокировки первого синтетического пользователя |
| `QA_E2E_USER_B`, `QA_E2E_PASSWORD_B`, `QA_E2E_ENCRYPTION_PASSWORD_B` | То же для **другого** синтетического пользователя |

Формат обоих URL: `https://<20-символьный-project-ref>.supabase.co`. Алиасы, собственные домены и другой URL веб-клиента не принимаются: два разных имени могут вести в одну базу. Подходят `sb_publishable_…` или старые публичные ключи роли `anon`, не `service_role` или `sb_secret_…`. Проверка формата не подтверждает права на проект или готовность схемы.

CI (push в main, PR из того же репозитория) и релиз по тегу обязаны пройти preflight и три live-спецификации: звонок, отметка прочтения и положение панели реакций. При неполных настройках job завершается ошибкой. У fork PR нет секретов: есть обычные проверки и mock UI, но не подтверждение live E2E. В Actions Playwright поднимает локальный preview **QA-сборки**, не открывает Pages. Тестовые пароли доступны только на этапе live-тестов.

## Локальный прогон этих же live-спецификаций (PowerShell)

В новом сеансе задайте переменные окружения из защищённого хранилища: `PROD_SUPABASE_URL` / `PROD_SUPABASE_PUBLISHABLE_KEY` для сравнения, `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` **со стенда**, шесть `E2E_*` — только с QA-данными из таблицы (без префикса `QA_`). Очистите `E2E_BASE_URL` и отключите mock-флаги. Не копируйте боевые пароли.

```powershell
$env:CI = 'true'   # не переиспользовать ранее открытый preview
node scripts/check-live-qa.mjs targets
if ($LASTEXITCODE -ne 0) { throw 'Проверьте QA-проект' }
node scripts/check-live-qa.mjs accounts
if ($LASTEXITCODE -ne 0) { throw 'Проверьте QA-аккаунты' }
npm run build
if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать QA-клиент' }
node scripts/check-live-qa.mjs artifact
if ($LASTEXITCODE -ne 0) { throw 'Неверная конфигурация QA-сборки' }
npx playwright test tests/e2e/two-user-call.spec.mjs tests/e2e/two-user-read-receipt.spec.mjs tests/e2e/reaction-drawer-layout.spec.mjs
```

Playwright поднимает Chromium с:

- `--use-fake-ui-for-media-stream`
- `--use-fake-device-for-media-stream`

и разрешениями `microphone` / `camera`.

## Ручной чеклист: offline queue

Unit-покрытие: `tests/offlineQueue.test.mjs` (enqueue/load, network errors, media upload path).

На реальном устройстве / двух вкладках с live Supabase:

1. Войти двумя пользователями, открыть личный чат.
2. На отправителе: DevTools → Network → **Offline** (или airplane mode).
3. Отправить текст и (опционально) фото/голосовое.
4. Убедиться: сообщение в UI как pending / offline, без «пропажи» из списка.
5. Вернуть Online.
6. Сообщение доставляется (pending снимается), на втором клиенте появляется в Realtime.
7. Reload отправителя: история и delivered-статус сохраняются.

## Ручной чеклист: WebRTC media (физические устройства)

Автоматизация закрывает signaling + fake media path. Для «настоящего» A/V:

1. Два браузера / два телефона (HTTPS или localhost).
2. Разрешить mic (и cam при видео).
3. A звонит B → B принимает.
4. Обе стороны слышат/видят (не только таймер звонка).
5. Mute / unmute, (опционально) camera / screen share.
6. Hangup с любой стороны → overlay закрывается у обоих, нет «зависшего» звонка.

## Ручной чеклист: group call (smoke)

1. Создать группу ≥2 участников (лучше 3).
2. Старт группового звонка.
3. Presence: участники появляются в overlay.
4. Mesh: каждый слышит остальных (или fake feeds в devtools).
5. Выход одного участника не рвёт остальных.

Contract-тесты mesh/presence: `tests/groupCallContracts.test.mjs`.

## Unit / contract без live secrets

```bash
npm test          # E2EE crypto + offline queue + contracts
npm run typecheck
```

E2EE regression (wrong password, reload re-derive, safety UI): `tests/e2eeRegression.test.mjs`.
