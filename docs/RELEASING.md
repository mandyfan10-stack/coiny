# Выпуск CoinGram

Релизы собираются автоматически после отправки тега вида `vMAJOR.MINOR.PATCH`.

## 1. Поднимите версию в `package.json` и верифицируйте:
   ```bash
   npm version 1.20.44 --no-git-tag-version
   npm run release:verify -- v1.20.44
   ```

## 2. Проверьте проект локально, без публикации

   ```bash
   npm ci
   npm run lint
   npm run typecheck
   npm test
   npm run build
   ```

   Сборка остаётся в `dist/`. Не используйте `npm run deploy` для проверки:
   по умолчанию команда публикует сайт на GitHub Pages.

### До PR и тега: проверьте, где запустятся тесты

- И CI, и релиз требуют успешных `npm audit --audit-level=low` и `npm audit --omit=dev --audit-level=low`. Чистая проверка runtime-зависимостей не заменяет полную. Сверяйте результат с SHA кандидата, а не с прошлым зелёным релизом.
- PR из того же репозитория может запустить live-тесты сразу, если заданы все секреты. До открытия PR сверьте проект Supabase и две **тестовые** учётные записи с одноразовым QA-стендом. Само наличие секретов этого не подтверждает. Не используйте для проверки действующие чаты и аккаунты.
- В текущем `release.yml` один и тот же `VITE_SUPABASE_URL` попадает в live-тесты и в `web-dist`, который публикуется на Pages. **Не подменяйте его адресом staging в релизном workflow**: пользователям уйдёт сборка, подключённая к стенду. Если тестовый и боевой адреса нельзя разделить и проверить, отложите тег; не пропускайте тесты.

### Если изменились миграции или Edge Functions

Релиз по тегу сам не обновляет размещённую базу и Edge Functions. Для пакета с `remove_chat_message` и `mark_chat_as_read_through`:

1. Прогоните обновление **с предыдущей версии схемы**, с синтетическими сообщениями и отметками чтения, на отдельном стенде. Сверьте список миграций по порядку, проверьте совместимость прежнего клиента и нового, сохранность ответов на сообщения и отметок чтения.
2. Перед выкладкой клиента подтвердите целевой проект и план восстановления; необходимые миграции и используемые Edge Functions должны быть установлены в своей среде. Не включайте Web Push или удаление медиа без отдельной проверки. Локальный прогон SQL не подтверждает готовность размещённой базы.
3. При проблеме сначала верните прежний проверенный клиент, если он совместим с обновлённой схемой. Не откатывайте БД вслепую. Патч без изменений схемы можно выделить отдельно, но аудит, live-тесты и проверка версии всё равно обязательны.

## 3. Создайте и отправьте тег только для выпуска:
   ```bash
   git add .
   git commit -m "release: prepare v1.20.44"
   git push origin main
   git tag v1.20.44
   git push origin v1.20.44
   ```

Тег запускает `.github/workflows/release.yml`. Workflow повторно проверяет версию, запускает линтер и тесты, публикует GitHub Pages, собирает подписанный APK и Windows-установщик, затем создаёт GitHub Release.

## Android signing key

Локальные файлы: `android/keystores/` (gitignored). Полная инструкция: [SIGNING.md](./SIGNING.md).

```powershell
powershell -File scripts/backup-android-keystore.ps1
powershell -File scripts/sync-android-signing-secrets.ps1
```

Зашифрованный бэкап пишется в `%USERPROFILE%\Documents\Coingram-secure-backups\`. **Скопируйте `.bin` + `.meta.json` с этой машины** (USB / второй vault).

APK из релиза `v1.20.5` был подписан временным debug-ключом. Перед установкой первой постоянной release-сборки `v1.20.7` старый APK потребуется удалить; дальнейшие версии обновляются поверх.

Потеря ключа блокирует обновления поверх release-сборок. CI: `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`.

## Подпись Windows

Нужен **купленный** OV/EV code-signing сертификат (или Azure Trusted Signing). Self-signed SmartScreen не убирает.

После получения PFX:

```powershell
powershell -File scripts/setup-windows-signing-secrets.ps1 -PfxPath C:\path\to\codesign.pfx
```

Секреты: `WINDOWS_CERTIFICATE_BASE64`, `WINDOWS_CERTIFICATE_PASSWORD`.  
Пока секретов нет — EXE **unsigned**, SmartScreen предупреждает. Подробности: [SIGNING.md](./SIGNING.md).
