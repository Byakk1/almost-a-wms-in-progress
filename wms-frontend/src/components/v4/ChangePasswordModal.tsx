import React, { useState } from 'react';
import { Button, Form, Input, Modal } from 'antd';
import { LockOutlined } from '@ant-design/icons';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import { useAuthStore } from '../../store/auth';
import { useI18n } from '../../i18n';

export interface ChangePasswordModalProps {
  readonly open: boolean;
  readonly forced: boolean;
  readonly onClose: () => void;
  readonly onLogout: () => void | Promise<void>;
}

interface ChangePasswordFormValues {
  oldPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export const ChangePasswordModal: React.FC<ChangePasswordModalProps> = ({
  open,
  forced,
  onClose,
  onLogout,
}) => {
  const { tr } = useI18n();
  const [form] = Form.useForm<ChangePasswordFormValues>();
  const [submitting, setSubmitting] = useState(false);

  const handleCancel = () => {
    if (forced || submitting) return;
    form.resetFields();
    onClose();
  };

  const handleSubmit = async () => {
    let values: ChangePasswordFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }

    setSubmitting(true);
    try {
      await request.put('/auth/change-password', {
        oldPassword: values.oldPassword,
        newPassword: values.newPassword,
      });

      // Backend AuthService.changePassword increments tokenVersion and revokes all refresh tokens.
      // Silently re-authenticate with the new password so the operator keeps their current route
      // and session seamlessly; fall back to clean sign-out if silent re-auth is unavailable.
      const auth = useAuthStore.getState();
      const email = auth.userInfo?.email?.trim();
      if (email) {
        try {
          const loginRes: any = await request.post(
            '/auth/login',
            { email, password: values.newPassword },
            { silentError: true } as any,
          );
          const payload = loginRes?.data;
          if (payload?.accessToken) {
            auth.setToken(payload.accessToken);
            auth.setRefreshToken(payload.refreshToken ?? null);
            auth.setUserInfo({
              id: payload.user?.id ?? auth.userInfo?.id ?? '',
              name: payload.user?.name ?? auth.userInfo?.name ?? '',
              role: payload.user?.role ?? auth.userInfo?.role ?? 'OPERATOR',
              email: payload.user?.email ?? email,
            });
            auth.setWarehouseId(payload.user?.warehouseId ?? auth.warehouseId ?? null);
            auth.setMustChangePassword(Boolean(payload.user?.mustChangePassword));
            form.resetFields();
            message.success(tr('Password updated successfully', '密码修改成功'));
            onClose();
            return;
          }
        } catch {
          // Fall through to re-login prompt below
        }
      }

      auth.setMustChangePassword(false);
      form.resetFields();
      message.success(
        tr(
          'Password updated. Please sign in again with your new password.',
          '密码已修改，请使用新密码重新登录。',
        ),
      );
      onClose();
      await onLogout();
    } catch {
      // Request interceptor surfaces server error message (e.g. wrong current password)
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      closable={!forced}
      maskClosable={!forced}
      keyboard={!forced}
      onCancel={handleCancel}
      width={460}
      destroyOnHidden
      title={
        forced
          ? tr('Password Change Required', '安全要求：请先修改密码')
          : tr('Change Password', '修改登录密码')
      }
      footer={
        <div className="flex items-center justify-end gap-2 pt-1">
          {forced ? (
            <Button disabled={submitting} onClick={() => void onLogout()}>
              {tr('Sign Out / Switch Account', '退出登录 / 切换账号')}
            </Button>
          ) : (
            <Button disabled={submitting} onClick={handleCancel}>
              {tr('Cancel', '取消')}
            </Button>
          )}
          <Button
            type="primary"
            loading={submitting}
            onClick={() => void handleSubmit()}
          >
            {tr('Update Password', '确认修改密码')}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 pt-1">
        {forced && (
          <div className="rounded-xl border border-v4-border bg-v4-elevated px-3.5 py-2.5 text-[12.5px] leading-relaxed text-v4-muted">
            {tr(
              'This account requires a password update before accessing workspace operations. Your current route will remain open after updating.',
              '当前账号为首次登录或已被管理员重置密码，需先设置新密码后才能继续操作。修改完成后将保持当前页面不变。',
            )}
          </div>
        )}

        <Form form={form} layout="vertical" requiredMark="optional">
          <Form.Item
            name="oldPassword"
            label={tr('Current Password', '当前密码')}
            rules={[
              {
                required: true,
                message: tr('Please enter your current password', '请输入当前密码'),
              },
            ]}
          >
            <Input.Password
              prefix={<LockOutlined className="text-v4-muted" />}
              autoComplete="current-password"
              placeholder={tr('Enter current password', '请输入当前密码')}
            />
          </Form.Item>

          <Form.Item
            name="newPassword"
            label={tr('New Password', '新密码')}
            rules={[
              {
                required: true,
                message: tr('Please enter a new password', '请输入新密码'),
              },
              {
                min: 8,
                message: tr(
                  'New password must be at least 8 characters',
                  '新密码长度不能少于 8 位',
                ),
              },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue('oldPassword') !== value) {
                    return Promise.resolve();
                  }
                  return Promise.reject(
                    new Error(
                      tr(
                        'New password must differ from current password',
                        '新密码不能与当前密码相同',
                      ),
                    ),
                  );
                },
              }),
            ]}
          >
            <Input.Password
              prefix={<LockOutlined className="text-v4-muted" />}
              autoComplete="new-password"
              placeholder={tr('At least 8 characters', '至少 8 位字符')}
            />
          </Form.Item>

          <Form.Item
            name="confirmPassword"
            label={tr('Confirm New Password', '确认新密码')}
            dependencies={['newPassword']}
            rules={[
              {
                required: true,
                message: tr('Please confirm your new password', '请再次输入新密码'),
              },
              ({ getFieldValue }) => ({
                validator(_, value) {
                  if (!value || getFieldValue('newPassword') === value) {
                    return Promise.resolve();
                  }
                  return Promise.reject(
                    new Error(
                      tr('Passwords do not match', '两次输入的新密码不一致'),
                    ),
                  );
                },
              }),
            ]}
          >
            <Input.Password
              prefix={<LockOutlined className="text-v4-muted" />}
              autoComplete="new-password"
              placeholder={tr('Re-enter new password', '请再次输入新密码')}
            />
          </Form.Item>
        </Form>
      </div>
    </Modal>
  );
};

export default ChangePasswordModal;
