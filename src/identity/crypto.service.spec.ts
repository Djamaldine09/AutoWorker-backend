import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CryptoService } from './crypto.service';

describe('CryptoService', () => {
  const createService = (key: string) =>
    new CryptoService(
      new ConfigService({ META_TOKEN_ENCRYPTION_KEY: key }),
    );

  it('encrypts and decrypts a Meta access token', () => {
    const accessToken = 'meta-access-token-that-is-not-an-encryption-key';
    const service = createService('a'.repeat(64));
    const encrypted = service.encrypt(accessToken);

    expect(encrypted).not.toContain(accessToken);
    expect(service.decrypt(encrypted)).toBe(accessToken);
  });

  it('accepts whitespace around the configured encryption key', () => {
    const service = createService(`  ${'a'.repeat(64)}\r\n`);
    const accessToken = 'meta-access-token';

    expect(service.decrypt(service.encrypt(accessToken))).toBe(accessToken);
  });

  it('rejects a Meta access token used as the encryption key', () => {
    const service = createService('long-meta-access-token-not-hex');

    expect(() => service.encrypt('meta-access-token')).toThrow(
      ServiceUnavailableException,
    );
    expect(() => service.encrypt('meta-access-token')).toThrow(
      /clé serveur, pas le jeton Meta/,
    );
  });
});
