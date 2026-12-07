import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import type { RawBodyRequest } from '@nestjs/common';
import type { Request } from 'express';
import { createHmac } from 'node:crypto';
import { AiService } from '../ai/ai.service';
import { PlatformService } from '../identity/platform.service';
import { ProductService } from '../products/products.service';
import { WebhookController } from './webhook.controller';

describe('WebhookController', () => {
  let controller: WebhookController;
  const appSecret = 'test-meta-app-secret';
  const rawBody = Buffer.from(
    '{"object":"page","entry":[{"id":"test-page"}]}',
  );
  const payload = { object: 'page', entry: [{ id: 'test-page' }] };
  const configService = {
    get: jest.fn((key: string) =>
      key === 'META_APP_SECRET' ? appSecret : undefined,
    ),
  };
  const aiService = { generateCustomerReply: jest.fn() };
  const productService = { findByLinkedPostId: jest.fn() };
  const platformService = {
    findShopByMetaPageId: jest.fn().mockResolvedValue(null),
    getMetaAccessToken: jest.fn(),
    recordWebhook: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    configService.get.mockImplementation((key: string) =>
      key === 'META_APP_SECRET' ? appSecret : undefined,
    );
    platformService.findShopByMetaPageId.mockResolvedValue(null);

    const module: TestingModule = await Test.createTestingModule({
      controllers: [WebhookController],
      providers: [
        { provide: ConfigService, useValue: configService },
        { provide: AiService, useValue: aiService },
        { provide: ProductService, useValue: productService },
        { provide: PlatformService, useValue: platformService },
      ],
    }).compile();

    controller = module.get<WebhookController>(WebhookController);
  });

  function createRequest(body?: Buffer): RawBodyRequest<Request> {
    return { rawBody: body } as RawBodyRequest<Request>;
  }

  function sign(body: Buffer): string {
    return `sha256=${createHmac('sha256', appSecret).update(body).digest('hex')}`;
  }

  it('accepts a valid signature and processes the payload', async () => {
    await expect(
      controller.handleWebhook(createRequest(rawBody), sign(rawBody), payload),
    ).resolves.toEqual({ status: 'received' });
    expect(platformService.findShopByMetaPageId).toHaveBeenCalledWith('test-page');
  });

  it('rejects a missing signature before processing the payload', async () => {
    await expect(
      controller.handleWebhook(createRequest(rawBody), undefined, payload),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(platformService.findShopByMetaPageId).not.toHaveBeenCalled();
  });

  it('rejects an invalid signature before processing the payload', async () => {
    await expect(
      controller.handleWebhook(
        createRequest(rawBody),
        `sha256=${'0'.repeat(64)}`,
        payload,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(platformService.findShopByMetaPageId).not.toHaveBeenCalled();
  });

  it('rejects a missing raw body', async () => {
    await expect(
      controller.handleWebhook(createRequest(), sign(rawBody), payload),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('fails closed when the Meta app secret is not configured', async () => {
    configService.get.mockReturnValue(undefined);
    await expect(
      controller.handleWebhook(createRequest(rawBody), sign(rawBody), payload),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(platformService.findShopByMetaPageId).not.toHaveBeenCalled();
  });

  it('is defined', () => {
    expect(controller).toBeDefined();
  });
});
