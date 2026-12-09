import { MerchantPapiService } from './merchant-papi.service';
import type { OrderDocument } from './orders.schema';

describe('MerchantPapiService', () => {
  const order = { _id: 'order1', shopId: 'shop1', currency: 'MGA', totalAmount: 10000, papiOrderReference: 'ref1', papiOrderToken: 'token1' } as unknown as OrderDocument;
  const live = { merchantPaymentReference: 'ref1', currency: 'MGA', amount: 10000, notificationToken: 'token1', linkStatus: 'PAID', paymentStatus: 'SUCCESS', isTestMode: false, papiPaymentReference: 'transaction1' };
  function fixture() {
    const updates = jest.fn().mockReturnValue({ exec: jest.fn().mockResolvedValue({ modifiedCount: 1 }) });
    const indexes = jest.fn().mockResolvedValue('index');
    const svc = new MerchantPapiService({ updateOne: updates, collection: { createIndex: indexes } } as never, {} as never, {} as never, {} as never, {} as never);
    const reconcile = (svc as unknown as { reconcile(order: OrderDocument, link: object): Promise<void> }).reconcile.bind(svc);
    return { reconcile, updates, indexes };
  }
  it('settles only a verified live transaction', async () => {
    const { reconcile, updates, indexes } = fixture();
    await reconcile(order, live);
    expect(indexes).toHaveBeenCalledTimes(2);
    expect(updates.mock.calls[0][0]).toMatchObject({ status: 'pending', paymentStatus: { $ne: 'verified' } });
    expect(updates.mock.calls[0][1].$set).toMatchObject({ status: 'confirmed', paymentStatus: 'verified', paymentReference: 'transaction1' });
  });
  it.each([{ amount: 9999 }, { currency: 'EUR' }, { merchantPaymentReference: 'other' }, { notificationToken: 'wrong' }])('rejects mismatched transactions: %j', async patch => {
    const { reconcile, updates } = fixture();
    await expect(reconcile(order, { ...live, ...patch })).rejects.toThrow();
    expect(updates).not.toHaveBeenCalled();
  });
  it.each([{ isTestMode: true }, { isTestMode: undefined }, { paymentStatus: 'PENDING' }, { linkStatus: 'ACTIVE' }, { papiPaymentReference: undefined }])('never settles incomplete or test payments: %j', async patch => {
    const { reconcile, updates, indexes } = fixture();
    await reconcile(order, { ...live, ...patch });
    expect(indexes).not.toHaveBeenCalled();
    expect(updates.mock.calls[0][1].$set.status).toBeUndefined();
  });
});
