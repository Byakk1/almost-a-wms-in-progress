import React, { useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Form, Input, Button, Checkbox } from 'antd';
import { UserOutlined, LockOutlined, SunOutlined, MoonOutlined } from '@ant-design/icons';
import { useAuthStore } from '../../store/auth';
import { useUiStore } from '../../store/ui';
import request from '../../utils/request';
import { message } from '../../utils/feedback';
import logoSVG from '../../assets/logo.svg';

export interface LoginProps {
  readonly className?: string;
}

const Login: React.FC<LoginProps> = ({ className = '' }) => {
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const setToken = useAuthStore((state) => state.setToken);
  const setRefreshToken = useAuthStore((state) => state.setRefreshToken);
  const setUserInfo = useAuthStore((state) => state.setUserInfo);
  const setWarehouseId = useAuthStore((state) => state.setWarehouseId);
  const themeMode = useUiStore((state) => state.themeMode);
  const toggleThemeMode = useUiStore((state) => state.toggleThemeMode);

  const from = location.state?.from?.pathname || '/dashboard';

  const onFinish = async (values: { username: string; password: string }) => {
    setLoading(true);

    try {
      const email =
        values.username.includes('@') ? values.username.trim() : `${values.username.trim()}@convex-wms.local`;

      const res = await request.post('/auth/login', {
        email,
        password: values.password,
      });

      const payload = res?.data;
      if (!payload?.accessToken) {
        throw new Error('登录返回缺少 accessToken');
      }

      message.success('登录成功');
      setToken(payload.accessToken);
      setRefreshToken(payload.refreshToken ?? null);
      setUserInfo({
        id: payload.user?.id ?? '',
        name: payload.user?.name ?? values.username,
        role: payload.user?.role ?? 'OPERATOR',
      });
      setWarehouseId(payload.user?.warehouseId ?? null);
      navigate(from, { replace: true });
    } catch (error: any) {
      message.error(error?.response?.data?.message || error?.message || '账号或密码错误');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className={`ui-modern relative min-h-[100dvh] flex items-center justify-center bg-wms-canvas text-wms-ink p-4 ${className}`}
    >
      {/* Subtle architectural industrial grid backdrop (no external broken images) */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 opacity-25"
        style={{
          backgroundImage:
            'linear-gradient(to right, var(--wms-border) 1px, transparent 1px), linear-gradient(to bottom, var(--wms-border) 1px, transparent 1px)',
          backgroundSize: '40px 40px',
        }}
      />

      {/* Top-right Dual Theme Switch */}
      <button
        type="button"
        onClick={toggleThemeMode}
        className="fixed top-5 right-5 z-20 h-9 px-3 inline-flex items-center gap-2 rounded-[4px] border border-wms-border-strong bg-wms-surface text-[12px] font-semibold text-wms-ink hover:border-wms-accent hover:text-wms-accent transition-colors cursor-pointer"
      >
        {themeMode === 'dark' ? (
          <>
            <SunOutlined className="text-wms-accent" />
            <span>切换浅色模式</span>
          </>
        ) : (
          <>
            <MoonOutlined className="text-wms-accent" />
            <span>切换暗黑模式</span>
          </>
        )}
      </button>

      <div className="relative z-10 w-full max-w-[420px] rounded-[6px] bg-wms-surface border border-wms-border-strong p-8">
        {/* Top Accent Structural Bar */}
        <span
          aria-hidden="true"
          className="absolute top-0 left-0 right-0 h-[3px] rounded-t-[6px] bg-wms-accent"
        />

        <div className="flex flex-col items-center text-center mb-7">
          <div className="mb-4 p-2.5 rounded-[6px] bg-wms-sunken border border-wms-border">
            <img
              src={logoSVG}
              alt="Cherry wms"
              className="h-12 w-auto object-contain block"
            />
          </div>
          <h1 className="m-0 text-[24px] font-bold tracking-tight text-wms-ink">
            Cherry wms
          </h1>
          <p className="m-0 mt-1.5 text-[12px] font-medium text-wms-ink-muted">
            高对比度智能仓储物流作业控制台
          </p>
        </div>

        <Form
          name="login_form"
          className="login-form"
          initialValues={{ remember: true }}
          onFinish={onFinish}
          size="large"
        >
          <Form.Item
            name="username"
            rules={[{ required: true, message: '请输入管理员账号!' }]}
          >
            <Input
              prefix={<UserOutlined className="text-wms-ink-muted" />}
              placeholder="用户名或邮箱"
            />
          </Form.Item>

          <Form.Item
            name="password"
            rules={[{ required: true, message: '请输入密码!' }]}
          >
            <Input.Password
              prefix={<LockOutlined className="text-wms-ink-muted" />}
              type="password"
              placeholder="请输入密码"
            />
          </Form.Item>

          <Form.Item>
            <div className="flex items-center justify-between">
              <Form.Item name="remember" valuePropName="checked" noStyle>
                <Checkbox className="text-wms-ink-secondary">记住我</Checkbox>
              </Form.Item>
              <a
                className="text-[12px] font-medium text-wms-accent hover:text-wms-accent-hover no-underline"
                href=""
                onClick={(e) => {
                  e.preventDefault();
                  message.info('请联系仓库管理员重置账号密码');
                }}
              >
                忘记密码？
              </a>
            </div>
          </Form.Item>

          <Form.Item className="mb-0">
            <Button
              type="primary"
              htmlType="submit"
              className="w-full h-11 text-[14px] font-bold tracking-wider"
              loading={loading}
            >
              登 录
            </Button>
          </Form.Item>
        </Form>

        <div className="mt-6 pt-4 border-t border-wms-border flex items-center justify-between text-[11px] text-wms-ink-muted wms-mono">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-1.5 w-1.5 rounded-full bg-wms-outbound wms-led-pulse" />
            SYSTEM READY
          </span>
          <span>CHERRY LOGISTICS WMS</span>
        </div>
      </div>
    </div>
  );
};

export default Login;
