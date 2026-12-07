import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

@Injectable()
export class CryptoService {
  constructor(private readonly configService: ConfigService) {}

  encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.getKey(), iv);
    const ciphertext = Buffer.concat([
      cipher.update(value, 'utf8'),
      cipher.final(),
    ]);

    return [
      iv.toString('base64url'),
      cipher.getAuthTag().toString('base64url'),
      ciphertext.toString('base64url'),
    ].join('.');
  }

  decrypt(value: string): string {
    const [encodedIv, encodedTag, encodedCiphertext] = value.split('.');
    if (!encodedIv || !encodedTag || !encodedCiphertext) {
      throw new Error('Le jeton Meta chiffré est invalide.');
    }

    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.getKey(),
      Buffer.from(encodedIv, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(encodedTag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(encodedCiphertext, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  }

  private getKey(): Buffer {
    const keyHex = this.configService
      .get<string>('META_TOKEN_ENCRYPTION_KEY')
      ?.trim();
    if (!keyHex || !/^[a-f0-9]{64}$/i.test(keyHex)) {
      throw new ServiceUnavailableException(
        'META_TOKEN_ENCRYPTION_KEY est une clé serveur, pas le jeton Meta. Configurez une clé de 64 caractères hexadécimaux (voir la commande dans le README), puis redémarrez le backend.',
      );
    }
    return Buffer.from(keyHex, 'hex');
  }
}
