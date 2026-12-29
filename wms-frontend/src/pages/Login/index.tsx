import React, { useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Form, Input, Button, Checkbox } from 'antd';
import { UserOutlined, LockOutlined } from '@ant-design/icons';
import { setAuthRememberPreference, useAuthStore } from '../../store/auth';
import { useTabStore } from '../../store/tabs';
import { useUiStore } from '../../store/ui';
import { canAccessPath } from '../../router/permissions';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import {
  V4OrbitBackdrop,
  IconGlobe,
  IconMoon,
  IconSun,
} from '../../components/v4';
import { useI18n } from '../../i18n';
import logoSVG from '../../assets/logo.svg';
import { useBranding } from '../../hooks/useBranding';

const Login: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const setToken = useAuthStore((state) => state.setToken);
  const setRefreshToken = useAuthStore((state) => state.setRefreshToken);
  const setUserInfo = useAuthStore((state) => state.setUserInfo);
  const setWarehouseId = useAuthStore((state) => state.setWarehouseId);
  const setMustChangePassword = useAuthStore((state) => state.setMustChangePassword);
  const themeMode = useUiStore((state) => state.themeMode);
  const setThemeMode = useUiStore((state) => state.setThemeMode);
  const { locale, toggleLocale, tr } = useI18n();
  const branding = useBranding();

  const from = (location.state as { from?: { pathname?: string } } | null)?.from?.pathname || '/dashboard';

  const onFinish = async (values: { username: string; password: string; remember?: boolean }) => {
    setLoading(true);
    try {
      const email = values.username.includes('@')
        ? values.username.trim()
        : `${values.username.trim()}@cherry-wms.local`;

      const res: any = await request.post('/auth/login', {
        email,
        password: values.password,
      });

      const payload = res?.data;
      if (!payload?.accessToken) {
        throw new Error(tr('Login response missing accessToken', '登录返回缺少 accessToken'));
      }

      // PRD-404: Honor the "Remember me" checkbox via sessionStorage vs localStorage persistence
      setAuthRememberPreference(values.remember !== false);

      const nextRole = payload.user?.role ?? 'OPERATOR';
      message.success(tr('Signed in successfully', '登录成功'));
      useTabStore.getState().closeAll();
      setToken(payload.accessToken);
      setRefreshToken(payload.refreshToken ?? null);
      setUserInfo({
        id: payload.user?.id ?? '',
        name: payload.user?.name ?? values.username,
        role: nextRole,
        email: payload.user?.email ?? email,
      });
      setWarehouseId(payload.user?.warehouseId ?? null);
      setMustChangePassword(Boolean(payload.user?.mustChangePassword));

      const defaultHome =
        nextRole === 'CUSTOMER'
          ? '/portal'
          : nextRole === 'OPERATOR'
            ? '/floor'
            : '/dashboard';
      const target =
        nextRole === 'CUSTOMER'
          ? '/portal'
          : from && canAccessPath(from, nextRole)
            ? from
            : defaultHome;
      navigate(target, { replace: true });
    } catch (error: any) {
      message.error(
        error?.response?.data?.message ||
          error?.message ||
          tr('Invalid username or password', '账号或密码错误')
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="relative flex min-h-[100dvh] items-center justify-center bg-v4-canvas p-5 text-v4-ink">
      <V4OrbitBackdrop />

      {/* Top-right Theme & Language Pill Switches */}
      <div className="fixed top-5 right-5 z-20 flex items-center gap-2.5">
        <button
          type="button"
          onClick={toggleLocale}
          className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--card-border)] bg-v4-card px-3.5 text-[12px] font-semibold text-v4-ink shadow-[var(--card-shadow)] cursor-pointer"
        >
          <IconGlobe />
          <span>{locale === 'en' ? 'EN / 中文' : '中文 / EN'}</span>
        </button>

        <div className="inline-flex h-9 items-center gap-1 rounded-full border border-[var(--card-border)] bg-v4-card p-1 shadow-[var(--card-shadow)]">
          <button
            type="button"
            onClick={() => setThemeMode('light')}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border-0 px-3 text-[12px] font-semibold cursor-pointer"
            style={{
              backgroundColor: themeMode === 'light' ? 'var(--primary)' : 'transparent',
              color: themeMode === 'light' ? '#FFFFFF' : 'var(--text-secondary)',
            }}
          >
            <IconSun />
            <span>{tr('Light', '浅色')}</span>
          </button>
          <button
            type="button"
            onClick={() => setThemeMode('dark')}
            className="inline-flex h-7 items-center gap-1.5 rounded-full border-0 px-3 text-[12px] font-semibold cursor-pointer"
            style={{
              backgroundColor: themeMode === 'dark' ? 'var(--primary)' : 'transparent',
              color: themeMode === 'dark' ? '#FFFFFF' : 'var(--text-secondary)',
            }}
          >
            <IconMoon />
            <span>{tr('Dark', '暗黑')}</span>
          </button>
        </div>
      </div>

      {/* Floating V4 Rounded Login Card */}
      <div className="v4-shell-panel relative z-10 w-full max-w-[440px] p-9">
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-[20px] bg-v4-elevated">
            <img src={branding.logoUrl || logoSVG} alt={branding.brandName || 'Cherry WMS'} className="h-11 w-auto object-contain block" />
          </div>
          <h1 className="m-0 text-[24px] font-bold tracking-tight text-v4-heading">
            {branding.loginHeadline || branding.brandName || 'Cherry WMS'}
          </h1>
          <p className="m-0 mt-1.5 text-[12.5px] font-medium text-v4-muted">
            {tr('Enterprise Warehouse Management System', '智能仓储物流作业管理系统')}
          </p>
        </div>

        <Form
          name="login_form"
          initialValues={{ remember: true }}
          onFinish={onFinish}
          size="large"
          layout="vertical"
        >
          <Form.Item
            name="username"
            label={tr('Account / Email', '账号 / 邮箱')}
            rules={[{ required: true, message: tr('Please enter your account', '请输入账号或邮箱') }]}
          >
            <Input
              prefix={<UserOutlined className="text-v4-muted" />}
              placeholder={tr('Username or email address', '请输入用户名或邮箱')}
            />
          </Form.Item>

          <Form.Item
            name="password"
            label={tr('Password', '登录密码')}
            rules={[{ required: true, message: tr('Please enter your password', '请输入密码') }]}
          >
            <Input.Password
              prefix={<LockOutlined className="text-v4-muted" />}
              placeholder={tr('Enter your password', '请输入密码')}
            />
          </Form.Item>

          <Form.Item>
            <div className="flex items-center justify-between">
              <Form.Item name="remember" valuePropName="checked" noStyle>
                <Checkbox>{tr('Remember me', '记住登录状态')}</Checkbox>
              </Form.Item>
              <a
                href="#reset"
                onClick={(e) => {
                  e.preventDefault();
                  message.info(
                    tr('Please contact your warehouse administrator to reset password.', '请联系仓库管理员重置账号密码')
                  );
                }}
                className="text-[12px] font-semibold text-v4-primary no-underline hover:underline"
              >
                {tr('Forgot password?', '忘记密码？')}
              </a>
            </div>
          </Form.Item>

          <Form.Item className="mb-0">
            <Button
              type="primary"
              htmlType="submit"
              loading={loading}
              className="h-11 w-full text-[14px] font-bold"
            >
              {tr('Sign In', '登 录')}
            </Button>
          </Form.Item>
        </Form>

        <div className="mt-7 flex items-center justify-between border-t border-v4-border pt-4 text-[11.5px] text-v4-muted">
          <span className="inline-flex items-center gap-1.5">
            <span
              className="h-2 w-2 rounded-full"
              style={{ backgroundColor: 'var(--status-green)' }}
            />
            {tr('System Online', '服务在线')}
          </span>
          <span className="v4-mono">{branding.brandName || 'Cherry WMS'}</span>
        </div>
      </div>
    </div>
  );
};

export default Login;
