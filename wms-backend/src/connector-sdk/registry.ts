import type { CarrierConnector, ChannelConnector, ConnectorManifest } from './types';
import { AmazonSpApiConnector } from './channels/amazon-sp-api';
import { TikTokShopConnector } from './channels/tiktok-shop';
import { TemuConnector } from './channels/temu';
import { WooCommerceConnector } from './channels/woocommerce';
import { UniUniCarrierConnector } from './carriers/uniuni';
import { GoFoCarrierConnector } from './carriers/gofo';
import { AustraliaPostCarrierConnector } from './carriers/australia-post';
import { RoyalMailCarrierConnector } from './carriers/royal-mail';

export class ConnectorRegistry {
  private readonly channels = new Map<string, ChannelConnector>();
  private readonly carriers = new Map<string, CarrierConnector>();

  registerChannel(connector: ChannelConnector): this {
    this.channels.set(connector.manifest.id.toUpperCase(), connector);
    return this;
  }

  registerCarrier(connector: CarrierConnector): this {
    this.carriers.set(connector.manifest.id.toUpperCase(), connector);
    return this;
  }

  getChannel(id: string): ChannelConnector | undefined {
    return this.channels.get(String(id || '').trim().toUpperCase());
  }

  getCarrier(id: string): CarrierConnector | undefined {
    return this.carriers.get(String(id || '').trim().toUpperCase());
  }

  hasChannel(id: string): boolean {
    return this.channels.has(String(id || '').trim().toUpperCase());
  }

  hasCarrier(id: string): boolean {
    return this.carriers.has(String(id || '').trim().toUpperCase());
  }

  listChannelManifests(): ConnectorManifest[] {
    return [...this.channels.values()].map((c) => c.manifest);
  }

  listCarrierManifests(): ConnectorManifest[] {
    return [...this.carriers.values()].map((c) => c.manifest);
  }

  listAllManifests(): ConnectorManifest[] {
    return [...this.listChannelManifests(), ...this.listCarrierManifests()];
  }
}

export function createDefaultConnectorRegistry(): ConnectorRegistry {
  return new ConnectorRegistry()
    .registerChannel(new AmazonSpApiConnector())
    .registerChannel(new TikTokShopConnector())
    .registerChannel(new TemuConnector())
    .registerChannel(new WooCommerceConnector())
    .registerCarrier(new UniUniCarrierConnector())
    .registerCarrier(new GoFoCarrierConnector())
    .registerCarrier(new AustraliaPostCarrierConnector())
    .registerCarrier(new RoyalMailCarrierConnector());
}
