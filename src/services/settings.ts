import { invoke } from '@tauri-apps/api/core';
import type { Preferences } from '../types';
export const preferenceDefaults: Required<Preferences> = {
  theme: 'dark',
  default_minutes: 25,
  large_text: false,
  menu_timer: true,
  daily_goal: 0,
  session_alert: true,
  sound: true,
  session_start_alert: true,
  session_start_sound: true,
  volume: 50,
  reminder: false,
  reminder_time: '09:00',
  reminder_days: [1, 2, 3, 4, 5],
  offer_break: true,
  break_minutes: 5,
  break_alert: true,
  notifications_enabled: true,
  notifications_sound: true,
  warning_minutes: '2',
  grace_seconds: 60,
  saved_setups: [],
  category_overrides: {},
  screen_time_hidden_names: [],
  paused: false,
  onboarding_completed: false,
};
export type SettingsAction =
  | {
      type:
        | 'info'
        | 'status'
        | 'allow_notifications'
        | 'test_browser'
        | 'reconnect_browser'
        | 'test_camera'
        | 'stop_camera_test'
        | 'start_break'
        | 'end_break'
        | 'dismiss_break'
        | 'export_history'
        | 'backup'
        | 'reset_preferences'
        | 'recheck_permissions';
    }
  | { type: 'login'; enabled: boolean }
  | { type: 'preview_sound'; volume: number }
  | { type: 'restore' | 'delete_history'; confirmation: string };
export interface SettingsInfo {
  platform?: string;
  login?: number;
  login_user_pref?: boolean;
  notifications?: number;
  accessibility?: number;
  accessibility_permission?: string;
  version?: string;
  break_remaining?: number;
  break_offer?: string;
  camera_status?: string;
  browser_test?: string;
  cancelled?: boolean;
}
export const settingsAction = (action: SettingsAction) =>
  invoke<SettingsInfo>('settings_action', { action });
