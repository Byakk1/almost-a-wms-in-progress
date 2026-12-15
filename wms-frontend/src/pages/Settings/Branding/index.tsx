import React, { useEffect, useState } from 'react';
import { Button, Form, Input, Space } from 'antd';
import request from '../../../utils/request';
import { message } from '../../../utils/feedback';
import { useI18n } from '../../../i18n';
import { V4Card, V4PageHeader } from '../../../components/v4';
import defaultLogo from '../../../assets/logo.svg';
import { applyBrandingUpdate } from '../../../hooks/useBranding';

const BrandingSettingsPage: React.FC = () => {
  const { tr } = useI18n();
  const [form] = Form.useForm();
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<any>({
    brandName: 'Cherry WMS',
    brandSubtitle: 'Global 3PL Fulfillment & Warehouse OS',
    logoUrl: '',
    primaryColor: '#2563EB',
    loginHeadline: 'Cherry WMS Enterprise',
    loginSubtitle: 'Sign in to access your fulfillment operations',
    invoiceFooter: 'Thank you for partnering with Cherry Logistics.',
  });

  useEffect(() => {
    request.get('/branding').then((res: any) => {
      if (res?.data) {
        form.setFieldsValue(res.data);
        setPreview(res.data);
      }
    }).catch(() => {});
  }, [form]);

  const handleSave = async () => {
    const v = await form.validateFields();
    setSaving(true);
    try {
      const res: any = await request.put('/branding', v);
      if (res?.data) {
        setPreview(res.data);
        applyBrandingUpdate(res.data);
      }
      message.success(tr('Whitelabel branding updated', '品牌白标与 Logo 配置已保存'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <V4PageHeader
        title={tr('Whitelabel Logo & Branding', 'Logo 设置与品牌白标配置')}
        subtitle={tr(
          'Customize the platform logo, brand identity, login screen copy, and invoice footer across staff and customer portals.',
          '自定义系统 Logo、品牌名称、登录页文案与账单页脚，实时生效于管理端与客户门户。',
        )}
      />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <V4Card title={tr('Brand Configuration', '品牌参数设置')} className="lg:col-span-2">
          <Form
            form={form}
            layout="vertical"
            onValuesChange={(_, all) => setPreview((p: any) => ({ ...p, ...all }))}
          >
            <Form.Item name="brandName" label={tr('Brand Name', '系统品牌名称')} rules={[{ required: true }]}>
              <Input />
            </Form.Item>
            <Form.Item name="brandSubtitle" label={tr('Brand Subtitle', '副标题')}>
              <Input />
            </Form.Item>
            <Form.Item name="logoUrl" label={tr('Logo URL / Data URI (leave blank for default Cherry SVG)', 'Logo 图片链接或 Base64（留空使用默认 SVG）')}>
              <Input placeholder="https://cdn.example.com/logo.png" />
            </Form.Item>
            <Form.Item name="primaryColor" label={tr('Primary Accent Color', '主题主色 (Hex)')}>
              <Input placeholder="#2563EB" />
            </Form.Item>
            <Form.Item name="loginHeadline" label={tr('Login Screen Headline', '登录页主标题')}>
              <Input />
            </Form.Item>
            <Form.Item name="loginSubtitle" label={tr('Login Screen Subtitle', '登录页副标题')}>
              <Input />
            </Form.Item>
            <Form.Item name="invoiceFooter" label={tr('Default Invoice Footer', '默认账单页脚说明')}>
              <Input.TextArea rows={2} />
            </Form.Item>
            <Form.Item name="supportEmail" label={tr('Support Email', '客服支持邮箱')}>
              <Input placeholder="support@cherrywms.example" />
            </Form.Item>
            <Space>
              <Button type="primary" loading={saving} onClick={() => void handleSave()}>
                {tr('Save Branding Settings', '保存白标设置')}
              </Button>
            </Space>
          </Form>
        </V4Card>

        <V4Card title={tr('Live Brand Preview', '实时预览')}>
          <div className="space-y-4 rounded-xl border border-slate-200 p-5 dark:border-slate-700">
            <div className="flex items-center gap-3">
              <img
                src={preview.logoUrl || defaultLogo}
                alt="Brand Logo"
                className="h-10 w-10 rounded-lg object-contain"
              />
              <div>
                <div className="text-base font-bold" style={{ color: preview.primaryColor || '#2563EB' }}>
                  {preview.brandName || 'Cherry WMS'}
                </div>
                <div className="text-xs text-v4-muted">{preview.brandSubtitle}</div>
              </div>
            </div>
            <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800/60">
              <div className="font-semibold">{preview.loginHeadline}</div>
              <div className="text-xs text-v4-muted">{preview.loginSubtitle}</div>
            </div>
            <div className="border-t border-slate-200 pt-3 text-xs text-v4-muted dark:border-slate-700">
              <div><strong>{tr('Invoice Footer:', '账单页脚：')}</strong> {preview.invoiceFooter}</div>
              {preview.supportEmail && <div><strong>{tr('Support:', '支持邮箱：')}</strong> {preview.supportEmail}</div>}
            </div>
          </div>
        </V4Card>
      </div>
    </div>
  );
};

export default BrandingSettingsPage;
