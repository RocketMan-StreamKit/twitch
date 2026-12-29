/** Localized string used in `status.Update({ message })`. */
export type StatusReason = { en: string; ru: string; uk: string };

/**
 * Localized status-bar reasons for the Twitch addon (hover of the status icon).
 * Must never contain tokens, secrets or stack traces.
 */
export const STATUS_REASONS = {
  /** Token was revoked or is invalid; saved auth was cleared. */
  authInvalid: {
    en: 'Twitch authorization expired or was revoked. Re-authorize in the addon settings',
    ru: 'Авторизация Twitch слетела или отозвана. Переавторизуйтесь в настройках аддона',
    uk: 'Авторизація Twitch злетіла або відкликана. Авторизуйтесь знову в налаштуваннях аддона',
  },
  /** Twitch API could not be reached while validating the token. */
  unreachable: {
    en: 'Twitch is unreachable. Retrying automatically',
    ru: 'Twitch недоступен. Повторная попытка будет автоматически',
    uk: 'Twitch недоступний. Повторна спроба буде автоматично',
  },
  /** Channel profile could not be loaded on start. */
  profileFailed: {
    en: 'Could not load the Twitch channel. Check your network or re-authorize in the addon settings',
    ru: 'Не удалось получить канал Twitch. Проверьте сеть или переавторизуйтесь в настройках аддона',
    uk: 'Не вдалося отримати канал Twitch. Перевірте мережу або авторизуйтесь знову в налаштуваннях аддона',
  },
  /** Startup of tracking failed (chat, EventSub, etc.). */
  startFailed: {
    en: 'Could not start Twitch tracking. Check your network and try again',
    ru: 'Не удалось запустить отслеживание Twitch. Проверьте сеть и повторите',
    uk: 'Не вдалося запустити відстеження Twitch. Перевірте мережу та повторіть',
  },
  /** EventSub WebSocket closed or failed to connect. */
  eventSubLost: {
    en: 'EventSub connection lost. Reconnecting',
    ru: 'Соединение EventSub потеряно. Переподключение',
    uk: "З'єднання EventSub втрачено. Перепідключення",
  },
  /** EventSub stopped sending keepalive messages. */
  eventSubTimeout: {
    en: 'EventSub is not responding (timeout). Reconnecting',
    ru: 'EventSub не отвечает (таймаут). Переподключение',
    uk: 'EventSub не відповідає (тайм-аут). Перепідключення',
  },
  /** No saved authorization. */
  notAuthorized: {
    en: 'Not authorized. Log in in the addon settings',
    ru: 'Не авторизован. Войдите в настройках аддона',
    uk: 'Не авторизовано. Увійдіть у налаштуваннях аддона',
  },
} satisfies Record<string, StatusReason>;
