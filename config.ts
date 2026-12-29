import { TwitchApi } from './api';
import { parseAuthClient, type TwitchAuthClient } from './constants';
import { patchParams } from './params';
import {
  FOLLOW_MODE_NOTIFY_TEXT_PLACEHOLDER,
  restoreFollowModeIfLifted,
} from './auto-follow-mode';
import {
  buildTwitchAuthorizationUrl,
  buildTwitchBotAuthorizationUrl,
  getMissingScopes,
  getRequiredScopes,
  loadPersistedScopeRequests,
  requestReauthorizationIfNeeded,
  setGrantedScopes,
  setHadAuthorization,
} from './scopes';
import { STATUS_REASONS } from './status-reason';
import { startTwitchTracking, stopTwitchTracking } from './tracking';
import {
  listManagedRewardsForSettings,
  type ManagedRewardListItem,
} from './reward-lifecycle';

/** True after a failed authorization, so the follow-up config regeneration keeps the error reason. */
let keepAuthErrorStatus = false;

/**
 * Clears stored Twitch tokens and stops tracking after restoring chat settings.
 * @example
 * await clearTwitchAuth();
 */
const clearTwitchAuth = async () => {
  await restoreFollowModeIfLifted();
  stopTwitchTracking({ keepStatus: true });
  status.Update({ current: 'error', message: STATUS_REASONS.authInvalid });
  keepAuthErrorStatus = true;
  await patchParams({ access_token: '', auth_client: 'main' });
  TwitchApi.accessToken = null;
  TwitchApi.authClient = 'main';
  RegenerateConfig();
};

/**
 * Builds localized logout button labels with the authorized Twitch login in parentheses.
 * @param login Twitch account login (username).
 * @example
 * formatLogoutLabel('streamer_name');
 * // { en: 'Logout (streamer_name)', ru: 'Выйти (streamer_name)', ... }
 */
const formatLogoutLabel = (login: string) => ({
  en: `Logout (${login})`,
  ru: `Выйти (${login})`,
  uk: `Вийти (${login})`,
});

/**
 * Builds localized bot disconnect button labels with the authorized Twitch login in parentheses.
 */
const formatBotDisconnectLabel = (login: string) => ({
  en: `Disconnect bot account (${login})`,
  ru: `Отключить аккаунт бота (${login})`,
  uk: `Відключити акаунт бота (${login})`,
});

/**
 * Localized explanation of the reserve (second device) login, shown in both account spoilers.
 */
const RESERVE_LOGIN_DESCRIPTION = {
  en: 'Use the reserve login on a second device (for example a second PC for the stream). Twitch keeps only one session per account for one application, so logging in with the same account on two devices through the main login signs out the first device. The reserve login uses a separate Twitch application, so both devices stay logged in. Rewards created by one application can only be edited through that same application.',
  ru: 'Резервный вход нужен для второго устройства (например, второго ПК для стрима). Twitch хранит только одну сессию учётки для одного приложения, поэтому вход под той же учёткой на двух устройствах через основной вход разлогинивает первое устройство. Резервный вход использует отдельное приложение Twitch, и оба устройства остаются авторизованными. Награды, созданные одним приложением, редактируются только через это же приложение.',
  uk: 'Резервний вхід потрібен для другого пристрою (наприклад, другого ПК для стріму). Twitch зберігає лише одну сесію акаунта для одного застосунку, тому вхід під тим самим акаунтом на двох пристроях через основний вхід розлогінює перший пристрій. Резервний вхід використовує окремий застосунок Twitch, і обидва пристрої залишаються авторизованими. Нагороди, створені одним застосунком, редагуються лише через цей самий застосунок.',
};

/**
 * Builds the info block explaining what the reserve (second device) login is for.
 * @param key Schema key of the info field.
 * @example
 * reserveLoginInfoField('reserve_login_info');
 */
const reserveLoginInfoField = (key: string): AddonConfigSchema[number] => ({
  key,
  type: 'info',
  editor: {
    label: {
      en: 'Reserve login (second device)',
      ru: 'Резервный вход (второе устройство)',
      uk: 'Резервний вхід (другий пристрій)',
    },
    description: RESERVE_LOGIN_DESCRIPTION,
    infoBorder: 'yellow',
  },
});

/**
 * Builds the localized info line that tells which login variant the current token used.
 * @param client Auth client the stored token was issued for.
 * @example
 * formatAuthClientLabel('reserve');
 * // { en: 'Logged in via reserve login (second device)', ... }
 */
const formatAuthClientLabel = (client: TwitchAuthClient) =>
  client === 'reserve'
    ? {
        en: 'Logged in via reserve login (second device)',
        ru: 'Вход выполнен через резервный вход (второе устройство)',
        uk: 'Вхід виконано через резервний вхід (другий пристрій)',
      }
    : {
        en: 'Logged in via main login',
        ru: 'Вход выполнен через основной вход',
        uk: 'Вхід виконано через основний вхід',
      };

/**
 * Builds the info field showing which login variant is active for an account.
 * @param key Schema key of the info field.
 * @param client Auth client the stored token was issued for.
 * @example
 * authClientInfoField('auth_client_info', 'main');
 */
const authClientInfoField = (
  key: string,
  client: TwitchAuthClient
): AddonConfigSchema[number] => ({
  key,
  type: 'info',
  // `info` fields must have `editor.description` (host schema validation).
  editor: {
    label: {
      en: 'Login variant',
      ru: 'Вариант входа',
      uk: 'Варіант входу',
    },
    description: formatAuthClientLabel(client),
    infoBorder: client === 'reserve' ? 'yellow' : 'blue',
  },
});

/**
 * Strips `editor` from one field and recursively from nested `spoiler` / `page` items.
 * @param field Schema field that should stay in storage but remain hidden in the UI.
 * @example
 * withoutEditor({
 *   key: 'chat',
 *   type: 'page',
 *   editor: { label: { en: 'Chat' } },
 *   items: [{ key: 'show_polls', type: 'boolean', editor: { label: { en: 'Polls' } } }],
 * });
 */
const withoutEditor = (field: AddonConfigField): AddonConfigField => {
  const next: AddonConfigField = { ...field, editor: undefined };
  if (
    (field.type === 'spoiler' || field.type === 'page') &&
    Array.isArray(field.items)
  ) {
    next.items = withoutEditors(field.items as AddonConfigSchema);
  }
  return next;
};

/**
 * Returns schema fields without `editor` blocks so values persist but stay hidden in the UI.
 * Recurses into nested `spoiler` / `page` containers.
 * @param fields Addon config fields that should remain in storage when not shown in settings.
 * @example
 * withoutEditors([{ key: 'debug', type: 'boolean', editor: { label: { en: 'Debug' } } }]);
 */
const withoutEditors = (fields: AddonConfigSchema): AddonConfigSchema =>
  fields.flatMap((entry): AddonConfigSchema => {
    if (Array.isArray(entry)) {
      const row = entry.filter(field => field.type !== 'info');
      return row.length ? [row.map(withoutEditor)] : [];
    }
    // `info` stores nothing and is invalid without `editor`, so drop it.
    return entry.type === 'info' ? [] : [withoutEditor(entry)];
  });

/**
 * Builds localized auth URL field labels for copy-paste OAuth links.
 */
const authUrlField = (
  key: string,
  labels: { en: string; ru: string; uk: string }
): AddonConfigSchema[number] => ({
  key,
  type: 'text',
  default: '',
  editor: {
    label: labels,
    description: {
      en: 'Copy this link and open it in a browser to authorize',
      ru: 'Скопируйте ссылку и откройте в браузере для авторизации',
      uk: 'Скопіюйте посилання та відкрийте в браузері для авторизації',
    },
  },
});

/**
 * Formats one managed reward line for the settings info block.
 * @param item Reward shown in the automatically-managed list.
 * @example
 * formatManagedRewardLine({ id: 'a', title: 'Hydrate', cost: 100, active: true });
 */
const formatManagedRewardLine = (item: ManagedRewardListItem) => {
  const cost =
    typeof item.cost === 'number' && Number.isFinite(item.cost)
      ? ` (${item.cost})`
      : '';
  return `• ${item.title}${cost}`;
};

/**
 * Builds the info-block body listing rewards this addon currently manages.
 * @param items Sorted managed rewards (empty when none are bound).
 * @example
 * formatManagedRewardsDescription([]);
 */
const formatManagedRewardsDescription = (
  items: ManagedRewardListItem[]
): AddonLocalizedString => {
  if (!items.length) {
    return {
      en: 'None yet. Bind a reward in an overlay, sound, hotkey, timer, or game trigger.',
      ru: 'Пока пусто. Привяжите награду в триггере оверлея, звука, хоткея, таймера или игры.',
      uk: 'Поки порожньо. Прив’яжіть нагороду в тригері оверлею, звуку, хоткея, таймера або гри.',
    };
  }

  const list = items.map(formatManagedRewardLine).join('\n');
  return {
    en: `Channel point rewards currently bound to StreamKit triggers. They stay available while a trigger is active; the policy above runs when they are no longer needed.\n\n${list}`,
    ru: `Награды за баллы канала, привязанные к триггерам StreamKit. Пока триггер активен, они доступны; когда награда больше не нужна, применяется политика выше.\n\n${list}`,
    uk: `Нагороди за бали каналу, прив’язані до тригерів StreamKit. Поки тригер активний, вони доступні; коли нагорода більше не потрібна, застосовується політика вище.\n\n${list}`,
  };
};

/**
 * Builds addon settings schema fields for the current auth state.
 * @param access_token Stored main OAuth access token, if any.
 * @param login Authorized main Twitch login shown on the logout button.
 * @param bot_access_token Stored bot OAuth access token, if any.
 * @param botLogin Authorized bot Twitch login shown on the bot logout button.
 * @param managedRewards Channel-point rewards currently bound as triggers.
 */
const buildConfigFields = (
  access_token: string,
  login?: string,
  bot_access_token?: string,
  botLogin?: string,
  managedRewards: ManagedRewardListItem[] = []
): AddonConfigSchema => {
  const chatEventFields: AddonConfigSchema = [
    {
      key: 'show_moderator_actions',
      type: 'boolean',
      default: true,
      editor: {
        label: {
          en: 'Show moderator actions',
          ru: 'Отображать действия модератора',
          uk: 'Відображати дії модератора',
        },
        description: {
          en: 'Show timeouts, bans, and other moderator actions in the chat feed',
          ru: 'Показывать таймауты, баны и другие действия модераторов в ленте чата',
          uk: 'Показувати таймаути, бани та інші дії модераторів у стрічці чату',
        },
      },
    },
    {
      key: 'show_join_leave',
      type: 'boolean',
      default: false,
      editor: {
        label: {
          en: 'Show join/leave events',
          ru: 'Отображать вход/выход из чата',
          uk: 'Відображати вхід/вихід з чату',
        },
        description: {
          en: 'Notify when viewers join or leave the chat (can be noisy on large streams)',
          ru: 'Уведомлять о входе и выходе зрителей из чата (на больших стримах может быть шумно)',
          uk: 'Сповіщати про вхід і вихід глядачів з чату (на великих стрімах може бути шумно)',
        },
      },
    },
    {
      key: 'show_polls',
      type: 'boolean',
      default: true,
      editor: {
        label: {
          en: 'Show polls',
          ru: 'Отображать опросы',
          uk: 'Відображати опитування',
        },
        description: {
          en: 'Show channel poll start and end events in the chat feed',
          ru: 'Показывать в ленте чата начало и завершение опросов канала',
          uk: 'Показувати у стрічці чату початок і завершення опитувань каналу',
        },
      },
    },
    {
      key: 'show_chat_raid',
      type: 'boolean',
      default: false,
      editor: {
        label: {
          en: 'Show channel raids in chat',
          ru: 'Отображать рейды канала в чате',
          uk: 'Відображати рейди каналу в чаті',
        },
        description: {
          en: 'Show incoming raid notifications in the chat feed',
          ru: 'Показывать уведомления о входящих рейдах в ленте чата',
          uk: 'Показувати сповіщення про вхідні рейди у стрічці чату',
        },
      },
    },
    {
      key: 'chat_raid_min_viewers',
      type: 'number',
      default: 1,
      editor: {
        label: {
          en: 'Minimum raiders for raid notification',
          ru: 'Минимум рейдеров для оповещения о рейде',
          uk: 'Мінімум рейдерів для сповіщення про рейд',
        },
        description: {
          en: 'Raid is shown in chat only if it brings at least this many viewers',
          ru: 'Рейд показывается в чате только если пришло не меньше указанного числа зрителей',
          uk: 'Рейд показується в чаті лише якщо прийшло не менше вказаної кількості глядачів',
        },
      },
    },
    {
      key: 'show_shoutout',
      type: 'boolean',
      default: false,
      editor: {
        label: {
          en: 'Show shoutouts in chat',
          ru: 'Отображать shoutout в чате',
          uk: 'Відображати shoutout у чаті',
        },
        description: {
          en: 'Show Twitch shoutout events in the chat feed when a channel is shouted out',
          ru: 'Показывать в ленте чата события Twitch shoutout, когда каналу делают shoutout',
          uk: 'Показувати у стрічці чату події Twitch shoutout, коли каналу роблять shoutout',
        },
      },
    },
    {
      key: 'show_watch_streak',
      type: 'boolean',
      default: true,
      editor: {
        label: {
          en: 'Show watch streaks in chat',
          ru: 'Отображать watch streak в чате',
          uk: 'Відображати watch streak у чаті',
        },
        description: {
          en: 'Show when a viewer reaches a watch streak milestone in the chat feed',
          ru: 'Показывать в ленте чата, когда зритель достигает вехи watch streak',
          uk: 'Показувати у стрічці чату, коли глядач досягає віхи watch streak',
        },
      },
    },
    {
      key: 'watch_streak_min_count',
      type: 'number',
      default: 3,
      editor: {
        label: {
          en: 'Minimum watch streak for notification',
          ru: 'Минимальный streak для оповещения',
          uk: 'Мінімальний streak для сповіщення',
        },
        description: {
          en: 'Watch streak is shown only if the streak count is at least this value',
          ru: 'Watch streak показывается только если длина streak не меньше этого значения',
          uk: 'Watch streak показується лише якщо довжина streak не менша за це значення',
        },
      },
    },
    {
      key: 'show_reward_redemption',
      type: 'boolean',
      default: true,
      editor: {
        label: {
          en: 'Show reward redemptions in chat',
          ru: 'Отображать применение наград в чате',
          uk: 'Відображати застосування нагород у чаті',
        },
        description: {
          en: 'Show channel point reward redemptions in the chat feed',
          ru: 'Показывать в ленте чата активации наград за баллы канала',
          uk: 'Показувати у стрічці чату активації нагород за бали каналу',
        },
      },
    },
    {
      key: 'show_first_user_message',
      type: 'boolean',
      default: true,
      editor: {
        label: {
          en: 'Show first user messages in chat',
          ru: 'Отображать первые сообщения зрителей в чате',
          uk: 'Відображати перші повідомлення глядачів у чаті',
        },
        description: {
          en: "Highlight a viewer's first chat message on the channel",
          ru: 'Выделять первое сообщение зрителя в чате канала',
          uk: 'Виділяти перше повідомлення глядача в чаті каналу',
        },
      },
    },
    {
      key: 'show_chat_subscriptions',
      type: 'boolean',
      default: true,
      editor: {
        label: {
          en: 'Show subscriptions in chat',
          ru: 'Отображать подписки в чате',
          uk: 'Відображати підписки в чаті',
        },
        description: {
          en: 'Show new subscriptions, resubs, and gift subs in the chat feed',
          ru: 'Показывать в ленте чата новые подписки, продления и подарочные подписки',
          uk: 'Показувати у стрічці чату нові підписки, продовження та подарункові підписки',
        },
      },
    },
    {
      key: 'colorize_me_messages',
      type: 'boolean',
      default: true,
      editor: {
        label: {
          en: 'Color /me messages with nickname color',
          ru: 'Окрашивать сообщения /me цветом ника',
          uk: 'Забарвлювати повідомлення /me кольором ніка',
        },
        description: {
          en: 'When a viewer uses /me, show the message text in their nickname color',
          ru: 'Когда зритель использует /me, текст сообщения показывается цветом его ника',
          uk: 'Коли глядач використовує /me, текст повідомлення показується кольором його ніка',
        },
      },
    },
    {
      key: 'speak_highlighted_messages',
      type: 'boolean',
      default: false,
      editor: {
        label: {
          en: 'Speak highlighted messages via TTS',
          ru: 'Озвучивать выделенные сообщения через TTS',
          uk: 'Озвучувати виділені повідомлення через TTS',
        },
        description: {
          en: 'Uses the TTS engine configured in StreamKit+ settings',
          ru: 'Использует движок TTS из настроек StreamKit+',
          uk: 'Використовує рушій TTS із налаштувань StreamKit+',
        },
      },
    },
  ];

  const rewardFields: AddonConfigSchema = [
    {
      key: 'reward_lifecycle',
      type: 'select',
      default: 'none',
      options: [
        {
          value: 'none',
          label: {
            en: 'Do nothing',
            ru: 'Ничего не делать',
            uk: 'Нічого не робити',
          },
        },
        {
          value: 'pause',
          label: {
            en: 'Pause on Twitch',
            ru: 'Ставить на паузу на Twitch',
            uk: 'Ставити на паузу на Twitch',
          },
        },
        {
          value: 'disable',
          label: {
            en: 'Disable on Twitch',
            ru: 'Отключать на Twitch',
            uk: 'Вимикати на Twitch',
          },
        },
        {
          value: 'delete',
          label: {
            en: 'Delete on Twitch',
            ru: 'Удалять на Twitch',
            uk: 'Видаляти на Twitch',
          },
        },
      ],
      editor: {
        label: {
          en: 'When a reward is no longer needed',
          ru: 'Когда награда больше не нужна',
          uk: 'Коли нагорода більше не потрібна',
        },
        description: {
          en: 'Applies when you remove a trigger, disable an overlay, sound, hotkey, or game integration, or close StreamKit / disable this addon.',
          ru: 'Срабатывает при удалении триггера, выключении оверлея, звука, хоткея или игровой интеграции, либо при закрытии StreamKit / отключении аддона.',
          uk: 'Спрацьовує при видаленні тригера, вимкненні оверлею, звуку, хоткея або ігрової інтеграції, або при закритті StreamKit / вимкненні аддона.',
        },
      },
    },
    {
      key: 'auto_start_rewards',
      type: 'boolean',
      default: true,
      editor: {
        label: {
          en: 'Automatically start rewards',
          ru: 'Автоматически запускать награды',
          uk: 'Автоматично запускати нагороди',
        },
        description: {
          en: 'When rewards used by active triggers are disabled or paused on Twitch, the addon enables them and takes them off pause. Turn this off if you do not want the addon to bring rewards online by itself.',
          ru: 'Если награды активных триггеров отключены или стоят на паузе на Twitch, аддон сам включает их и снимает с паузы. Выключите, если аддон не должен поднимать награды самостоятельно.',
          uk: 'Якщо нагороди активних тригерів вимкнені або стоять на паузі на Twitch, аддон сам вмикає їх і знімає з паузи. Вимкніть, якщо аддон не повинен піднімати нагороди самостійно.',
        },
      },
    },
    {
      key: 'managed_rewards_info',
      type: 'info',
      editor: {
        label: {
          en: 'Automatically managed rewards',
          ru: 'Награды под автоматическим управлением',
          uk: 'Нагороди під автоматичним керуванням',
        },
        description: formatManagedRewardsDescription(managedRewards),
        infoBorder: 'blue',
      },
    },
    {
      key: 'delete_unused_rewards',
      type: 'boolean',
      default: false,
    },
    {
      key: 'add_reward_emoji',
      type: 'boolean',
      default: true,
      editor: {
        label: {
          en: 'Add emoji to reward titles',
          ru: 'Добавлять эмодзи к названию награды',
          uk: 'Додавати емодзі до назви нагороди',
        },
        description: {
          en: 'When enabled, a prefix emoji is added to generated reward titles: sounds — 🔊, overlays — 📺, hotkey integrations — ⌨️, game integrations — 🎮',
          ru: 'Когда включено, в начале названия награды при генерации добавляется эмодзи: для звуков — 🔊, оверлеев — 📺, хоткей-интеграций — ⌨️, игровых интеграций — 🎮',
          uk: 'Коли увімкнено, на початку назви нагороди під час генерації додається емодзі: для звуків — 🔊, оверлеїв — 📺, хоткей-інтеграцій — ⌨️, ігрових інтеграцій — 🎮',
        },
      },
    },
    {
      key: 'random_reward_color',
      type: 'boolean',
      default: false,
      editor: {
        label: {
          en: 'Random color for each reward',
          ru: 'Случайный цвет для каждой награды',
          uk: 'Випадковий колір для кожної нагороди',
        },
        description: {
          en: 'When enabled, each newly generated channel-point reward gets a random background color on Twitch',
          ru: 'Когда включено, при генерации каждой новой награды за баллы канала задаётся случайный цвет фона на Twitch',
          uk: 'Коли увімкнено, під час генерації кожної нової нагороди за бали каналу задається випадковий колір фону на Twitch',
        },
      },
    },
  ];

  const clipAutomationFields: AddonConfigSchema = [
    {
      key: 'auto_clip_on_overlay',
      type: 'boolean',
      default: false,
      editor: {
        label: {
          en: 'Auto-create clip on overlay trigger',
          ru: 'Автоматически создавать клип при вызове оверлея',
          uk: 'Автоматично створювати кліп при виклику оверлею',
        },
        description: {
          en: 'When an event that shows an overlay appears, a clip is created automatically',
          ru: 'При появлении события с отображением оверлея автоматически создаётся клип',
          uk: 'При появі події з показом оверлею автоматично створюється кліп',
        },
      },
    },
    {
      key: 'auto_clip_duration_seconds',
      type: 'number',
      default: 30,
      editor: {
        validation: {
          min: 15,
          max: 60,
        },
        label: {
          en: 'Clip length (seconds)',
          ru: 'Длина клипа (секунды)',
          uk: 'Довжина кліпу (секунди)',
        },
        description: {
          en: 'Clip duration sent to Twitch Create Clip (15–60). Default is 30',
          ru: 'Длительность клипа для Twitch Create Clip (15–60). По умолчанию 30',
          uk: 'Тривалість кліпу для Twitch Create Clip (15–60). За замовчуванням 30',
        },
      },
    },
    {
      key: 'auto_clip_post_chat',
      type: 'boolean',
      default: true,
      editor: {
        label: {
          en: 'Post auto-created clip link to chat',
          ru: 'Отправлять ссылку на авто-клип в чат',
          uk: 'Надсилати посилання на авто-кліп у чат',
        },
        description: {
          en: 'After an auto-created clip is ready, send its URL to Twitch chat (uses the bot account when connected)',
          ru: 'После готовности автоматически созданного клипа отправляет его URL в чат Twitch (через аккаунт бота, если он подключён)',
          uk: 'Після готовності автоматично створеного кліпу надсилає його URL у чат Twitch (через акаунт бота, якщо він підключений)',
        },
      },
    },
  ];

  const clipSharingField: AddonConfigField = {
    key: 'share_clips',
    type: 'boolean',
    default: true,
    editor: {
      label: {
        en: 'Save clip information on the StreamKit+ server',
        ru: 'Сохранять информацию о клипах на сервере StreamKit+',
        uk: 'Зберігати інформацію про кліпи на сервері StreamKit+',
      },
      description: {
        en: 'Keeps data about the 200 newest clips of your channel on the server so that other RocketMan products can show them',
        ru: 'Хранит на сервере данные о 200 последних клипах вашего канала, чтобы другие продукты RocketMan могли их показывать',
        uk: 'Зберігає на сервері дані про 200 останніх кліпів вашого каналу, щоб інші продукти RocketMan могли їх показувати',
      },
    },
  };

  const raidShoutoutFields: AddonConfigSchema = [
    {
      key: 'auto_shoutout_on_raid',
      type: 'boolean',
      default: false,
      editor: {
        label: {
          en: 'Send shoutout on raid',
          ru: 'Отправлять shoutout при рейде',
          uk: 'Надсилати shoutout під час рейду',
        },
        description: {
          en: 'Sends a /shoutout mentioning the raiding channel',
          ru: 'Отправляет /shoutout с упоминанием канала-рейдера',
          uk: 'Надсилає /shoutout зі згадкою каналу-рейдера',
        },
      },
    },
    {
      key: 'auto_shoutout_min_viewers',
      type: 'number',
      default: 10,
      editor: {
        label: {
          en: 'Minimum raiders for auto-shoutout',
          ru: 'Минимум рейдеров для авто-shoutout',
          uk: 'Мінімум рейдерів для авто-shoutout',
        },
        description: {
          en: 'Auto-shoutout runs only when the raid brings at least this many viewers',
          ru: 'Авто-shoutout срабатывает только если в рейде не меньше указанного числа зрителей',
          uk: 'Авто-shoutout спрацьовує лише якщо в рейді не менше вказаної кількості глядачів',
        },
      },
    },
    {
      key: 'auto_shoutout_delay_seconds',
      type: 'number',
      default: 10,
      editor: {
        label: {
          en: 'Delay before auto-shoutout (seconds)',
          ru: 'Задержка перед авто-shoutout (секунды)',
          uk: 'Затримка перед авто-shoutout (секунди)',
        },
        description: {
          en: 'How long to wait after the raid notification before calling the shoutout API',
          ru: 'Сколько секунд ждать после оповещения о рейде перед вызовом API shoutout',
          uk: 'Скільки секунд чекати після сповіщення про рейд перед викликом API shoutout',
        },
      },
    },
  ];

  const followModeRaidFields: AddonConfigSchema = [
    {
      key: 'auto_lift_follow_mode',
      type: 'boolean',
      default: false,
      editor: {
        label: {
          en: 'Disable followers-only mode on raid',
          ru: 'Снимать режим фолловеров при рейде',
          uk: 'Знімати режим фоловерів під час рейду',
        },
        description: {
          en: 'If followers-only chat is on when a raid arrives, it is turned off for a while so raiders can write. Requires moderator:manage:chat_settings (re-authorize if you logged in before this feature).',
          ru: 'Если при входящем рейде включён чат только для фолловеров, он временно снимается, чтобы рейдеры могли писать. Нужен scope moderator:manage:chat_settings (повторно авторизуйтесь, если входили до этой функции).',
          uk: 'Якщо під час вхідного рейду увімкнено чат лише для фоловерів, його тимчасово знімають, щоб рейдери могли писати. Потрібен scope moderator:manage:chat_settings (повторно авторизуйтесь, якщо входили до цієї функції).',
        },
      },
    },
    {
      key: 'auto_lift_follow_mode_min_viewers',
      type: 'number',
      default: 10,
      visibleWhen: { key: 'auto_lift_follow_mode', equals: true },
      editor: {
        validation: {
          min: 1,
        },
        label: {
          en: 'Minimum raiders to lift followers-only mode',
          ru: 'Минимум рейдеров для снятия режима фолловеров',
          uk: 'Мінімум рейдерів для зняття режиму фоловерів',
        },
        description: {
          en: 'Followers-only mode is lifted only when the raid brings at least this many viewers',
          ru: 'Режим фолловеров снимается только если в рейде не меньше указанного числа зрителей',
          uk: 'Режим фоловерів знімається лише якщо в рейді не менше вказаної кількості глядачів',
        },
      },
    },
    {
      key: 'auto_lift_follow_mode_minutes',
      type: 'number',
      default: 10,
      visibleWhen: { key: 'auto_lift_follow_mode', equals: true },
      editor: {
        validation: {
          min: 1,
          max: 180,
        },
        label: {
          en: 'Minutes to keep followers-only mode off',
          ru: 'На сколько минут снимать режим фолловеров',
          uk: 'На скільки хвилин знімати режим фоловерів',
        },
        description: {
          en: 'After this time, followers-only mode is restored with the previous follow duration. Another qualifying raid extends the window. Range: 1–180',
          ru: 'По истечении этого времени режим фолловеров возвращается с прежней длительностью фоллова. Новый подходящий рейд продлевает окно. Диапазон: 1–180',
          uk: 'Після цього часу режим фоловерів повертається з попередньою тривалістю фолову. Новий відповідний рейд подовжує вікно. Діапазон: 1–180',
        },
      },
    },
    {
      key: 'auto_lift_follow_mode_notify',
      type: 'boolean',
      default: true,
      visibleWhen: { key: 'auto_lift_follow_mode', equals: true },
      editor: {
        label: {
          en: 'Send a chat message when followers-only mode is lifted',
          ru: 'Отправлять сообщение в чат при снятии режима фолловеров',
          uk: 'Надсилати повідомлення в чат при знятті режиму фоловерів',
        },
        description: {
          en: 'Uses the bot account when connected, otherwise the main account',
          ru: 'Отправляется через аккаунт бота, если он подключён, иначе через основной',
          uk: 'Надсилається через акаунт бота, якщо він підключений, інакше через основний',
        },
      },
    },
    {
      key: 'auto_lift_follow_mode_message',
      type: 'textarea',
      default: '',
      visibleWhen: { key: 'auto_lift_follow_mode', equals: true },
      editor: {
        label: {
          en: 'Chat message text',
          ru: 'Текст сообщения в чат',
          uk: 'Текст повідомлення в чат',
        },
        description: {
          en: 'Placeholders: {name} — raider display name, {login} — raider username, {count} — viewers in the raid, {minutes} — how long followers-only mode stays off. Leave empty to use the default text for the current app language.',
          ru: 'Плейсхолдеры: {name} — отображаемое имя рейдера, {login} — логин рейдера, {count} — зрители в рейде, {minutes} — на сколько минут снят режим фолловеров. Пустое поле — текст по умолчанию на языке приложения.',
          uk: 'Плейсхолдери: {name} — відображуване ім’я рейдера, {login} — логін рейдера, {count} — глядачі в рейді, {minutes} — на скільки хвилин знято режим фоловерів. Порожнє поле — текст за замовчуванням мовою програми.',
        },
        placeholder: FOLLOW_MODE_NOTIFY_TEXT_PLACEHOLDER,
      },
    },
  ];

  const chatSettingsPage: AddonConfigField = {
    key: 'chat_settings',
    type: 'page',
    editor: {
      label: {
        en: 'Chat settings',
        ru: 'Настройки чата',
        uk: 'Налаштування чату',
      },
      description: {
        en: 'Chat event display and highlighted-message TTS',
        ru: 'Отображение событий чата и TTS выделенных сообщений',
        uk: 'Відображення подій чату та TTS виділених повідомлень',
      },
    },
    items: [...chatEventFields],
  };

  const rewardSettings: AddonConfigField = {
    key: 'channel_point_rewards',
    type: 'spoiler',
    editor: {
      label: {
        en: 'Channel point rewards',
        ru: 'Награды за баллы канала',
        uk: 'Нагороди за бали каналу',
      },
      description: {
        en: 'Lifecycle policy and options applied when generating rewards',
        ru: 'Политика жизненного цикла и опции при генерации наград',
        uk: 'Політика життєвого циклу та опції під час генерації нагород',
      },
    },
    items: rewardFields,
  };

  const automationSettingsPage: AddonConfigField = {
    key: 'automation_settings',
    type: 'page',
    editor: {
      label: {
        en: 'Automation',
        ru: 'Автоматизация',
        uk: 'Автоматизація',
      },
      description: {
        en: 'Auto clips, raid shoutouts, and lifting followers-only chat on raids',
        ru: 'Авто-клипы, shoutout при рейде и снятие режима фолловеров при рейде',
        uk: 'Авто-кліпи, shoutout під час рейду та зняття режиму фоловерів під час рейду',
      },
    },
    items: [
      {
        key: 'auto_clips',
        type: 'spoiler',
        editor: {
          label: {
            en: 'Auto clips',
            ru: 'Авто-клипы',
            uk: 'Авто-кліпи',
          },
          description: {
            en: 'Create and optionally share clips when overlays fire from latest events',
            ru: 'Создание и опциональная публикация клипов при срабатывании оверлеев из последних событий',
            uk: 'Створення та опційна публікація кліпів при спрацюванні оверлеїв з останніх подій',
          },
        },
        items: clipAutomationFields,
      },
      clipSharingField,
      {
        key: 'auto_raid_shoutout',
        type: 'spoiler',
        editor: {
          label: {
            en: 'Raid shoutout',
            ru: 'Shoutout при рейде',
            uk: 'Shoutout під час рейду',
          },
          description: {
            en: 'Automatically shout out raiding channels via the Twitch API',
            ru: 'Автоматический shoutout каналам-рейдерам через API Twitch',
            uk: 'Автоматичний shoutout каналам-рейдерам через API Twitch',
          },
        },
        items: raidShoutoutFields,
      },
      {
        key: 'auto_raid_follow_mode',
        type: 'spoiler',
        editor: {
          label: {
            en: 'Followers-only mode on raid',
            ru: 'Режим фолловеров при рейде',
            uk: 'Режим фоловерів під час рейду',
          },
          description: {
            en: 'Temporarily disable followers-only chat when someone raids the channel',
            ru: 'Временно снимать чат только для фолловеров, когда канал рейдят',
            uk: 'Тимчасово знімати чат лише для фоловерів, коли канал рейдять',
          },
        },
        items: followModeRaidFields,
      },
    ],
  };

  const vipSyncFields: AddonConfigSchema = [
    {
      key: 'vip_sync_enabled',
      type: 'boolean',
      default: false,
      editor: {
        label: {
          en: 'Sync VIP automatically',
          ru: 'Автоматически синхронизировать VIP',
          uk: 'Автоматично синхронізувати VIP',
        },
        description: {
          en: 'Periodically grants VIP to eligible subscribers and users from the manual list. Requires the channel:manage:vips scope (you will be asked to re-authorize).',
          ru: 'Периодически выдаёт VIP подходящим подписчикам и пользователям из ручного списка. Нужен scope channel:manage:vips (будет предложена повторная авторизация).',
          uk: 'Періодично видає VIP відповідним підписникам та користувачам із ручного списку. Потрібен scope channel:manage:vips (буде запропоновано повторну авторизацію).',
        },
      },
    },
    {
      key: 'vip_sync_interval_minutes',
      type: 'number',
      default: 60,
      visibleWhen: { key: 'vip_sync_enabled', equals: true },
      editor: {
        validation: { min: 5 },
        label: {
          en: 'Sync interval (minutes)',
          ru: 'Интервал синхронизации (минуты)',
          uk: 'Інтервал синхронізації (хвилини)',
        },
        description: {
          en: 'How often the VIP list is checked (minimum 5)',
          ru: 'Как часто проверяется список VIP (минимум 5)',
          uk: 'Як часто перевіряється список VIP (мінімум 5)',
        },
      },
    },
    {
      key: 'vip_sync_min_paid_months',
      type: 'number',
      default: 3,
      visibleWhen: { key: 'vip_sync_enabled', equals: true },
      editor: {
        validation: { min: 0, max: 240 },
        label: {
          en: 'Paid months required for VIP',
          ru: 'Платных месяцев для получения VIP',
          uk: 'Платних місяців для отримання VIP',
        },
        description: {
          en: 'Subscribers get VIP when their subscription length reaches this value (0 = every subscriber). Length is the highest of: EventSub months, months since the addon first saw the paid sub, and manual overrides.',
          ru: 'Подписчик получает VIP, когда стаж подписки достигает этого значения (0 = все подписчики). Стаж — максимум из: месяцев EventSub, месяцев с момента, когда аддон впервые увидел платную подписку, и ручных поправок.',
          uk: 'Підписник отримує VIP, коли стаж підписки досягає цього значення (0 = усі підписники). Стаж — максимум із: місяців EventSub, місяців із моменту, коли аддон уперше побачив платну підписку, і ручних поправок.',
        },
      },
    },
    {
      key: 'vip_sync_include_gifted',
      type: 'boolean',
      default: false,
      visibleWhen: { key: 'vip_sync_enabled', equals: true },
      editor: {
        label: {
          en: 'Count gifted subscriptions',
          ru: 'Учитывать подарочные подписки',
          uk: 'Враховувати подаровані підписки',
        },
        description: {
          en: 'By default only paid (non-gifted) subscriptions are counted',
          ru: 'По умолчанию учитываются только платные (не подарочные) подписки',
          uk: 'За замовчуванням враховуються лише платні (не подаровані) підписки',
        },
      },
    },
    {
      key: 'vip_sync_manual_list',
      type: 'textarea',
      default: '',
      visibleWhen: { key: 'vip_sync_enabled', equals: true },
      editor: {
        label: {
          en: 'Always-VIP list (optional)',
          ru: 'Список «всегда VIP» (необязательно)',
          uk: 'Список «завжди VIP» (необов’язково)',
        },
        description: {
          en: 'Usernames or numeric user ids that always get VIP regardless of subscription. Separate with new lines, commas or spaces.',
          ru: 'Логины или числовые id пользователей, которые всегда получают VIP независимо от подписки. Разделяйте переносами строк, запятыми или пробелами.',
          uk: 'Логіни або числові id користувачів, які завжди отримують VIP незалежно від підписки. Розділяйте переносами рядків, комами або пробілами.',
        },
        placeholder: { en: 'username1\nusername2\n123456789' },
      },
    },
    {
      key: 'vip_sync_known_months',
      type: 'textarea',
      default: '',
      visibleWhen: { key: 'vip_sync_enabled', equals: true },
      editor: {
        label: {
          en: 'Manual tenure overrides (optional)',
          ru: 'Ручные поправки стажа (необязательно)',
          uk: 'Ручні поправки стажу (необов’язково)',
        },
        description: {
          en: 'One entry per line: login=months (or user id=months). Credits at least that many paid months to the subscriber.',
          ru: 'По одной записи в строке: логин=месяцы (или id=месяцы). Засчитывает подписчику не меньше указанного числа платных месяцев.',
          uk: 'По одному запису в рядку: логін=місяці (або id=місяці). Зараховує підписнику щонайменше вказану кількість платних місяців.',
        },
        placeholder: { en: 'username=6' },
      },
    },
    {
      key: 'vip_sync_remove_unlisted',
      type: 'boolean',
      default: false,
      visibleWhen: { key: 'vip_sync_enabled', equals: true },
      editor: {
        label: {
          en: 'Remove VIP from everyone else',
          ru: 'Снимать VIP у остальных',
          uk: 'Знімати VIP в інших',
        },
        description: {
          en: 'Danger: VIPs that match no rule (including ones you granted manually on Twitch) are removed on every sync',
          ru: 'Осторожно: VIP, не подходящие ни под одно правило (включая выданные вручную на Twitch), снимаются при каждой синхронизации',
          uk: 'Обережно: VIP, що не підпадають під жодне правило (зокрема видані вручну на Twitch), знімаються під час кожної синхронізації',
        },
      },
    },
    {
      key: 'vip_sync_request_delay_ms',
      type: 'number',
      default: 1050,
      visibleWhen: { key: 'vip_sync_enabled', equals: true },
      editor: {
        validation: { min: 300 },
        label: {
          en: 'Pause between VIP changes (ms)',
          ru: 'Пауза между изменениями VIP (мс)',
          uk: 'Пауза між змінами VIP (мс)',
        },
        description: {
          en: 'Delay between Twitch add/remove calls to stay under rate limits (minimum 300)',
          ru: 'Задержка между вызовами Twitch на выдачу/снятие VIP, чтобы не упереться в лимиты (минимум 300)',
          uk: 'Затримка між викликами Twitch на видачу/зняття VIP, щоб не впертися в ліміти (мінімум 300)',
        },
      },
    },
    {
      key: 'vip_sync_grant_message',
      type: 'textarea',
      default: '',
      visibleWhen: { key: 'vip_sync_enabled', equals: true },
      editor: {
        label: {
          en: 'Chat message when VIP is granted',
          ru: 'Сообщение в чат при выдаче VIP',
          uk: 'Повідомлення в чат при видачі VIP',
        },
        description: {
          en: 'Placeholders: {login} — username, {months} — credited paid months, {min_months} — required months. Leave empty to send nothing.',
          ru: 'Плейсхолдеры: {login} — ник, {months} — засчитанные платные месяцы, {min_months} — порог месяцев. Пустое поле — ничего не отправлять.',
          uk: 'Плейсхолдери: {login} — нік, {months} — зараховані платні місяці, {min_months} — поріг місяців. Порожнє поле — нічого не надсилати.',
        },
        placeholder: {
          en: 'VIP granted to @{login} ({months} months, threshold {min_months})',
        },
      },
    },
    {
      key: 'vip_sync_revoke_message',
      type: 'textarea',
      default: '',
      visibleWhen: { key: 'vip_sync_enabled', equals: true },
      editor: {
        label: {
          en: 'Chat message when VIP is revoked',
          ru: 'Сообщение в чат при снятии VIP',
          uk: 'Повідомлення в чат при знятті VIP',
        },
        description: {
          en: 'Placeholders: {login} — username. Leave empty to send nothing.',
          ru: 'Плейсхолдеры: {login} — ник. Пустое поле — ничего не отправлять.',
          uk: 'Плейсхолдери: {login} — нік. Порожнє поле — нічого не надсилати.',
        },
        placeholder: { en: 'VIP removed from @{login}' },
      },
    },
    {
      key: 'vip_sync_command',
      type: 'text',
      default: '!vip',
      visibleWhen: { key: 'vip_sync_enabled', equals: true },
      editor: {
        label: {
          en: 'Info command',
          ru: 'Команда с информацией',
          uk: 'Команда з інформацією',
        },
        description: {
          en: 'Viewers type this command in chat (first word, case-insensitive) and get the AutoVIP info reply. Leave empty to disable the command.',
          ru: 'Зрители вводят эту команду в чате (первое слово, без учёта регистра) и получают ответ про АвтоВип. Пустое поле — команда отключена.',
          uk: 'Глядачі вводять цю команду в чаті (перше слово, без урахування регістру) і отримують відповідь про АвтоВіп. Порожнє поле — команду вимкнено.',
        },
      },
    },
    {
      key: 'vip_sync_command_reply',
      type: 'textarea',
      default: '',
      visibleWhen: { key: 'vip_sync_enabled', equals: true },
      editor: {
        label: {
          en: 'Info command reply',
          ru: 'Ответ на команду',
          uk: 'Відповідь на команду',
        },
        description: {
          en: 'Placeholders: {months} — paid months required for VIP, {users} — how many users are VIP by the rules at the last sync, {interval} — sync interval in minutes. Leave empty to use the default text for the app language.',
          ru: 'Плейсхолдеры: {months} — платных месяцев для VIP, {users} — сколько пользователей получают VIP по правилам на последней синхронизации, {interval} — интервал синхронизации в минутах. Пустое поле — текст по умолчанию на языке приложения.',
          uk: 'Плейсхолдери: {months} — платних місяців для VIP, {users} — скільки користувачів отримують VIP за правилами на останній синхронізації, {interval} — інтервал синхронізації в хвилинах. Порожнє поле — текст за замовчуванням мовою програми.',
        },
      },
    },
    {
      key: 'vip_sync_run',
      type: 'button',
      event: 'twitchVipSyncRun',
      visibleWhen: { key: 'vip_sync_enabled', equals: true },
      editor: {
        label: {
          en: 'Sync VIP now',
          ru: 'Синхронизировать VIP сейчас',
          uk: 'Синхронізувати VIP зараз',
        },
      },
    },
  ];

  const vipSyncSettingsPage: AddonConfigField = {
    key: 'vip_sync_settings',
    type: 'page',
    editor: {
      label: {
        en: 'VIP sync',
        ru: 'Синхронизация VIP',
        uk: 'Синхронізація VIP',
      },
      description: {
        en: 'Automatically grant VIP to long-time paid subscribers and to users from your own list',
        ru: 'Автоматическая выдача VIP давним платным подписчикам и пользователям из вашего списка',
        uk: 'Автоматична видача VIP давнім платним підписникам та користувачам зі списку',
      },
    },
    items: vipSyncFields,
  };

  const mainAccountFields: AddonConfigSchema = [
    authUrlField('auth_url', {
      en: 'Main account authorization link',
      ru: 'Ссылка для авторизации основной учётки',
      uk: 'Посилання для авторизації основного акаунта',
    }),
    authUrlField('auth_url_reserve', {
      en: 'Main account authorization link (reserve, second device)',
      ru: 'Ссылка для авторизации основной учётки (резервная, второе устройство)',
      uk: 'Посилання для авторизації основного акаунта (резервне, другий пристрій)',
    }),
    ...(access_token
      ? [authClientInfoField('auth_client_info', TwitchApi.authClient)]
      : []),
    access_token
      ? {
          type: 'button',
          key: 'logout',
          event: 'twitchLogout',
          editor: {
            label: login
              ? formatLogoutLabel(login)
              : { en: 'Logout', ru: 'Выйти', uk: 'Вийти' },
          },
        }
      : {
          type: 'button',
          key: 'test',
          event: 'twitchLogin',
          editor: {
            label: {
              en: 'Login via Twitch',
              ru: 'Войти через Twitch',
              uk: 'Увійти через Twitch',
            },
          },
        },
    ...(access_token
      ? []
      : [
          {
            type: 'button',
            key: 'login_reserve',
            event: 'twitchLoginReserve',
            editor: {
              label: {
                en: 'Login via Twitch (reserve, second device)',
                ru: 'Войти через Twitch (резервный, второе устройство)',
                uk: 'Увійти через Twitch (резервний, другий пристрій)',
              },
            },
          } satisfies AddonConfigSchema[number],
        ]),
    reserveLoginInfoField('login_reserve_info'),
  ];

  const botAccountFields: AddonConfigSchema = [
    authUrlField('bot_auth_url', {
      en: 'Bot account authorization link',
      ru: 'Ссылка для авторизации учётки бота',
      uk: 'Посилання для авторизації акаунта бота',
    }),
    authUrlField('bot_auth_url_reserve', {
      en: 'Bot account authorization link (reserve, second device)',
      ru: 'Ссылка для авторизации учётки бота (резервная, второе устройство)',
      uk: 'Посилання для авторизації акаунта бота (резервне, другий пристрій)',
    }),
    ...(bot_access_token
      ? [authClientInfoField('bot_auth_client_info', TwitchApi.botAuthClient)]
      : []),
    bot_access_token
      ? {
          type: 'button',
          key: 'bot_logout',
          event: 'twitchBotLogout',
          editor: {
            label: botLogin
              ? formatBotDisconnectLabel(botLogin)
              : {
                  en: 'Disconnect bot account',
                  ru: 'Отключить аккаунт бота',
                  uk: 'Відключити акаунт бота',
                },
          },
        }
      : {
          type: 'button',
          key: 'bot_login',
          event: 'twitchBotLogin',
          editor: {
            label: {
              en: 'Login bot via Twitch',
              ru: 'Войти ботом через Twitch',
              uk: 'Увійти ботом через Twitch',
            },
          },
        },
    ...(bot_access_token
      ? []
      : [
          {
            type: 'button',
            key: 'bot_login_reserve',
            event: 'twitchBotLoginReserve',
            editor: {
              label: {
                en: 'Login bot via Twitch (reserve, second device)',
                ru: 'Войти ботом через Twitch (резервный, второе устройство)',
                uk: 'Увійти ботом через Twitch (резервний, другий пристрій)',
              },
            },
          } satisfies AddonConfigSchema[number],
        ]),
    reserveLoginInfoField('bot_login_reserve_info'),
  ];

  return [
    {
      key: 'access_token',
      type: 'text',
      default: '',
    },
    {
      key: 'bot_access_token',
      type: 'text',
      default: '',
    },
    {
      key: 'auth_client',
      type: 'text',
      default: 'main',
    },
    {
      key: 'bot_auth_client',
      type: 'text',
      default: 'main',
    },
    {
      key: 'last_update',
      type: 'number',
      default: 0,
    },
    {
      key: 'last_pinned_message_id',
      type: 'text',
      default: '',
    },
    {
      key: 'addon_requested_scopes',
      type: 'object',
      default: {},
    },
    {
      key: 'main_account',
      type: 'spoiler',
      editor: {
        label: {
          en: 'Main account',
          ru: 'Основной аккаунт',
          uk: 'Основний акаунт',
        },
      },
      items: mainAccountFields,
    },
    {
      key: 'bot_account',
      type: 'spoiler',
      editor: {
        label: {
          en: 'Bot account',
          ru: 'Аккаунт бота',
          uk: 'Акаунт бота',
        },
        description: {
          en: 'Optional second login for sending chat messages. On a second device use the reserve login.',
          ru: 'Опциональный второй вход для отправки сообщений в чат. На втором устройстве используйте резервный вход.',
          uk: 'Опційний другий вхід для надсилання повідомлень у чат. На другому пристрої використовуйте резервний вхід.',
        },
      },
      items: botAccountFields,
    },
    access_token ? chatSettingsPage : withoutEditor(chatSettingsPage),
    access_token ? rewardSettings : withoutEditor(rewardSettings),
    access_token
      ? automationSettingsPage
      : withoutEditor(automationSettingsPage),
    access_token ? vipSyncSettingsPage : withoutEditor(vipSyncSettingsPage),
  ];
};

/** Last auth fields used to rebuild settings without repeating OAuth validation. */
let lastConfigAuth: {
  access_token: string;
  login?: string;
  bot_access_token: string;
  botLogin?: string;
} | null = null;

/**
 * Pushes the settings schema, including the current managed-rewards list.
 * @param access_token Main OAuth token (empty when logged out).
 * @param login Main Twitch login shown on the logout button.
 * @param bot_access_token Bot OAuth token.
 * @param botLogin Bot Twitch login shown on the disconnect button.
 * @example
 * await applyConfigFields('', undefined, '', undefined);
 */
const applyConfigFields = async (
  access_token: string,
  login: string | undefined,
  bot_access_token: string,
  botLogin: string | undefined
) => {
  lastConfigAuth = {
    access_token,
    login,
    bot_access_token,
    botLogin,
  };
  const managedRewards = access_token
    ? await listManagedRewardsForSettings()
    : [];
  GenerateConfig(
    buildConfigFields(
      access_token,
      login,
      bot_access_token,
      botLogin,
      managedRewards
    )
  );
};

/**
 * Rebuilds the settings schema so the managed-rewards info block stays current.
 * No-ops until `RegenerateConfig` has produced a schema at least once.
 * @example
 * await refreshManagedRewardsConfig();
 */
export const refreshManagedRewardsConfig = async () => {
  if (!lastConfigAuth) {
    return;
  }
  await applyConfigFields(
    lastConfigAuth.access_token,
    lastConfigAuth.login,
    lastConfigAuth.bot_access_token,
    lastConfigAuth.botLogin
  );
};

/** Delay before re-checking the token after Twitch could not be reached. */
const AUTH_RETRY_DELAY_MS = 60_000;

let authRetryTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Keeps the stored token and checks it again later, when Twitch was unreachable.
 * @example
 * scheduleAuthRetry();
 */
const scheduleAuthRetry = () => {
  status.Update({ current: 'offline', message: STATUS_REASONS.unreachable });
  authRetryTimer = setTimeout(() => {
    authRetryTimer = null;
    RegenerateConfig();
  }, AUTH_RETRY_DELAY_MS);
};

export const RegenerateConfig = () => {
  if (authRetryTimer) {
    clearTimeout(authRetryTimer);
    authRetryTimer = null;
  }

  void api.config.getParams().then(async params => {
    const access_token = params.access_token;
    const bot_access_token =
      typeof params.bot_access_token === 'string'
        ? params.bot_access_token
        : '';
    TwitchApi.accessToken = access_token;
    TwitchApi.botAccessToken = bot_access_token || null;
    TwitchApi.authClient = parseAuthClient(params.auth_client);
    TwitchApi.botAuthClient = parseAuthClient(params.bot_auth_client);
    await loadPersistedScopeRequests();
    setHadAuthorization(Boolean(access_token));

    await patchParams({
      auth_url: buildTwitchAuthorizationUrl('main'),
      auth_url_reserve: buildTwitchAuthorizationUrl('reserve'),
      bot_auth_url: buildTwitchBotAuthorizationUrl('main'),
      bot_auth_url_reserve: buildTwitchBotAuthorizationUrl('reserve'),
    });

    let botLogin: string | undefined;
    let activeBotToken = bot_access_token;
    if (bot_access_token) {
      const botValidation =
        await TwitchApi.fetchTokenValidation(bot_access_token);
      if (botValidation.status === 'invalid') {
        await patchParams({ bot_access_token: '', bot_auth_client: 'main' });
        TwitchApi.botAccessToken = null;
        TwitchApi.botAuthClient = 'main';
        activeBotToken = '';
      } else if (botValidation.status === 'valid') {
        const botUser = await TwitchApi.GetMe(bot_access_token);
        botLogin = botUser?.login;
      }
    }

    if (TwitchApi.accessToken) {
      const validation = await TwitchApi.fetchTokenValidation();
      if (validation.status === 'invalid') {
        await clearTwitchAuth();
        return;
      }
      if (validation.status === 'unavailable') {
        scheduleAuthRetry();
        await applyConfigFields(
          access_token,
          undefined,
          activeBotToken,
          botLogin
        );
        return;
      }

      setGrantedScopes(validation.scopes);
      const missingScopes = getMissingScopes(getRequiredScopes());
      if (missingScopes.length > 0) {
        requestReauthorizationIfNeeded(missingScopes);
      }

      const user = await TwitchApi.GetMe();
      if (!user) {
        scheduleAuthRetry();
        await applyConfigFields(
          access_token,
          undefined,
          activeBotToken,
          botLogin
        );
        return;
      }

      startTwitchTracking();
      await applyConfigFields(
        access_token,
        user.login,
        activeBotToken,
        botLogin
      );
      return;
    }

    stopTwitchTracking({ keepStatus: true });
    if (!keepAuthErrorStatus) {
      status.Update({
        current: 'offline',
        message: STATUS_REASONS.notAuthorized,
      });
    }
    keepAuthErrorStatus = false;
    await applyConfigFields(
      access_token,
      undefined,
      activeBotToken,
      botLogin
    );
  }).catch(error => {
    // An unhandled rejection here takes the whole worker down on startup.
    console.error(
      '[Twitch] RegenerateConfig failed:',
      error instanceof Error ? (error.stack ?? error.message) : String(error)
    );
  });
};
