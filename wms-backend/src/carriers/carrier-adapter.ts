import { createHash } from 'node:crypto';

export interface LabelRequest {
  orderNo: string;
  carrier: string;
  recipientName: string;
  recipientAddress: string;
  recipientProvince: string;
  recipientZip: string;
  recipientCountry: string;
  weightKg: number;
}

export interface LabelResult {
  carrier: string;
  trackingNo: string;
  labelFormat: 'ZPL' | 'HTML';
  labelPayload: string;
  adapter: string;
}

export interface CarrierAdapter {
  readonly name: string;
  createLabel(req: LabelRequest): Promise<LabelResult>;
}

/**
 * P2-03: Built-in deterministic sandbox carrier adapter (used until live carrier API
 * credentials such as Canada Post / UPS / FedEx / Australia Post are configured).
 */
export class SandboxCarrierAdapter implements CarrierAdapter {
  readonly name = 'SANDBOX_LOCAL';

  async createLabel(req: LabelRequest): Promise<LabelResult> {
    const carrierCode = req.carrier.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 6) || 'GEN';
    const digest = createHash('sha256')
      .update(`${req.orderNo}|${carrierCode}|${req.recipientZip}`)
      .digest('hex')
      .slice(0, 10)
      .toUpperCase();
    const trackingNo = `TRK-${carrierCode}-${digest}`;
    const zpl = [
      '^XA',
      `^FO40,30^A0N,36,36^FD${carrierCode} SHIPPING LABEL^FS`,
      `^FO40,80^A0N,26,26^FDOrder: ${req.orderNo}^FS`,
      `^FO40,115^A0N,26,26^FDTo: ${req.recipientName} (${req.recipientProvince} ${req.recipientZip} ${req.recipientCountry})^FS`,
      `^FO40,150^A0N,24,24^FDAddr: ${req.recipientAddress}^FS`,
      `^FO40,185^A0N,24,24^FDWeight: ${req.weightKg.toFixed(3)} kg^FS`,
      `^FO40,230^BY2^BCN,80,Y,N,N^FD${trackingNo}^FS`,
      '^XZ',
    ].join('\n');

    return {
      carrier: req.carrier,
      trackingNo,
      labelFormat: 'ZPL',
      labelPayload: zpl,
      adapter: this.name,
    };
  }
}
