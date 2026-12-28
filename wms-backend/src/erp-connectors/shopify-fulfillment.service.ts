import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { OperationLogService } from '../common/operation-log.service';
import { decryptSecret } from '../common/crypto-box';
import { assertWarehouseAccess } from '../common/warehouse-scope';
import { assertValidShopifyDomain, safeExternalFetch } from '../common/safe-http.util';
import { createDefaultConnectorRegistry } from '../connector-sdk';

const SHOPIFY_API_VERSION = '2025-01';
const DEFAULT_TIMEOUT_MS = 15_000;

export interface ShopifyFulfillmentPushResult {
  pushed: boolean;
  skipped?: boolean;
  reason?: string;
  platform?: string;
  shopDomain?: string;
  shopifyFulfillmentId?: string;
  externalRef?: string;
}

/**
 * Standalone, zero-cycle service that pushes shipment tracking back to upstream
 * e-commerce channels when an outbound order ships:
 * - SHOPIFY: native Admin REST API (`fulfillment_orders` -> `fulfillments.json`)
 * - WOOCOMMERCE & Connector SDK channels: `connector.pushFulfillment(...)`
 */
@Injectable()
export class ShopifyFulfillmentService {
  private readonly logger = new Logger(ShopifyFulfillmentService.name);
  private readonly sdkRegistry = createDefaultConnectorRegistry();

  constructor(
    private readonly prisma: PrismaService,
    private readonly opLog: OperationLogService,
  ) {}

  async pushOrderFulfillment(
    orderId: string,
    actor?: { sub?: string },
  ): Promise<ShopifyFulfillmentPushResult> {
    if (!this.prisma.erpIntegrationApp?.findFirst) {
      return { pushed: false, skipped: true, reason: 'ErpIntegrationApp unavailable' };
    }

    const order = await this.prisma.outboundOrder.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderNo: true,
        warehouseId: true,
        customerId: true,
        platformCode: true,
        platformRef: true,
        carrier: true,
        trackingNo: true,
        status: true,
      },
    });
    if (!order) {
      return { pushed: false, skipped: true, reason: '出库单不存在' };
    }
    assertWarehouseAccess(order.warehouseId);
    const platform = String(order.platformCode || '').trim().toUpperCase();
    if (!platform || !order.platformRef) {
      return { pushed: false, skipped: true, reason: '非外部电商渠道订单，跳过回传' };
    }
    if (!order.trackingNo) {
      return { pushed: false, skipped: true, reason: '出库单缺少跟踪号' };
    }

    if (platform !== 'SHOPIFY') {
      return this.pushSdkChannelFulfillment(
        {
          id: order.id,
          orderNo: order.orderNo,
          customerId: order.customerId,
          platform,
          platformRef: order.platformRef,
          carrier: order.carrier,
          trackingNo: order.trackingNo,
        },
        actor,
      );
    }

    const app = await this.prisma.erpIntegrationApp.findFirst({
      where: {
        customerId: order.customerId,
        platform: 'SHOPIFY',
        status: 'ACTIVE',
      },
      orderBy: { updatedAt: 'desc' },
    });
    if (!app || !app.encryptedCredentials) {
      return { pushed: false, skipped: true, reason: '未配置有效的 Shopify 店铺授权' };
    }

    const accessToken = decryptSecret(app.encryptedCredentials);
    const domain = assertValidShopifyDomain(app.shopDomainOrAppId);
    const base = `https://${domain}/admin/api/${SHOPIFY_API_VERSION}`;
    const headers: Record<string, string> = {
      'X-Shopify-Access-Token': accessToken,
      'Content-Type': 'application/json',
    };

    try {
      // 1. Fetch open fulfillment orders for this Shopify order ID
      const foResp = await safeExternalFetch(
        `${base}/orders/${encodeURIComponent(order.platformRef)}/fulfillment_orders.json`,
        { method: 'GET', headers },
        { timeoutMs: DEFAULT_TIMEOUT_MS, allowedHostSuffixes: ['myshopify.com'] },
      );
      if (foResp.status === 401 || foResp.status === 403) {
        await this.prisma.erpIntegrationApp.update({
          where: { id: app.id },
          data: { status: 'AUTH_EXPIRED', lastError: `Shopify HTTP ${foResp.status} during fulfillment push` },
        });
        throw new Error(`Shopify 授权已失效 (HTTP ${foResp.status})`);
      }
      if (!foResp.ok) {
        throw new Error(`查询 Shopify fulfillment_orders 失败 (HTTP ${foResp.status})`);
      }
      const foJson = (await foResp.json()) as {
        fulfillment_orders?: Array<{ id: number | string; status?: string }>;
      };
      const openFos = (foJson.fulfillment_orders ?? []).filter(
        (f) => !f.status || ['open', 'in_progress'].includes(String(f.status).toLowerCase()),
      );
      if (openFos.length === 0) {
        return {
          pushed: false,
          skipped: true,
          shopDomain: domain,
          reason: 'Shopify 订单无可履约的 FulfillmentOrder（可能已发货）',
        };
      }

      // 2. Create fulfillment with tracking_info + notify_customer
      const fulResp = await safeExternalFetch(
        `${base}/fulfillments.json`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            fulfillment: {
              line_items_by_fulfillment_order: openFos.map((f) => ({
                fulfillment_order_id: f.id,
              })),
              tracking_info: {
                number: order.trackingNo,
                company: order.carrier || 'Other',
              },
              notify_customer: true,
            },
          }),
        },
        { timeoutMs: DEFAULT_TIMEOUT_MS, allowedHostSuffixes: ['myshopify.com'] },
      );
      if (!fulResp.ok) {
        const errText = (await fulResp.text()).slice(0, 240);
        throw new Error(`回传 Shopify 运单号失败 (HTTP ${fulResp.status}): ${errText}`);
      }
      const fulJson = (await fulResp.json()) as { fulfillment?: { id?: number | string } };
      const shopifyFulfillmentId = fulJson.fulfillment?.id ? String(fulJson.fulfillment.id) : undefined;

      await this.opLog.log({
        entityType: 'OUTBOUND_ORDER',
        entityId: order.id,
        action: 'SHOPIFY_FULFILLMENT_PUSHED',
        afterData: {
          shopDomain: domain,
          platformRef: order.platformRef,
          trackingNo: order.trackingNo,
          carrier: order.carrier,
          shopifyFulfillmentId: shopifyFulfillmentId ?? null,
        },
        description: `已回传运单号 ${order.trackingNo} 至 Shopify 店铺 ${domain}`,
        operatorId: actor?.sub,
      });

      return {
        pushed: true,
        shopDomain: domain,
        shopifyFulfillmentId,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Shopify fulfillment push failed for order ${order.orderNo}: ${msg}`);
      await this.prisma.erpIntegrationApp.update({
        where: { id: app.id },
        data: { lastError: msg.slice(0, 400) },
      });
      await this.opLog.log({
        entityType: 'OUTBOUND_ORDER',
        entityId: order.id,
        action: 'SHOPIFY_FULFILLMENT_FAILED',
        afterData: { shopDomain: domain, platformRef: order.platformRef, error: msg.slice(0, 300) },
        description: `Shopify 发货回传失败（${order.orderNo}）：${msg.slice(0, 200)}`,
        operatorId: actor?.sub,
      });
      return {
        pushed: false,
        platform: 'SHOPIFY',
        shopDomain: domain,
        reason: msg,
      };
    }
  }

  private async pushSdkChannelFulfillment(
    order: {
      id: string;
      orderNo: string;
      customerId: string;
      platform: string;
      platformRef: string;
      carrier: string | null;
      trackingNo: string;
    },
    actor?: { sub?: string },
  ): Promise<ShopifyFulfillmentPushResult> {
    const channelId = order.platform === 'TEMU_SEMI' ? 'TEMU' : order.platform;
    const connector = this.sdkRegistry.getChannel(channelId);
    if (!connector || !connector.pushFulfillment) {
      return {
        pushed: false,
        skipped: true,
        platform: order.platform,
        reason: `平台 ${order.platform} 未支持发货运单号回传`,
      };
    }

    const app = await this.prisma.erpIntegrationApp.findFirst({
      where: {
        customerId: order.customerId,
        platform: { in: [order.platform, channelId] },
        status: 'ACTIVE',
      },
      orderBy: { updatedAt: 'desc' },
    });
    if (!app || !app.encryptedCredentials) {
      return {
        pushed: false,
        skipped: true,
        platform: order.platform,
        reason: `未配置有效的 ${order.platform} 店铺授权`,
      };
    }

    const accessToken = decryptSecret(app.encryptedCredentials);
    const webhookSecret = app.webhookSecretEncrypted
      ? decryptSecret(app.webhookSecretEncrypted)
      : undefined;

    try {
      const res = await connector.pushFulfillment(
        {
          shopDomainOrAppId: app.shopDomainOrAppId,
          accessToken,
          webhookSecret,
        },
        {
          externalOrderId: order.platformRef,
          trackingNo: order.trackingNo,
          carrier: order.carrier || 'Other',
          shippedAtIso: new Date().toISOString(),
        },
      );

      await this.opLog.log({
        entityType: 'OUTBOUND_ORDER',
        entityId: order.id,
        action: 'CHANNEL_FULFILLMENT_PUSHED',
        afterData: {
          platform: order.platform,
          shopDomain: app.shopDomainOrAppId,
          platformRef: order.platformRef,
          trackingNo: order.trackingNo,
          carrier: order.carrier,
          externalRef: res.externalRef ?? null,
          mode: res.mode,
        },
        description: `已回传运单号 ${order.trackingNo} 至 ${order.platform}（${app.shopDomainOrAppId}）`,
        operatorId: actor?.sub,
      });

      return {
        pushed: Boolean(res.accepted),
        platform: order.platform,
        shopDomain: app.shopDomainOrAppId,
        externalRef: res.externalRef,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`${order.platform} fulfillment push failed for order ${order.orderNo}: ${msg}`);
      await this.prisma.erpIntegrationApp.update({
        where: { id: app.id },
        data: { lastError: msg.slice(0, 400) },
      });
      await this.opLog.log({
        entityType: 'OUTBOUND_ORDER',
        entityId: order.id,
        action: 'CHANNEL_FULFILLMENT_FAILED',
        afterData: {
          platform: order.platform,
          shopDomain: app.shopDomainOrAppId,
          platformRef: order.platformRef,
          error: msg.slice(0, 300),
        },
        description: `${order.platform} 发货回传失败（${order.orderNo}）：${msg.slice(0, 200)}`,
        operatorId: actor?.sub,
      });
      return {
        pushed: false,
        platform: order.platform,
        shopDomain: app.shopDomainOrAppId,
        reason: msg,
      };
    }
  }
}
