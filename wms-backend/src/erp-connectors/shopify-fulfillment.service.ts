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
        sourceChannelOrderIds: true,
        carrier: true,
        trackingNo: true,
        status: true,
        boxes: {
          select: { trackingNo: true, courier: true },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!order) {
      return { pushed: false, skipped: true, reason: '出库单不存在' };
    }
    assertWarehouseAccess(order.warehouseId);
    const platform = String(order.platformCode || '').trim().toUpperCase();
    const sourceRefs = Array.isArray((order as any).sourceChannelOrderIds)
      ? ((order as any).sourceChannelOrderIds as Array<{
          orderId?: string;
          orderNo?: string;
          customerRef?: string | null;
          platformRef?: string | null;
          platformChannel?: string | null;
        }>)
      : [];
    // Resolve all upstream external order IDs (supports PRD-406 merged multi-order & split child pushback)
    const externalOrderIds = Array.from(
      new Set(
        [
          ...(sourceRefs
            .map((r) => String(r.platformRef || r.customerRef || '').trim())
            .filter(Boolean)),
          ...(order.platformRef ? [String(order.platformRef).trim()] : []),
        ].filter(Boolean),
      ),
    );
    if (!platform || externalOrderIds.length === 0) {
      return { pushed: false, skipped: true, reason: '非外部电商渠道订单，跳过回传' };
    }
    const rawBoxes = Array.isArray((order as any).boxes) ? (order as any).boxes : [];
    const boxPackages = rawBoxes
      .map((b: any, idx: number) => ({
        trackingNo: String(b?.trackingNo ?? '').trim(),
        carrier: String(b?.courier || order.carrier || 'Other').trim(),
        packageReferenceId: String(idx + 1),
      }))
      .filter((b: any) => Boolean(b.trackingNo));
    const effectiveTrackingNo = order.trackingNo || boxPackages[0]?.trackingNo || '';
    if (!effectiveTrackingNo) {
      return { pushed: false, skipped: true, reason: '出库单缺少跟踪号' };
    }
    const packages =
      boxPackages.length > 0
        ? boxPackages
        : [{ trackingNo: effectiveTrackingNo, carrier: order.carrier || 'Other', packageReferenceId: '1' }];

    if (platform !== 'SHOPIFY') {
      return this.pushSdkChannelFulfillment(
        {
          id: order.id,
          orderNo: order.orderNo,
          customerId: order.customerId,
          platform,
          platformRef: externalOrderIds[0],
          externalOrderIds,
          carrier: order.carrier,
          trackingNo: effectiveTrackingNo,
          packages,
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

    const trackingNumbers = Array.from(new Set(packages.map((p) => p.trackingNo).filter(Boolean)));
    const shopifyFulfillmentIds: string[] = [];

    try {
      for (const shopifyOrderId of externalOrderIds) {
        // 1. Fetch open fulfillment orders for each upstream Shopify order ID (supports merged orders)
        const foResp = await safeExternalFetch(
          `${base}/orders/${encodeURIComponent(shopifyOrderId)}/fulfillment_orders.json`,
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
          continue;
        }

        // 2. Create fulfillment with tracking_info (incl. multi-parcel numbers) + notify_customer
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
                  number: effectiveTrackingNo,
                  ...(trackingNumbers.length > 1 ? { numbers: trackingNumbers } : {}),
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
        if (fulJson.fulfillment?.id) {
          shopifyFulfillmentIds.push(String(fulJson.fulfillment.id));
        }
      }

      if (shopifyFulfillmentIds.length === 0) {
        return {
          pushed: false,
          skipped: true,
          shopDomain: domain,
          reason: 'Shopify 订单无可履约的 FulfillmentOrder（可能已发货）',
        };
      }

      const shopifyFulfillmentId = shopifyFulfillmentIds[0];

      await this.opLog.log({
        entityType: 'OUTBOUND_ORDER',
        entityId: order.id,
        action: 'SHOPIFY_FULFILLMENT_PUSHED',
        afterData: {
          shopDomain: domain,
          platformRef: order.platformRef,
          targetExternalIds: externalOrderIds,
          trackingNo: effectiveTrackingNo,
          trackingNumbers,
          carrier: order.carrier,
          shopifyFulfillmentId: shopifyFulfillmentId ?? null,
          shopifyFulfillmentIds,
        },
        description: `已回传运单号 ${effectiveTrackingNo}（${trackingNumbers.length} 箱 / ${externalOrderIds.length} 张上游单）至 Shopify 店铺 ${domain}`,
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
      externalOrderIds?: string[];
      carrier: string | null;
      trackingNo: string;
      packages?: Array<{ trackingNo: string; carrier?: string; packageReferenceId?: string }>;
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
    const targetExternalIds =
      order.externalOrderIds && order.externalOrderIds.length > 0
        ? order.externalOrderIds
        : [order.platformRef];

    try {
      const pushedRefs: string[] = [];
      let lastMode: 'SANDBOX' | 'LIVE' = 'LIVE';
      for (const extId of targetExternalIds) {
        const res = await connector.pushFulfillment(
          {
            shopDomainOrAppId: app.shopDomainOrAppId,
            accessToken,
            webhookSecret,
          },
          {
            externalOrderId: extId,
            trackingNo: order.trackingNo,
            carrier: order.carrier || 'Other',
            shippedAtIso: new Date().toISOString(),
            packages: order.packages,
          },
        );
        lastMode = res.mode;
        if (res.accepted) {
          pushedRefs.push(res.externalRef ?? extId);
        }
      }

      await this.opLog.log({
        entityType: 'OUTBOUND_ORDER',
        entityId: order.id,
        action: 'CHANNEL_FULFILLMENT_PUSHED',
        afterData: {
          platform: order.platform,
          shopDomain: app.shopDomainOrAppId,
          platformRef: order.platformRef,
          targetExternalIds,
          trackingNo: order.trackingNo,
          packageCount: order.packages?.length ?? 1,
          carrier: order.carrier,
          externalRef: pushedRefs.join(',') || null,
          mode: lastMode,
        },
        description: `已回传运单号 ${order.trackingNo}（${order.packages?.length ?? 1} 箱 / ${targetExternalIds.length} 张上游单）至 ${order.platform}（${app.shopDomainOrAppId}）`,
        operatorId: actor?.sub,
      });

      return {
        pushed: pushedRefs.length > 0,
        platform: order.platform,
        shopDomain: app.shopDomainOrAppId,
        externalRef: pushedRefs[0],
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
