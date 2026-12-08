import React, { useEffect } from 'react';
import {
  App as AntdApp,
  message as staticMessage,
  Modal as staticModal,
  notification as staticNotification,
} from 'antd';
import type { MessageInstance } from 'antd/es/message/interface';
import type { ModalStaticFunctions } from 'antd/es/modal/confirm';
import type { NotificationInstance } from 'antd/es/notification/interface';

let msgApi: MessageInstance = staticMessage;
let modalApi: Omit<ModalStaticFunctions, 'warn'> = staticModal;
let notifApi: NotificationInstance = staticNotification;

/**
 * Mounted once inside `<AntdApp>` in `main.tsx` so imperative callers (axios
 * interceptors, hooks, event handlers) automatically consume context-aware
 * antd instances (eliminating React 19 static-context warnings & honoring dark mode).
 */
export const FeedbackBridge: React.FC = () => {
  const { message, modal, notification } = AntdApp.useApp();
  msgApi = message;
  modalApi = modal;
  notifApi = notification;

  useEffect(() => {
    msgApi = message;
    modalApi = modal;
    notifApi = notification;
  }, [message, modal, notification]);

  return null;
};

export const message: MessageInstance = {
  open: (...args) => msgApi.open(...args),
  success: (...args) => msgApi.success(...args),
  error: (...args) => msgApi.error(...args),
  info: (...args) => msgApi.info(...args),
  warning: (...args) => msgApi.warning(...args),
  loading: (...args) => msgApi.loading(...args),
  destroy: (...args) => msgApi.destroy(...args),
};

export const modal: Omit<ModalStaticFunctions, 'warn'> = {
  info: (...args) => modalApi.info(...args),
  success: (...args) => modalApi.success(...args),
  error: (...args) => modalApi.error(...args),
  warning: (...args) => modalApi.warning(...args),
  confirm: (...args) => modalApi.confirm(...args),
};

export const notification: NotificationInstance = {
  open: (...args) => notifApi.open(...args),
  success: (...args) => notifApi.success(...args),
  error: (...args) => notifApi.error(...args),
  info: (...args) => notifApi.info(...args),
  warning: (...args) => notifApi.warning(...args),
  destroy: (...args) => notifApi.destroy(...args),
};
