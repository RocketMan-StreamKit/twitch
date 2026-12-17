# Twitch

[English](#english) | [Русский](#русский) | [Українська](#українська)

## English

### For users

Integration with Twitch API to display stream information, chat, viewer count in the status bar, and more.

**Chat notifications:** configurable framed chat events — raids, shoutouts, watch streaks, reward redemptions, first-time chatter messages, and subscription notices (same style as announcements). Optional TTS for highlighted channel-point messages (off by default; uses the TTS engine from StreamKit+ settings). `/me` messages are unwrapped from CTCP ACTION form; when enabled (default), their text uses the author's nickname color (`_as_user_`).

**Channel point rewards:** setting **When a reward is no longer needed** controls what happens when a trigger is removed, a sound/hotkey is disabled, or StreamKit / this addon shuts down: do nothing (default), pause on Twitch, disable on Twitch, or delete on Twitch. While StreamKit is connected, rewards used by active triggers are always forced enabled and unpaused (including after manual changes on Twitch while the app was closed). Generating a reward through a trigger reuses an existing reward with the same title and updates its cost. When a reward is already selected, changing the cost field and blurring it (or clicking **Update cost**) updates that reward by id on Twitch — only for rewards created by StreamKit (Twitch only allows the creating app to change cost). Rewards from the Twitch dashboard or another app can be selected as triggers, but their cost must be changed outside StreamKit. The cost field syncs from Twitch when you are not editing it. Disabled or paused rewards are marked in the picker. Saving a reward trigger without selecting or generating a reward is blocked. Optional emoji prefixes in generated reward titles (on by default): sounds — 🔊, overlays — 📺, hotkey integrations — ⌨️, game integrations — 🎮, addon settings — 🧩. Rewards generated from an addon `triggers` field with `valueContext: { userInput: true }` ask the viewer for text. Optional random background color for each newly generated reward (off by default). If a reward used by triggers was deleted on Twitch, the addon recreates it automatically (or remaps onto an existing same-title reward without changing its cost) and updates trigger bindings to the new reward id.

**Automation:** optional auto-clip when a latest-events record includes an overlay attach (off by default): creates a Helix clip (`clips:edit`) with configurable length (15–60 seconds, default 30), timed so the trigger lands near the 5th second. Optional chat post of the clip URL after creation (on by default; uses the bot account when connected). Optional Helix shoutout on incoming raid (off by default; not the `/shoutout` chat command; needs `moderator:manage:shoutouts`), with configurable minimum raiders (default 10) and delay in seconds (default 10). Optional auto-disable of followers-only chat on incoming raid (off by default; needs `moderator:manage:chat_settings`): if followers-only mode is on and the raid meets the minimum raider count (default 10), it is turned off for a configurable number of minutes (default 10, range 1–180) and then restored with the previous follow duration. Another qualifying raid while it is already off extends the window. Optional chat notification after it is lifted (on by default; uses the bot account when connected); the text is editable and supports `{name}` (raider display name), `{login}` (raider username), `{count}` (viewers in the raid), and `{minutes}` (how long followers-only mode stays off).

**VIP sync:** optional automatic VIP management (off by default; needs `channel:manage:vips` — you are asked to re-authorize when you enable it). Every N minutes (default 60, minimum 5) VIP is granted to paid subscribers whose tenure reaches the configured number of months (default 3; 0 = every subscriber; gifted subs are ignored unless enabled) and to everyone in your own optional list of usernames / user ids. Tenure is the highest of EventSub `cumulative_months`, months since the addon first saw the paid sub, and manual `login=months` overrides. Optional removal of VIPs that match no rule (off by default) and a configurable pause between Twitch calls (default 1050 ms). Manual run button in settings. There is no built-in user list — everything is configured in **VIP sync** settings. Optional chat messages on grant/revoke (`{login}`, `{months}`, `{min_months}`) and an info command (default `!vip`, empty = off; reply placeholders `{months}`, `{users}`, `{interval}`, 15 s cooldown).

**Clips on the server:** while Twitch is connected (live or not), the addon checks the channel every 2 minutes and keeps the 200 newest clips by any author in server storage under the key `clips` (newest first, on by default). Each entry holds the Helix clip fields plus `moment_at` — when the clipped moment was broadcast, which differs from `created_at` for clips made from a past broadcast; it is `null` when Twitch no longer provides the recording or the offset in it.

**Viewer activity on the server:** while Twitch is connected, the addon polls the chatters list every 30 seconds and keeps the visits of the last 12 hours in server storage under the key `viewers` (newest first, always on; capped at about 3 MB). Each entry is `{ uid, l, n, joined_at, left_at }` (`uid` — Twitch user id, `l` — login in lowercase, `n` — display name with the viewer's own letter case); `left_at` is `null` while the viewer is in chat. Viewers already in chat when the addon starts are recorded as entered at that moment. A viewer who comes back gets a new entry. This is independent of the “join/leave” chat messages setting. Who is in chat right now is kept under the key `viewers_now`: `{ at, count, viewers: [{ uid, l, n }], truncated, stopped }`. It is rewritten on every poll, `at` (ISO 8601) is when the list was received from Twitch, `count` is the real number of viewers, `truncated` is `true` when the list was cut by the size limit (about 1 MB), `stopped` is `true` after the addon stopped watching the chat (the list is then empty and is not a real chat state). The streamer, the bot account connected to the addon and widespread chat bots (Nightbot, StreamElements, Streamlabs, Moobot, Fossabot, WizeBot and similar, recognised by login) are excluded from both keys and from the join/leave chat messages.

**Addon RPC:** other addons can reuse Twitch OAuth and Helix API through `addons.request('twitch', …)` — `getScopes`, `addScopes`, `apiGet`, `apiPost`, `apiPut`, `apiPatch`, `apiDelete`, `getChannelId`, and `sendChatMessage`. Missing scopes trigger re-authorization in the browser when the user was already logged in.

**Bot account:** optional second Twitch login for sending chat messages (`user:write:chat` only). Other addons' `sendChatMessage` uses the bot when configured, otherwise the main account. Dashboard `onChatSend` with `system: true` uses the bot when connected, otherwise (and for non-system messages, including the chat input) the main account. Authorization links for both accounts can be copied from settings.

**Reserve login (second device):** the main and bot accounts can be authorized through a separate backup Twitch application. Twitch keeps only one session per account per application, so logging in with the same account on a second device through the main login signs out the first device. The addon remembers which login (main or reserve) issued each token and sends the matching `Client-ID` to Helix. Rewards created by one application can only be edited through that same application.

**Install:** Settings → Addons → Install from folder (or drag-and-drop the folder/zip into the app window).

### For developers

This addon is a **TypeScript worker** integration. Entry point: `index.ts` (compiled to `index.js`).

**Local build**

```bash
npm install
npm run build
```

Install the `dist/` folder contents (or the release zip) via StreamKit+ settings.

**Dependencies**

- [`@rocketman-streamkit/types`](https://www.npmjs.com/package/@rocketman-streamkit/types) — sandbox API typings
- [Addon developer docs](https://github.com/RocketMan-StreamKit/types)

**Manifest**

| Field | Value |
| --- | --- |
| Type | `platform.streaming` |
| Permissions | NETWORK_REQUEST, NETWORK_WEBSOCKET, WEB_END_POINTS, DASHBOARD_EVENTS, DASHBOARD_EVENTS_INCOMING, DASHBOARD_CHAT, STATUS, NOTIFY, TTS |

**Addon-to-addon API** (`depends_on: ["twitch"]` recommended):

```ts
// Current OAuth scopes
const { grantedScopes, requiredScopes } = await addons.request('twitch', 'getScopes');

// Request additional scopes (logged: which addon requested which scope)
await addons.request('twitch', 'addScopes', { scopes: ['clips:edit'] });

// Proxy Twitch API calls (logged: which addon requested which URL)
const clips = await addons.request('twitch', 'apiGet', {
  url: 'https://api.twitch.tv/helix/clips?broadcaster_id=123',
  scopes: ['clips:edit'],
});

// Send a chat message (bot account when configured, otherwise main)
await addons.request('twitch', 'sendChatMessage', { message: 'Hello!' });
```

Methods: `getScopes`, `addScopes`, `apiGet`, `apiPost`, `apiPut`, `apiPatch`, `apiDelete`, `getChannelId`, `sendChatMessage`. If scopes are missing and the user was previously authorized, the Twitch addon opens OAuth in the browser automatically.

**Addon events** (`addons.subscribe('twitch', …)`): the addon emits poll and prediction lifecycle events from Twitch EventSub so other addons can react without polling.

| Event | When | Payload highlights |
| --- | --- | --- |
| `pollBegin` | Poll created / started | `id`, `title`, `choices[]`, voting settings, `started_at`, `ends_at` |
| `pollProgress` | Votes updated | same + per-choice `votes` / `bits_votes` / `channel_points_votes` |
| `pollEnd` | Poll ended | same + `status`, `ended_at` |
| `predictionBegin` | Prediction created / started | `id`, `title`, `outcomes[]`, `started_at`, `locks_at` |
| `predictionProgress` | Bets updated | same + `users`, `channel_points`, `top_predictors` |
| `predictionLock` | Betting locked | same + `locked_at` |
| `predictionEnd` | Prediction resolved / canceled | same + `status`, `winning_outcome_id`, `ended_at` |

```ts
const sub = await addons.subscribe('twitch', 'pollBegin', ({ data }) => {
  console.log('Poll started:', data.title, data.choices);
});

await addons.subscribe('twitch', 'predictionEnd', ({ data }) => {
  console.log('Prediction ended:', data.title, data.winning_outcome_id, data.status);
});

// later: sub.Destroy();
```

Requires Twitch scopes `channel:read:polls` and `channel:read:predictions` (already requested by this addon). Events are emitted even when chat-feed poll notifications are disabled in settings.

## Русский

### Для пользователей

Интеграция с Twitch API для отображения информации о стриме, чата, онлайна в строке состояния и многого другого.

**Оповещения в чате:** настраиваемые события в рамке — рейды, shoutout, watch streak, применение наград, первые сообщения зрителей и подписки (в том же стиле, что и анонсы). Опциональное озвучивание выделенных сообщений через TTS (по умолчанию выкл.; использует движок TTS из настроек StreamKit+). Сообщения `/me` разбираются из CTCP ACTION; при включённой настройке (по умолчанию) текст показывается цветом ника автора (`_as_user_`).

**Синхронизация VIP:** опциональное автоматическое управление VIP (по умолчанию выкл.; нужен `channel:manage:vips` — при включении будет предложена повторная авторизация). Каждые N минут (по умолчанию 60, минимум 5) VIP выдаётся платным подписчикам, чей стаж достиг заданного числа месяцев (по умолчанию 3; 0 = все подписчики; подарочные подписки не учитываются, если не включено), и всем из вашего необязательного списка логинов / id. Стаж — максимум из `cumulative_months` EventSub, месяцев с момента первого наблюдения платной подписки аддоном и ручных поправок `логин=месяцы`. Опциональное снятие VIP у тех, кто не подходит ни под одно правило (по умолчанию выкл.) и настраиваемая пауза между вызовами Twitch (по умолчанию 1050 мс). Есть кнопка ручного запуска. Встроенного списка пользователей нет — всё настраивается в разделе **Синхронизация VIP**. Опциональные сообщения в чат при выдаче/снятии (`{login}`, `{months}`, `{min_months}`) и команда с информацией (по умолчанию `!vip`, пусто = выкл.; плейсхолдеры ответа `{months}`, `{users}`, `{interval}`, кулдаун 15 с).

**Награды за баллы канала:** настройка **Когда награда больше не нужна** задаёт действие при удалении триггера, выключении звука/хоткея или закрытии StreamKit / отключении аддона: ничего не делать (по умолчанию), пауза на Twitch, отключение на Twitch или удаление на Twitch. Пока StreamKit подключён, награды активных триггеров всегда принудительно включаются и снимаются с паузы (в том числе если их меняли вручную на Twitch, пока приложение было выключено). При генерации награды через триггер используется существующая награда с таким же названием, а её стоимость обновляется. Если награда уже выбрана, изменение поля стоимости с потерей фокуса (или кнопка **Обновить стоимость**) обновляет эту награду на Twitch по id — только для наград, созданных через StreamKit (Twitch разрешает менять стоимость только приложению-создателю). Награды из панели Twitch или другого приложения можно выбрать как триггер, но их стоимость нужно менять вне StreamKit. Поле стоимости синхронизируется с Twitch, пока вы его не редактируете. Отключённые или приостановленные награды помечаются в списке. Сохранение триггера награды без выбора или генерации награды блокируется. Опциональные эмодзи в начале названия при генерации (по умолчанию включено): звуки — 🔊, оверлеи — 📺, хоткей-интеграции — ⌨️, игровые интеграции — 🎮. Опциональный случайный цвет фона для каждой новой генерируемой награды (по умолчанию выкл.). Если награда, используемая в триггерах, была удалена на Twitch, аддон автоматически пересоздаёт её (или перепривязывает к существующей с тем же названием без смены стоимости) и обновляет привязки триггеров на новый id.

**Автоматизация:** опциональный авто-клип, когда в последних событиях есть запись с прикреплённым вызовом оверлея (по умолчанию выкл.): создаёт клип через Helix (`clips:edit`) с настраиваемой длиной (15–60 секунд, по умолчанию 30), с таймингом так, чтобы момент срабатывания был около 5-й секунды. Опциональная отправка ссылки на клип в чат после создания (по умолчанию вкл.; через аккаунт бота, если он подключён). Опциональный Helix shoutout при входящем рейде (по умолчанию выкл.; не команда чата `/shoutout`; нужен `moderator:manage:shoutouts`), с настраиваемым минимумом рейдеров (по умолчанию 10) и задержкой в секундах (по умолчанию 10). Опциональное автоснятие режима «только фолловеры» при входящем рейде (по умолчанию выкл.; нужен `moderator:manage:chat_settings`): если режим включён и рейд набирает минимум рейдеров (по умолчанию 10), он снимается на настраиваемое число минут (по умолчанию 10, диапазон 1–180), затем возвращается с прежней длительностью фоллова. Новый подходящий рейд, пока режим уже снят, продлевает окно. Опциональное сообщение в чат после снятия (по умолчанию вкл.; через аккаунт бота, если он подключён); текст можно редактировать, доступны переменные `{name}` (имя рейдера), `{login}` (логин рейдера), `{count}` (зрители в рейде) и `{minutes}` (на сколько минут снят режим).

**Клипы на сервере:** пока Twitch подключён (в эфире или нет), аддон каждые 2 минуты проверяет канал и хранит в серверном хранилище под ключом `clips` 200 последних клипов любых авторов (от новых к старым, по умолчанию вкл.). В каждой записи — поля клипа из Helix и `moment_at`: когда клипнутый момент был в эфире (для клипов со старой записи отличается от `created_at`); `null`, если Twitch уже не отдаёт запись или смещение в ней.

**Активность зрителей на сервере:** пока Twitch подключён, аддон каждые 30 секунд опрашивает список зрителей чата и хранит в серверном хранилище под ключом `viewers` заходы за последние 12 часов (от новых к старым, всегда включено; не более ~3 МБ). Запись — `{ uid, l, n, joined_at, left_at }` (`uid` — id пользователя Twitch, `l` — логин в нижнем регистре, `n` — отображаемое имя с регистром, как задал сам зритель); `left_at` равен `null`, пока зритель в чате. Зрители, уже находящиеся в чате при старте аддона, записываются как вошедшие в момент старта. Повторный заход того же зрителя — новая запись. Не зависит от настройки сообщений о входе/выходе в чат. Кто в чате прямо сейчас хранится под ключом `viewers_now`: `{ at, count, viewers: [{ uid, l, n }], truncated, stopped }`. Перезаписывается на каждом опросе, `at` (ISO 8601) — когда список получен от Twitch, `count` — реальное число зрителей, `truncated` равен `true`, если список обрезан по лимиту размера (около 1 МБ), `stopped` равен `true` после остановки наблюдения за чатом (тогда список пуст и не отражает реальный чат). Стример, подключённый к аддону аккаунт бота и распространённые чат-боты (Nightbot, StreamElements, Streamlabs, Moobot, Fossabot, WizeBot и подобные, определяются по логину) исключаются из обоих ключей и из сообщений о входе/выходе в чате.

**RPC для аддонов:** другие аддоны могут использовать OAuth и Helix API Twitch через `addons.request('twitch', …)` — `getScopes`, `addScopes`, `apiGet`, `apiPost`, `apiPut`, `apiPatch`, `apiDelete`, `getChannelId`, `sendChatMessage`. При нехватке scope откроется повторная авторизация в браузере, если пользователь уже входил ранее.

**Аккаунт бота:** опциональный второй вход в Twitch только для отправки сообщений в чат (`user:write:chat`). RPC `sendChatMessage` использует бота, если он настроен, иначе основную учётку. Dashboard `onChatSend` с `system: true` отправляет через бота, если он подключён; иначе (и для несистемных сообщений, включая поле ввода чата) — через основной аккаунт. Ссылки для авторизации обеих учёток можно скопировать в настройках.

**Резервный вход (второе устройство):** основную учётку и учётку бота можно авторизовать через отдельное резервное приложение Twitch. Twitch держит только одну сессию учётки на одно приложение, поэтому вход под той же учёткой на втором устройстве через основной вход разлогинивает первое устройство. Аддон запоминает, через какой вход (основной или резервный) получен каждый токен, и отправляет соответствующий `Client-ID` в Helix. Награды, созданные одним приложением, редактируются только через это же приложение.

**Установка:** Настройки → Аддоны → Установить из папки (или перетащите папку/zip в окно приложения).

### Для разработчиков

Аддон — **TypeScript worker**. Точка входа: `index.ts` (собирается в `index.js`).

**Локальная сборка**

```bash
npm install
npm run build
```

Установите содержимое `dist/` (или zip из релиза) через настройки StreamKit+.

**Зависимости**

- [`@rocketman-streamkit/types`](https://www.npmjs.com/package/@rocketman-streamkit/types) — типы sandbox API
- [Документация для разработчиков](https://github.com/RocketMan-StreamKit/types)

**Манифест**

| Поле | Значение |
| --- | --- |
| Тип | `platform.streaming` |
| Права | NETWORK_REQUEST, NETWORK_WEBSOCKET, WEB_END_POINTS, DASHBOARD_EVENTS, DASHBOARD_EVENTS_INCOMING, DASHBOARD_CHAT, STATUS, NOTIFY, TTS |

**API для других аддонов** (`depends_on: ["twitch"]` рекомендуется):

```ts
const { grantedScopes, requiredScopes } = await addons.request('twitch', 'getScopes');
await addons.request('twitch', 'addScopes', { scopes: ['clips:edit'] });
const clips = await addons.request('twitch', 'apiGet', {
  url: 'https://api.twitch.tv/helix/clips?broadcaster_id=123',
  scopes: ['clips:edit'],
});
await addons.request('twitch', 'sendChatMessage', { message: 'Привет!' });
```

Методы: `getScopes`, `addScopes`, `apiGet`, `apiPost`, `apiPut`, `apiPatch`, `apiDelete`, `getChannelId`, `sendChatMessage`.

**События аддона** (`addons.subscribe('twitch', …)`): жизненный цикл опросов и ставок (predictions) из Twitch EventSub.

| Событие | Когда | Основные поля |
| --- | --- | --- |
| `pollBegin` | Опрос создан / начат | `id`, `title`, `choices[]`, настройки голосования, `started_at`, `ends_at` |
| `pollProgress` | Обновление голосов | то же + `votes` / `bits_votes` / `channel_points_votes` у вариантов |
| `pollEnd` | Опрос завершён | то же + `status`, `ended_at` |
| `predictionBegin` | Ставка создана / начата | `id`, `title`, `outcomes[]`, `started_at`, `locks_at` |
| `predictionProgress` | Обновление ставок | то же + `users`, `channel_points`, `top_predictors` |
| `predictionLock` | Приём ставок закрыт | то же + `locked_at` |
| `predictionEnd` | Ставка разрешена / отменена | то же + `status`, `winning_outcome_id`, `ended_at` |

```ts
await addons.subscribe('twitch', 'pollBegin', ({ data }) => {
  console.log('Опрос начат:', data.title, data.choices);
});

await addons.subscribe('twitch', 'predictionEnd', ({ data }) => {
  console.log('Ставка завершена:', data.title, data.winning_outcome_id, data.status);
});
```

Нужны scope `channel:read:polls` и `channel:read:predictions` (уже запрашиваются этим аддоном). События уходят подписчикам даже если показ опросов в ленте чата выключен.

## Українська

### Для користувачів

Інтеграція з Twitch API для відображення інформації про стрім, чат, онлайну в рядку стану та багато іншого.

**Сповіщення в чаті:** налаштовувані події в рамці — рейди, shoutout, watch streak, застосування нагород, перші повідомлення глядачів і підписки (у тому ж стилі, що й анонси). Опціональне озвучування виділених повідомлень через TTS (за замовчуванням вимкнено; використовує рушій TTS із налаштувань StreamKit+). Повідомлення `/me` розбираються з CTCP ACTION; за увімкненого налаштування (за замовчуванням) текст показується кольором ніка автора (`_as_user_`).

**Синхронізація VIP:** опційне автоматичне керування VIP (за замовчуванням вимкнено; потрібен `channel:manage:vips` — під час увімкнення буде запропоновано повторну авторизацію). Кожні N хвилин (за замовчуванням 60, мінімум 5) VIP видається платним підписникам, чий стаж досяг заданої кількості місяців (за замовчуванням 3; 0 = усі підписники; подаровані підписки не враховуються, якщо не ввімкнено), і всім зі свого необов’язкового списку логінів / id. Стаж — максимум із `cumulative_months` EventSub, місяців із моменту першого спостереження платної підписки аддоном і ручних поправок `логін=місяці`. Опційне зняття VIP у тих, хто не підпадає під жодне правило (за замовчуванням вимкнено) і налаштовувана пауза між викликами Twitch (за замовчуванням 1050 мс). Є кнопка ручного запуску. Вбудованого списку користувачів немає — усе налаштовується в розділі **Синхронізація VIP**. Опційні повідомлення в чат при видачі/знятті (`{login}`, `{months}`, `{min_months}`) і команда з інформацією (за замовчуванням `!vip`, порожньо = вимк.; плейсхолдери відповіді `{months}`, `{users}`, `{interval}`, кулдаун 15 с).

**Нагороди за бали каналу:** налаштування **Коли нагорода більше не потрібна** задає дію при видаленні тригера, вимкненні звуку/хоткея або закритті StreamKit / вимкненні аддона: нічого не робити (за замовчуванням), пауза на Twitch, вимкнення на Twitch або видалення на Twitch. Поки StreamKit підключений, нагороди активних тригерів завжди примусово вмикаються і знімаються з паузи (зокрема якщо їх змінювали вручну на Twitch, поки програма була вимкнена). Під час генерації нагороди через тригер використовується існуюча нагорода з такою ж назвою, а її вартість оновлюється. Якщо нагороду вже вибрано, зміна поля вартості з втратою фокусу (або кнопка **Оновити вартість**) оновлює цю нагороду на Twitch за id — лише для нагород, створених через StreamKit (Twitch дозволяє змінювати вартість тільки застосунку-творцю). Нагороди з панелі Twitch або іншого застосунку можна вибрати як тригер, але їхню вартість потрібно змінювати поза StreamKit. Поле вартості синхронізується з Twitch, поки ви його не редагуєте. Вимкнені або призупинені нагороди позначаються в списку. Збереження тригера нагороди без вибору або генерації нагороди блокується. Опціональні емодзі на початку назви під час генерації (за замовчуванням увімкнено): звуки — 🔊, оверлеї — 📺, хоткей-інтеграції — ⌨️, ігрові інтеграції — 🎮. Опційний випадковий колір фону для кожної нової згенерованої нагороди (за замовчуванням вимкнено). Якщо нагороду, що використовується в тригерах, було видалено на Twitch, аддон автоматично перестворює її (або переприв’язує до існуючої з тією ж назвою без зміни вартості) і оновлює прив’язки тригерів на новий id.

**Автоматизація:** опційний авто-кліп, коли в останніх подіях є запис із прикріпленим викликом оверлею (за замовчуванням вимкнено): створює кліп через Helix (`clips:edit`) з налаштовуваною довжиною (15–60 секунд, за замовчуванням 30), з таймінгом так, щоб момент спрацювання був близько 5-ї секунди. Опційне надсилання посилання на кліп у чат після створення (за замовчуванням увімкнено; через акаунт бота, якщо він підключений). Опційний Helix shoutout під час вхідного рейду (за замовчуванням вимкнено; не команда чату `/shoutout`; потрібен `moderator:manage:shoutouts`), з налаштовуваним мінімумом рейдерів (за замовчуванням 10) і затримкою в секундах (за замовчуванням 10). Опційне автозняття режиму «лише фоловери» під час вхідного рейду (за замовчуванням вимкнено; потрібен `moderator:manage:chat_settings`): якщо режим увімкнено і рейд набирає мінімум рейдерів (за замовчуванням 10), його знімають на налаштовувану кількість хвилин (за замовчуванням 10, діапазон 1–180), потім повертають із попередньою тривалістю фолову. Новий відповідний рейд, поки режим уже знято, подовжує вікно. Опційне повідомлення в чат після зняття (за замовчуванням увімкнено; через акаунт бота, якщо він підключений); текст можна редагувати, доступні змінні `{name}` (ім’я рейдера), `{login}` (логін рейдера), `{count}` (глядачі в рейді) і `{minutes}` (на скільки хвилин знято режим).

**Кліпи на сервері:** поки Twitch підключено (в ефірі чи ні), аддон кожні 2 хвилини перевіряє канал і зберігає в серверному сховищі під ключем `clips` 200 останніх кліпів будь-яких авторів (від нових до старих, за замовчуванням увімкнено). У кожному записі — поля кліпу з Helix і `moment_at`: коли кліпнутий момент був в ефірі (для кліпів зі старого запису відрізняється від `created_at`); `null`, якщо Twitch уже не віддає запис або зміщення в ньому.

**Активність глядачів на сервері:** поки Twitch підключено, аддон кожні 30 секунд опитує список глядачів чату й зберігає в серверному сховищі під ключем `viewers` заходи за останні 12 годин (від нових до старих, завжди увімкнено; не більше ~3 МБ). Запис — `{ uid, l, n, joined_at, left_at }` (`uid` — id користувача Twitch, `l` — логін у нижньому регістрі, `n` — ім’я для відображення з регістром, як задав сам глядач); `left_at` дорівнює `null`, поки глядач у чаті. Глядачі, які вже перебувають у чаті під час старту аддона, записуються як такі, що зайшли в момент старту. Повторний захід того самого глядача — новий запис. Не залежить від налаштування повідомлень про вхід/вихід у чат. Хто в чаті просто зараз зберігається під ключем `viewers_now`: `{ at, count, viewers: [{ uid, l, n }], truncated, stopped }`. Перезаписується на кожному опитуванні, `at` (ISO 8601) — коли список отримано від Twitch, `count` — реальна кількість глядачів, `truncated` дорівнює `true`, якщо список обрізано за лімітом розміру (близько 1 МБ), `stopped` дорівнює `true` після зупинки спостереження за чатом (тоді список порожній і не відображає реальний чат). Стрімер, підключений до аддона акаунт бота та поширені чат-боти (Nightbot, StreamElements, Streamlabs, Moobot, Fossabot, WizeBot та подібні, визначаються за логіном) виключаються з обох ключів і з повідомлень про вхід/вихід у чаті.

**RPC для аддонів:** інші аддони можуть використовувати OAuth і Helix API Twitch через `addons.request('twitch', …)` — `getScopes`, `addScopes`, `apiGet`, `apiPost`, `apiPut`, `apiPatch`, `apiDelete`, `getChannelId`, `sendChatMessage`. Якщо scope не вистачає, відкриється повторна авторизація в браузері, якщо користувач уже входив раніше.

**Акаунт бота:** опціональний другий вхід у Twitch лише для надсилання повідомлень у чат (`user:write:chat`). RPC `sendChatMessage` використовує бота, якщо він налаштований, інакше основний акаунт. Dashboard `onChatSend` з `system: true` надсилає через бота, якщо він підключений; інакше (і для несистемних повідомлень, включно з полем вводу чату) — через основний акаунт. Посилання для авторизації обох акаунтів можна скопіювати в налаштуваннях.

**Резервний вхід (другий пристрій):** основний акаунт і акаунт бота можна авторизувати через окремий резервний застосунок Twitch. Twitch тримає лише одну сесію акаунта на один застосунок, тому вхід під тим самим акаунтом на другому пристрої через основний вхід розлогінює перший пристрій. Аддон запам'ятовує, через який вхід (основний чи резервний) отримано кожен токен, і надсилає відповідний `Client-ID` у Helix. Нагороди, створені одним застосунком, редагуються лише через цей самий застосунок.

**Встановлення:** Налаштування → Аддони → Встановити з папки (або перетягніть папку/zip у вікно програми).

**Маніфест**

| Поле | Значення |
| --- | --- |
| Тип | `platform.streaming` |
| Права | NETWORK_REQUEST, NETWORK_WEBSOCKET, WEB_END_POINTS, DASHBOARD_EVENTS, DASHBOARD_EVENTS_INCOMING, DASHBOARD_CHAT, STATUS, NOTIFY, TTS |

**API для інших аддонів** (`depends_on: ["twitch"]` рекомендовано):

```ts
const { grantedScopes, requiredScopes } = await addons.request('twitch', 'getScopes');
await addons.request('twitch', 'addScopes', { scopes: ['clips:edit'] });
const clips = await addons.request('twitch', 'apiGet', {
  url: 'https://api.twitch.tv/helix/clips?broadcaster_id=123',
  scopes: ['clips:edit'],
});
await addons.request('twitch', 'sendChatMessage', { message: 'Привіт!' });
```

Методи: `getScopes`, `addScopes`, `apiGet`, `apiPost`, `apiPut`, `apiPatch`, `apiDelete`, `getChannelId`, `sendChatMessage`.

**Події аддона** (`addons.subscribe('twitch', …)`): життєвий цикл опитувань і ставок (predictions) з Twitch EventSub.

| Подія | Коли | Основні поля |
| --- | --- | --- |
| `pollBegin` | Опитування створено / почато | `id`, `title`, `choices[]`, налаштування голосування, `started_at`, `ends_at` |
| `pollProgress` | Оновлення голосів | те саме + `votes` / `bits_votes` / `channel_points_votes` у варіантів |
| `pollEnd` | Опитування завершено | те саме + `status`, `ended_at` |
| `predictionBegin` | Ставку створено / почато | `id`, `title`, `outcomes[]`, `started_at`, `locks_at` |
| `predictionProgress` | Оновлення ставок | те саме + `users`, `channel_points`, `top_predictors` |
| `predictionLock` | Прийом ставок закрито | те саме + `locked_at` |
| `predictionEnd` | Ставку вирішено / скасовано | те саме + `status`, `winning_outcome_id`, `ended_at` |

```ts
await addons.subscribe('twitch', 'pollBegin', ({ data }) => {
  console.log('Опитування почато:', data.title, data.choices);
});

await addons.subscribe('twitch', 'predictionEnd', ({ data }) => {
  console.log('Ставку завершено:', data.title, data.winning_outcome_id, data.status);
});
```

Потрібні scope `channel:read:polls` і `channel:read:predictions` (вже запитуються цим аддоном). Події надсилаються підписникам навіть якщо показ опитувань у стрічці чату вимкнено.

