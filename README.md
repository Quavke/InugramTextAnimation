# Text Animation (Inugram Plugin)

Анимации ввода текста для Telegram-клиента **Inugram**: плавное появление букв (размытие, наплыв, масштаб, поворот), текучий курсор и жидкое выделение, тень исчезновения и разлёт частиц при стирании и отправке сообщений.

Оригинальная идея и реализация: `@itskotovski` и `@mishabotov` (порт на Inugram).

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
