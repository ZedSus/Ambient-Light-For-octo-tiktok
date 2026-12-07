# Changelog

## V1.0.1
- Performance: FPS slider now supports 1–60 FPS; default is 20 FPS.
- Migration: the old built-in default of 8 FPS is moved to 20 once; other saved values are preserved.
- Fix: photo posts and large image cards in recommendation feeds receive a dynamic Ambient Light glow. Small avatars and comment images are excluded.
- Fix: photo posts use a blurred copy of the original image as the Ambient Light source; canvas pixel access and CORS are not required.
- Fix: video player shadow is strictly black and no longer inherits tinted filters from previous builds.
- Version remains 1.0.1.


## V1.0.1 — исправление теней и переключения видео
- Video shadow is forced to black only; tinted filters inherited from older builds are not reused.
- Replaced the fixed purple photo fallback with a blurred copy of the original image, which works without canvas pixel access.
- Video identity now includes the element, route and media metadata; source changes reset cached colours and frames.
- Feed/detail video selection is rescored regularly and after nested scroll completion/history navigation to avoid retaining the previous post.
- Plugin version remains 1.0.1.


## V1.0.1 — black shadow and media reselection
- Video shadow uses only black; legacy tinted filters are never included in the active filter.
- Photo Ambient Light uses a blurred layer built from the original photo instead of a fixed purple fallback.
- Video/post identity includes the media element, route and media metadata; old frame caches are cleared when the selected post changes.
- Completed swipes, history navigation, DOM source changes and media load events trigger a fresh player scan.
- Version remains 1.0.1.


## Исправления после fix7 — 1.0.1
- Чёрная тень распространяется по всей области фона видеоплеера, а не только по нижней кромке.
- Фотопост на странице `/photo/` теперь рисуется в общем Ambient Light canvas; этот же кадр копируется под комментарии.
- Открытие/закрытие комментариев и DOM-переходы сканируются быстрее; добавлены реакции на click/transition/animation и изменения состояния панели.
- Сброс/поиск источника учитывает `seeking`, `seeked`, `ended` и переходы; старые canvas-кадры немедленно скрываются.
- Добавлены отдельные уровни затемнения общего фона, подложки плеера и комментариев. Переключатель затемнения выключен по умолчанию.
- Версия манифеста остаётся 1.0.1.

- Расширен выбор прямоугольника чёрной тени: теперь учитываются внешние контейнеры и колонки плеера, а не только ближайшая подложка видео.


## 1.0.1 — Independent shadow controls
- Added a master shadow switch to disable all shadows at once.
- Added separate switches for the video-frame shadow and player-backdrop shadow.
- Added independent opacity and blur controls for both shadow layers.
- Kept both shadow layers enabled by default to preserve the previous appearance.


## Fix 10 — упрощённые настройки
- Единые непрозрачность и размытие применяются к обеим теням.
- Сохранены общий выключатель теней и отдельные переключатели под видео и подложкой.
- Удалён дублирующий переключатель Ambient Light из собственной панели; включение и отключение выполняется средствами TikTok Octo.
- Добавлены кнопки «Включить затемнение» и «Кастомизированное затемнение» с цветом из текущей темы Octo; повторное нажатие активной кнопки выключает режим.
- Манифест: 19 настроек из разрешённых 20. Версия остаётся 1.0.1.


## Fix 11 — тень видео
- Исправлено отображение тени под самим видео: теперь используется фиксированный viewport overlay, не обрезаемый overflow-контейнерами TikTok.
- Включение индивидуальной тени автоматически активирует общий переключатель, если он был отключён.
- Версия 1.0.1 без изменений.


## Fix 12 — тень под видеокадром
- Вынесен видео-shadow overlay в корень документа за пределы body и DOM-контейнеров TikTok.
- Установлен высокий отдельный z-index, сохранены прозрачный центр и pointer-events: none.
- Версия 1.0.1 без изменений.
