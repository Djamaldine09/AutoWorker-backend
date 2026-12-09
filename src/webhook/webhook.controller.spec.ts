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
import { CommentsService } from '../comments/comments.service';
import { MetaImportService } from '../meta-import/meta-import.service';
import { MetaDirectMessageDedupService } from './meta-direct-message-dedup.service';
import axios from 'axios';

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
  const aiService = { generateCustomerReply: jest.fn(), handlePaymentImage: jest.fn() };
  const receivedIds = new Set<string>();
  const receipts = {
    create: jest.fn(async (value: { _id: string }) => {
      if (receivedIds.has(value._id)) throw { code: 11000 };
      receivedIds.add(value._id);
      return value;
    }),
    updateOne: jest.fn(() => ({ exec: async () => ({ modifiedCount: 1 }) })),
  };
  const dedup = new MetaDirectMessageDedupService(receipts as unknown as ConstructorParameters<typeof MetaDirectMessageDedupService>[0]);
  const productService = { findByLinkedPostId: jest.fn() };
  const platformService = {
    findShopByMetaPageId: jest.fn<Promise<{ _id: string } | null>, [string, string]>().mockResolvedValue(null),
    getMetaAccessToken: jest.fn(),
    recordWebhook: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    receivedIds.clear();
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
        { provide: MetaImportService, useValue: {} },
        { provide: CommentsService, useValue: {} },
        { provide: MetaDirectMessageDedupService, useValue: dedup },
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
    expect(platformService.findShopByMetaPageId).toHaveBeenCalledWith('test-page', 'facebook');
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

  it('processes a repeated message ID once, even on concurrent webhook deliveries', async () => {
    platformService.findShopByMetaPageId.mockResolvedValue({ _id: 'shop' });
    platformService.getMetaAccessToken.mockResolvedValue('access-token');
    aiService.generateCustomerReply.mockResolvedValue('Bonjour');
    const send = jest.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    try {
      const dm = { object: 'page', entry: [{ id: 'test-page', messaging: [
        { sender: { id: 'customer' }, message: { mid: 'message-1', text: 'Bonjour' } },
      ] }] };
      const body = Buffer.from(JSON.stringify(dm));
      await Promise.all([
        controller.handleWebhook(createRequest(body), sign(body), dm),
        controller.handleWebhook(createRequest(body), sign(body), dm),
      ]);
      expect(aiService.generateCustomerReply).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledTimes(1);
      // Identical content with another Meta ID is a separate customer message.
      dm.entry[0].messaging[0].message.mid = 'message-2';
      const second = Buffer.from(JSON.stringify(dm));
      await controller.handleWebhook(createRequest(second), sign(second), dm);
      expect(aiService.generateCustomerReply).toHaveBeenCalledTimes(2);
      expect(send).toHaveBeenCalledTimes(2);
    } finally {
      send.mockRestore();
    }
  });

  it('is defined', () => {
    expect(controller).toBeDefined();
  });
});
