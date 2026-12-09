# Text Animation (Inugram Plugin)

Анимации ввода текста для Telegram-клиента **Inugram**: плавное появление букв (размытие, наплыв, масштаб, поворот), текучий курсор и жидкое выделение, тень исчезновения и разлёт частиц при стирании и отправке сообщений.

Оригинальная идея и реализация: `@itskotovski` и `@mishabotov` (порт на Inugram).

## Прозрачность и безопасность

В этом репозитории **нет скрытых бинарных файлов** — ни готовых `.dex`, `.jar`, `.class`, ни захардкоженных `DEX_BASE64`-строк:

- Весь Java-код ядра (`src/java/com/textanimation/*.java`) и минимальная прослойка `XposedBridge` (`src/java/de/robv/android/xposed/*.java`) полностью открыты.
- Весь JS-код плагина, настройки, превью и 8 Xposed/JVM-рутин находятся в `src/plugin.js` (вместо байткода там стоит плейсхолдер `'__DEX_BASE64__'`).
- Итоговый файл `dist/text_animation.inu.js` собирается воспроизводимо из этих исходников скриптом `scripts/build.py` (или автоматически через GitHub Actions в `.github/workflows/build.yml`).

### Разрешения (`@grant`) и затрагиваемые классы

Плагин запрашивает ровно два разрешения, необходимых для перехвата рисования поля ввода:

- `unsafe.jvm` — загрузка скомпилированного `classes.dex` через `InMemoryDexClassLoader` (с fallback на `DexClassLoader` в `codeCacheDir`), синхронизация настроек и нативный виджет предпросмотра (`EditTextCaption`).
- `unsafe.xposed` — установка хуков только на:
  - `org.telegram.ui.Components.EditTextBoldCursor#onDraw(Canvas)` (отрисовка анимации появления букв, курсора и выделения),
  - `android.widget.TextView#onDraw(Canvas)` (клиппинг нативных глифов поверх `QuoteSpan`),
  - `org.telegram.ui.Components.EditTextBoldCursor` — смена/обновление курсора,
  - `org.telegram.ui.Components.ChatActivityEnterView` — взрыв частиц в сторону кнопки отправки (`sendMessage` / `sendMessageInternal`).

В коде **нет** сетевых запросов, телеметрии, чтения личных чатов/токенов, доступа к внешним файлам и скрытых диалогов.

## Структура проекта

```text
text-animation/
├── .github/workflows/build.yml        # Сборка, тесты и публикация артефакта в CI
├── scripts/build.py                   # Сборка dist/text_animation.inu.js из исходников
├── src/
│   ├── plugin.js                      # Манифест, UI настроек, превью и биндинг хуков
│   └── java/
│       ├── com/textanimation/         # Ядро анимаций, глифов, курсора и частиц
│       └── de/robv/android/xposed/    # Минимальный локальный shim для callback-ов хуков
└── tests/
    ├── plugin.test.cjs                # Тесты JS-плагина, настроек, превью и рутин
    └── dex.test.cjs                   # Верификация DEX-заголовка/SHA-1 и VM-тесты Glyphs
```

## Сборка

Требования: **Python 3.8+**, **JDK 8+** (`javac`), **Android SDK** (`android.jar` и `d8`, либо `r8.jar`).

```bash
# Автопоиск SDK через ANDROID_HOME / ANDROID_SDK_ROOT
python3 scripts/build.py

# Или с явными путями
python3 scripts/build.py \
  --android-jar /path/to/android.jar \
  --d8 /path/to/d8 \
  --out dist/text_animation.inu.js
```

Для проверки воспроизводимости можно передать `--keep-dex build/classes.dex`.

## Тестирование

```bash
# Тесты JS-плагина (работают сразу на src/plugin.js без JDK)
node --test tests/plugin.test.cjs

# Полный прогон после сборки dist/text_animation.inu.js
REQUIRE_BUILT_DEX=1 node --test tests/*.test.cjs
```

## Авторство и лицензия

Порт основан на плагине **Text Animation** от `@itskotovski` и `@mishabotov`. Оригинальная лицензия авторами отдельно не публиковалась; перед коммерческим использованием или форком уточните условия у авторов оригинала.
