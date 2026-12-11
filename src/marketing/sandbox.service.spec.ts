import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { SandboxService } from './sandbox.service';

jest.mock('axios');
const get = jest.mocked(axios.get);
describe('SandboxService', () => {
  const values: Record<string, string> = {
    META_ADS_READ_ENABLED: 'true', META_ADS_LIVE_ENABLED: 'false',
    META_ADS_SANDBOX_ACCESS_TOKEN: 'test-token', META_ADS_SANDBOX_ACCOUNT_ID: '123',
    META_ADS_GRAPH_API_VERSION: 'v21.0', META_APP_SECRET: 'test-secret',
  };
  const service = (overrides: Record<string, string> = {}) => new SandboxService(new ConfigService({ ...values, ...overrides }));
  beforeEach(() => jest.resetAllMocks());
  it('reads the configured account without returning credentials', async () => {
    get.mockResolvedValueOnce({ data: { id: 'act_123', currency: 'USD' } });
    const result = await service().status();
    expect(result).toMatchObject({ connected: true, accountId: 'act_123', writesEnabled: false, sandboxVerified: false });
    expect(JSON.stringify(result)).not.toContain('test-token');
    expect(get).toHaveBeenCalledWith('https://graph.facebook.com/v21.0/act_123', expect.objectContaining({ maxRedirects: 0 }));
  });
  it.each([{ META_ADS_LIVE_ENABLED: 'true' }, { META_ADS_READ_ENABLED: 'false' }, { META_ADS_SANDBOX_ACCOUNT_ID: '../me' }])('rejects unsafe configuration %p', async patch => {
    await expect(service(patch).status()).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
  });
  it('rejects mismatched account', async () => {
    get.mockResolvedValueOnce({ data: { id: 'act_456' } });
    await expect(service().status()).rejects.toThrow();
  });
  it('sanitizes upstream errors', async () => {
    get.mockRejectedValueOnce(new Error('test-token'));
    await expect(service().status()).rejects.toThrow('Lecture Meta impossible');
  });
  it('lists campaigns through GET only', async () => {
    get.mockResolvedValueOnce({ data: { id: 'act_123' } }).mockResolvedValueOnce({ data: { data: [{ id: '1', name: 'test' }], paging: { next: 'secret-url' } } });
    const result = await service().campaigns();
    expect(result).toMatchObject({ writesEnabled: false, campaigns: [{ id: '1', name: 'test' }], hasMore: true });
    expect(JSON.stringify(result)).not.toContain('secret-url');
    expect(get).toHaveBeenCalledTimes(2);
  });
});
