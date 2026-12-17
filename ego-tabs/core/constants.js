export const STORAGE_KEYS = {
  settings: 'egoTabs_settings',
  activity: 'egoTabs_activity',
  archive: 'egoTabs_archive',
  sessions: 'egoTabs_sessions',
  stats: 'egoTabs_stats',
  lastUndo: 'egoTabs_lastUndo',
  managedGroups: 'egoTabs_managedGroups',
};

export const ALARM_NAME = 'ego-tabs-idle-tick';

export const DEFAULT_SETTINGS = {
  enabled: true,
  pausedUntil: null,
  idleMinutes: 90,
  minOpenTabs: 6,
  freshMinutes: 15,
  badgeThreshold: 12,
  protectPinned: true,
  protectAudible: true,
  protectGrouped: true,
  singleNewTab: true,
  autoCluster: true,
  clusterMode: 'group',
  dedupeArchive: true,
  removeFromArchiveOnRestore: true,
  maxArchiveItems: 500,
  whitelist: [],
};

export const DEFAULT_STATS = {
  totalAutoArchived: 0,
  totalManualArchived: 0,
  totalRestored: 0,
};

export const IDLE_PRESETS = [30, 60, 90, 120, 240, 720];

export const CLUSTER_MODES = ['group', 'adjacent'];

export const ARCHIVE_REASONS = {
  auto: '自动归档',
  manual: '手动归档',
  duplicate: '去重归档',
  session: '任务收拢',
};

export const PROTECTION_LABELS = {
  active: '当前',
  pinned: '固定',
  audible: '播放中',
  grouped: '标签组',
  whitelist: '白名单',
  system: '系统页',
};
