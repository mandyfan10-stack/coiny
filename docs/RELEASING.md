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

Для отдельной репетиции упаковки в Linux (Node.js, Bash, Git и `sha256sum`; без установки npm-зависимостей и без доступа к сети):

```bash
node --test tests/releaseWorkflowContracts.test.mjs tests/pagesAssetRetention.test.mjs
```

Команда прогоняет шаги упаковки на искусственных файлах, подменяет публикацию в GitHub локальной заглушкой, а для Pages использует временный локальный Git-репозиторий. Windows-установщик должен совпадать с именем продукта и версией тега: файл от прошлой сборки не подойдёт. Это не сборка подписанных установщиков и не замена аудиту или live-тестам ниже.

### До PR и тега: проверьте, где запустятся тесты

- И CI, и релиз требуют успешных `npm audit --audit-level=low` и `npm audit --omit=dev --audit-level=low`. Чистая проверка runtime-зависимостей не заменяет полную. Сверяйте результат с SHA кандидата, а не с прошлым зелёным релизом.
- CI на `main`, на PR из того же репозитория и проверка тега запускают live E2E только на выделенном QA-проекте. На fork PR секретов нет: live job пропускается, а mock-проверки не удостоверяют готовность к выпуску. Отсутствие конфигурации в доверенном workflow или совпадение production и QA блокирует прогон **до входа в аккаунт**.
- `VITE_SUPABASE_URL` и `VITE_SUPABASE_PUBLISHABLE_KEY` остаются production-конфигурацией. `QA_SUPABASE_URL`, `QA_SUPABASE_PUBLISHABLE_KEY` и шесть `QA_E2E_*` задаются отдельно. Используйте канонические URL разных Supabase-проектов и две синтетические учётки; не переносите пользовательские пароли в QA. [Подготовка стенда и список секретов](./live-e2e.md).
- Release validate собирает непубликуемый QA-клиент. Только после успешного live E2E отдельный runner собирает `production-web-dist` для Pages; Android и Windows отдельно собирают клиент на production-конфигурации. Каждый из трёх шагов сверяет целевой backend с байтами собранного клиента. Не указывайте QA вместо production. Проверка разных project refs не заменяет проверку владельца, схемы, учёток и плана восстановления.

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

### Проверка скачанного установщика

Для релизов, собранных этим workflow: скачайте установщик и его `.sha256` из одного релиза в одну папку. В Linux подставьте номер скачанной версии вместо `X.Y.Z` и проверьте нужный файл:

```bash
sha256sum -c CoinGram-X.Y.Z-android.apk.sha256
# или для Windows-установщика:
sha256sum -c CoinGram-Setup-X.Y.Z.exe.sha256
```

Ранее выпущенные файлы не изменяются. Совпадение контрольной суммы подтверждает целостность, но не заменяет проверку подписи. Новый процесс публикации проверяет обе пары после скачивания артефактов и до загрузки файлов релиза.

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
