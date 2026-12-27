# Репетиция Windows-упаковки, 27.12.2026

Базовый SHA: `744f460ff9315beb90d34ffdf839c62e4c464d0d`. **Это лабораторная mock-сборка, не релиз и не проверка установленного приложения на Windows.** Ни зависимости основного проекта, ни строгие gates CI/release не заменены. Данные пользователей и production не использовались.

## Полный npm-аудит альтернатив

Реально разрешённые графы, включая все прежние runtime- и dev-зависимости проекта, кроме заменяемого `electron-builder@26.18.0`:

| Замена (точные версии) | С существующими overrides | Без overrides |
|---|---:|---:|
| `@electron/packager@20.3.1` | 0 / 276 | **0 / 282** |
| Packager + `electron-winstaller@5.4.4` | 0 / 287 | 0 / 310 |
| Packager + `electron-wix-msi@5.1.3` | 0 / 289 | 0 / 295 |
| `@electron-forge/cli@8.1.2` + `@electron-forge/maker-squirrel@8.1.2` | 2 high affected / 394 | — |
| Forge CLI + `@electron-forge/maker-wix@8.1.2` | 2 high affected / 397 | — |

В отдельной чистой копии для варианта 0 / 282 удалены **все** overrides и старый lock, заменена одна прямая dev-зависимость. Node 24.24.0, npm 11.21.3. Алгоритм проверки: `npm install --package-lock-only --ignore-scripts --no-audit --no-fund`, затем обычный `npm ci` со скриптами (`ELECTRON_SKIP_BINARY_DOWNLOAD=1`; ZIP Electron проверен отдельно), `npm audit --audit-level=low`, `npm run typecheck`, `npm run lint`, `npm run build -- --mode mock`. Все проверки прошли. В этом lock отсутствуют `electron-builder`, `app-builder-lib`, `app-builder-bin`, `node-gyp`; только `tar@8.2.2`. SHA-256 экспериментального lock: `b27186b5f058899bcebec21dc39ec29db7de69b20860847edccdc65a415f2980` (lock не включён в эту запись; новое разрешение зависимостей может отличаться). Нулевой аудит относится только к этому npm-графу и актуальной на момент проверки базе advisories, не к основному проекту и не к внешним бинарникам.

Squirrel и WiX прошли проверку зависимостей, но прямые запуски на Linux не дали инсталлятора: Squirrel требует Mono/Wine, WiX — Wine для обработки PE и light.exe/candle.exe для компиляции. Squirrel использует другой per-user layout и Update.exe; MSI UpgradeCode отслеживает прежние установки MSI, а не произвольную установленную NSIS-версию. Эти варианты не являются доказанной заменой для уже установивших Coiny. Источники: [Squirrel](https://www.electronforge.io/config/makers/squirrel.windows), [WiX](https://www.electronforge.io/config/makers/wix-msi), [MSI FindRelatedProducts](https://learn.microsoft.com/en-us/windows/win32/msi/findrelatedproducts-action).

## Реальный кандидат NSIS: источник и чтение архива

В эксперименте Packager создаёт Windows x64 payload, отдельно поставляются закреплённые NSIS-компилятор и исходники прежних NSIS-шаблонов; JS-код app-builder-lib, его npm-зависимости и lifecycle scripts не исполняются. Эти внешние входы всё равно подлежат отдельной проверке происхождения, безопасности и обновлений.

- [Electron 43.8.3 Windows x64](https://github.com/electron/electron/releases/tag/v43.8.3): ZIP SHA-256 `98efbd2d1c7bd44150c0aa800cd9ac5fefcefd2d44fd94958a95d6744d86c6de` совпадает с опубликованной контрольной суммой.
- [NSIS 3.12 bundle, выпуск nsis@1.2.1](https://github.com/electron-userland/electron-builder-binaries/releases/tag/nsis%401.2.1): архив SHA-256 `56997fdefe25e7928a1a68b4583d08b240b66cf660234053b20131a74cc082f4`.
- [NSIS-шаблоны app-builder-lib@26.18.0](https://registry.npmjs.org/app-builder-lib/-/app-builder-lib-26.18.0.tgz): закреплённый SHA-512 `971f8a92e09264771b1027f8477200702f55385934f9c314c258ceeb7b39cbccaa4b52f0d2c4469a33da5ac3f03f7cefde885961b32152f8d77a24175d98495c`.
- Независимая распаковка: Debian Trixie `7zip 25.01+dfsg-1~deb13u2`. InRelease проверен ключами Debian, SHA-256 Packages.xz и скачанного .deb сверены с подписанным индексом.

Кандидат `CoinGram-Setup-1.20.98.exe` (unsigned/mock, 154025437 байт; SHA-256 `7b6c94560c790c13ef2b76c2a54b822451a50dbeb1e4f3b4edf19e39c8e663fe`) распакован без исполнения PE. Из 83 элементов архива все **75 файлов Electron (381948126 байт)** совпали по SHA-256 с исходным payload; оставшиеся 7 — ожидаемые NSIS wizard/plugin-файлы, плюс отдельный NSIS-деинсталлятор x86 (253422 байта, SHA-256 `d1ef005167370a09faf395def9dd54c3222b5e9cd77792630a3f3be1d80059fc`). SHA-256 заголовка ASAR совпал с ресурсом целостности PE, а действующий верификатор подтвердил 9/9 security fuses. Вложенный деинсталлятор не подписан. 7-Zip распознаёт архив и извлекает данные, но выводит диагностическую пометку NSIS 3.12 `BadCmd=13`: это не доказательство корректного исполнения установщика.

Отдельно распакован [публичный v1.20.97](https://github.com/mandyfan10-stack/Coiny/releases/tag/v1.20.97), `CoinGram-Setup-1.20.97.exe`, 119395909 байт, SHA-256 `6820794b15e9cecb7d47ac8e52d97e5eaa9e0ec8772b398824fc2d2774736054`. Сохранены имя пакета `coingram-chat`, main `electron-main.cjs`, PE ProductName `Coiny`, отсутствие productName override в ASAR. Исходники кандидата используют прежний GUID `a4e8c80e-80f2-571c-8caf-7e6f8201fead`, AUMID `com.coingram.chat` и assisted NSIS install modes; в шаблонах предусмотрено чтение прежнего пути из HKCU/HKLM InstallLocation.

Известная разница файлов: одинаковое содержимое лицензии под именем `LICENSE` вместо `LICENSE.electron.txt`, новый файл `version`, отсутствуют `resources/app-update.yml` и `resources/elevate.exe`. Первый содержал публичные сведения о GitHub provider/cache; второй не идентичен helper из нового NSIS bundle. В текущем коде нет вызовов electron-updater, но совместимость механизма обновления не доказана. Не копировать старый helper вслепую: до выпуска подтвердить необходимость этих файлов и безопасное сохранение контракта либо явно обосновать отсутствие поддержки.

## Обязательный следующий gate

На чистых изолированных x64 Windows VM проверить опубликованную 1.20.97 → mock-кандидат отдельно в currentuser и allusers; установку в пользовательскую директорию с пробелами и обновление без принудительного нового пути; корректные ярлыки и AUMID; одну запись в правильном разделе Uninstall; реально используемый прежний Electron profile и сохранность тестовых данных; удаление приложения без удаления профиля. Затем проверить настоящий подписанный путь, включая ожидаемый сертификат приложения, деинсталлятора и setup, без ослабления существующей проверки подписи. Нативный прогон и проверка автообновления здесь не выполнены. Все обычные CI/release gates, в том числе полный аудит и live QA, по-прежнему обязательны; никаких тегов, публикаций или замены основного установщика на основании этой записи.
