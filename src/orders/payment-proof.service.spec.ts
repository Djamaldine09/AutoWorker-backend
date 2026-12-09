import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import type { Model } from 'mongoose';
import type { OrderDocument } from './orders.schema';
import { PaymentProofService } from './payment-proof.service';

type Receipt = { reference: string | null; amount: number | null; currency: 'EUR' | 'MGA' | null; provider: string | null; success: boolean };
type Checks = { matches(order: OrderDocument, receipt: Receipt): boolean; verifyWithProvider(order: OrderDocument, receipt: Receipt): Promise<string | null> };

describe('PaymentProofService verification', () => {
  const order = { _id: new Types.ObjectId(), shopId: 'shop1', totalAmount: 1945, currency: 'EUR' } as unknown as OrderDocument;
  const receipt: Receipt = { reference: 'TX-001', amount: 1945, currency: 'EUR', provider: 'merchant', success: true };
  const settled = {
    status: 'settled', recipientVerified: true, shopId: order.shopId, orderId: String(order._id),
    reference: receipt.reference, transactionId: 'provider-tx-001', amount: 1945, currency: 'EUR', paidAt: new Date().toISOString(),
  };
  const instance = (configured = true) => new PaymentProofService(
    {} as Model<OrderDocument>, { get: (key: string) => configured ? key.endsWith('URL') ? 'https://verify.example.invalid' : 'test-token' : undefined } as ConfigService,
  ) as unknown as Checks;
  afterEach(() => jest.restoreAllMocks());

  it('requires an exact amount, currency and transaction reference', () => {
    const svc = instance();
    expect(svc.matches(order, receipt)).toBe(true);
    expect(svc.matches(order, { ...receipt, amount: 1900 })).toBe(false);
    expect(svc.matches(order, { ...receipt, currency: 'MGA' })).toBe(false);
    expect(svc.matches(order, { ...receipt, reference: null })).toBe(false);
  });

  it('never confirms based on the image alone', async () => {
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    await expect(instance(false).verifyWithProvider(order, receipt)).resolves.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('accepts a settlement from the trusted adapter only when all fields match', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(settled)));
    await expect(instance().verifyWithProvider(order, receipt)).resolves.toMatch(/^[a-f0-9]{64}$/);
  });

  it.each([
    { recipientVerified: false }, { status: 'pending' }, { shopId: 'other' },
    { orderId: 'other' }, { amount: 1900 }, { currency: 'MGA' }, { reference: 'other' },
    { paidAt: '2020-01-01T00:00:00Z' }, { transactionId: null },
  ])('rejects a nonmatching settlement: %j', async (patch) => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ ...settled, ...patch })));
    await expect(instance().verifyWithProvider(order, receipt)).resolves.toBeNull();
  });
});
