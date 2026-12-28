export type ChannelPlatformCode =
  | 'AMAZON_SP_API'
  | 'TIKTOK_SHOP'
  | 'TEMU'
  | 'WOOCOMMERCE';

export type RegionalCarrierAdapterCode =
  | 'UNIUNI'
  | 'GOFO'
  | 'AUSTRALIA_POST'
  | 'ROYAL_MAIL';

export interface ConnectorAuthField {
  key: string;
  label: string;
  labelZh: string;
  required: boolean;
  secret?: boolean;
  placeholder?: string;
}

export interface ConnectorCapabilityMatrix {
  protocolVersion: string;
  authType:
    | 'OAUTH_LWA'
    | 'HMAC_SHA256'
    | 'MD5_SIGN'
    | 'BASIC_REST'
    | 'BEARER_API_KEY'
    | 'HEADER_API_KEY';
  liveProtocolImplemented: boolean;
  liveCredentialVerified: boolean;
  sandboxSupported: boolean;
  webhooksSupported: boolean;
  multiParcelSupported: boolean;
  platformLabelSupported: boolean;
  rateShopBasis?: 'LIVE_API' | 'CONTRACT_RATE_CARD' | 'HYBRID';
}

export interface ConnectorManifest {
  id: string;
  kind: 'CHANNEL' | 'CARRIER';
  name: string;
  nameZh: string;
  region: string;
  capabilities: string[];
  capabilityMatrix: ConnectorCapabilityMatrix;
  authFields: ConnectorAuthField[];
  sandboxHint: string;
}

export interface ConnectorTestResult {
  ok: boolean;
  mode: 'SANDBOX' | 'LIVE';
  latencyMs: number;
  message: string;
  details?: Record<string, unknown>;
}

export interface ChannelAuthConfig {
  shopDomainOrAppId: string;
  accessToken: string;
  refreshToken?: string;
  webhookSecret?: string;
  appKey?: string;
  appSecret?: string;
  shopCipher?: string;
  clientId?: string;
  clientSecret?: string;
  region?: string;
  baseUrl?: string;
  sandbox?: boolean;
}

export interface CanonicalOrderLine {
  channelSku: string;
  title: string;
  quantity: number;
  unitPrice?: number;
}

export interface CanonicalChannelOrder {
  externalOrderId: string;
  orderRef: string;
  platformChannel: string;
  currency: string;
  shipByDeadlineAt?: string | null;
  recipient: {
    name: string;
    phone?: string;
    email?: string;
    address1: string;
    address2?: string;
    city: string;
    province: string;
    zip: string;
    country: string;
  };
  lines: CanonicalOrderLine[];
  carrier?: string | null;
  trackingNo?: string | null;
  platformLabelPdfBase64?: string | null;
}

export interface CanonicalFbaInboundPlan {
  shipmentId: string;
  shipmentName: string;
  destinationFulfillmentCenterId: string;
  labelPrepType: string;
  status: string;
  items: Array<{
    sellerSku: string;
    fnsku?: string;
    quantityShipped: number;
  }>;
}

export interface ChannelFulfillmentPush {
  externalOrderId: string;
  carrier: string;
  trackingNo: string;
  shippedAtIso?: string;
  packages?: Array<{
    trackingNo: string;
    carrier?: string;
    packageReferenceId?: string;
  }>;
}

export interface ChannelInventoryUpdate {
  channelSku: string;
  availableQty: number;
  warehouseCode?: string;
}

export interface ChannelPullOptions {
  sinceIso?: string;
  limit?: number;
}

export interface WebhookVerificationResult {
  valid: boolean;
  reason?: string;
}

export interface ChannelConnector {
  readonly manifest: ConnectorManifest;
  testConnection(config: ChannelAuthConfig): Promise<ConnectorTestResult>;
  pullOrders(config: ChannelAuthConfig, options?: ChannelPullOptions): Promise<CanonicalChannelOrder[]>;
  pushFulfillment(
    config: ChannelAuthConfig,
    payload: ChannelFulfillmentPush,
  ): Promise<{ accepted: boolean; mode: 'SANDBOX' | 'LIVE'; externalRef?: string; message?: string }>;
  pushInventory(
    config: ChannelAuthConfig,
    updates: ChannelInventoryUpdate[],
  ): Promise<{ updated: number; mode: 'SANDBOX' | 'LIVE'; message?: string }>;
  pullFbaInboundPlans?(config: ChannelAuthConfig): Promise<CanonicalFbaInboundPlan[]>;
  verifyWebhook?(rawBody: string | Buffer, signature: string, secret: string): WebhookVerificationResult;
}

export interface CarrierAuthConfig {
  accountCode: string;
  apiKey: string;
  apiSecret?: string;
  baseUrl?: string;
  region?: string;
  sandbox?: boolean;
}

export interface SdkCarrierAddress {
  name: string;
  company?: string;
  street1: string;
  street2?: string;
  city: string;
  state: string;
  zip: string;
  country: string;
  phone?: string;
  email?: string;
}

export interface SdkCarrierParcel {
  weightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  reference?: string;
}

export interface SdkRateQuoteRequest {
  orderNo: string;
  from: SdkCarrierAddress;
  to: SdkCarrierAddress;
  parcels: SdkCarrierParcel[];
  carrierFilter?: string;
}

export interface SdkRateQuote {
  rateId: string;
  shipmentId?: string;
  carrier: string;
  serviceLevel: string;
  serviceName: string;
  amount: number;
  currency: string;
  estimatedDays: number | null;
  adapter: string;
  rateSource?: 'LIVE_API' | 'CONTRACT_ESTIMATE' | 'SANDBOX';
}

export interface SdkBuyLabelRequest extends SdkRateQuoteRequest {
  serviceLevel?: string;
  rateId?: string;
  shipmentId?: string;
  labelFormat?: 'PDF' | 'ZPL';
}

export interface SdkPurchasedLabel {
  carrier: string;
  serviceLevel?: string;
  trackingNo: string;
  externalShipmentId: string;
  externalRateId?: string;
  labelFormat: 'PDF' | 'ZPL';
  labelPayloadBase64: string;
  labelPayloadText?: string;
  carrierQuotedCost: number | null;
  costCurrency: string | null;
  adapter: string;
}

export interface SdkVoidLabelRequest {
  externalShipmentId: string;
  trackingNo?: string;
  reason?: string;
}

export interface SdkVoidLabelResult {
  status: 'VOIDED' | 'REFUNDED' | 'PENDING';
  refunded: boolean;
  externalRefundId?: string;
  message?: string;
}

export interface CarrierConnector {
  readonly manifest: ConnectorManifest;
  testConnection(config: CarrierAuthConfig): Promise<ConnectorTestResult>;
  rateShop(config: CarrierAuthConfig, req: SdkRateQuoteRequest): Promise<SdkRateQuote[]>;
  buyLabel(config: CarrierAuthConfig, req: SdkBuyLabelRequest): Promise<SdkPurchasedLabel>;
  voidLabel(config: CarrierAuthConfig, req: SdkVoidLabelRequest): Promise<SdkVoidLabelResult>;
}
