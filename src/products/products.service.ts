import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { Product } from './product.schema';
import type { ProductDocument } from './product.schema';

export interface CreateProductInput {
  shopId: string;
  name: string;
  price: number;
  currency?: 'EUR' | 'MGA';
  stockQuantity?: number;
  linkedPostIds?: string[];
}

export interface UpdateProductInput {
  name?: string;
  price?: number;
  currency?: 'EUR' | 'MGA';
  stockQuantity?: number;
  linkedPostIds?: string[];
}

@Injectable()
export class ProductService {
  constructor(
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
  ) {}

  async create(
    input: CreateProductInput,
  ): Promise<ProductDocument> {
    if (!input || typeof input !== 'object') {
      throw new BadRequestException('Les données du produit sont invalides.');
    }

    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const stockQuantity = input.stockQuantity ?? 0;

    if (
      typeof input.shopId !== 'string' ||
      !input.shopId.trim() ||
      !name ||
      typeof input.price !== 'number' ||
      !Number.isFinite(input.price) ||
      input.price < 0 ||
      (input.currency !== undefined && input.currency !== 'EUR' && input.currency !== 'MGA') ||
      (input.stockQuantity !== undefined &&
        typeof input.stockQuantity !== 'number') ||
      !Number.isInteger(stockQuantity) ||
      stockQuantity < 0 ||
      (input.linkedPostIds !== undefined &&
        (!Array.isArray(input.linkedPostIds) ||
          input.linkedPostIds.some((postId) => typeof postId !== 'string')))
    ) {
      throw new BadRequestException('Les données du produit sont invalides.');
    }

    return new this.productModel({
      shopId: input.shopId.trim(),
      name,
      price: input.price,
      currency: input.currency ?? 'EUR',
      stockQuantity,
      isAvailable: stockQuantity > 0,
      linkedPostIds: input.linkedPostIds ?? [],
    }).save();
  }

  async findByShop(shopId: string): Promise<ProductDocument[]> {
    return this.productModel
      .find({ shopId })
      .sort({ updatedAt: -1 })
      .limit(100)
      .exec();
  }

  async update(
    shopId: string,
    productId: string,
    input: UpdateProductInput,
  ): Promise<ProductDocument> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException('Les données de mise à jour sont invalides.');
    }

    const updates: UpdateProductInput & { isAvailable?: boolean } = {};

    if (input.name !== undefined) {
      if (typeof input.name !== 'string' || !input.name.trim()) {
        throw new BadRequestException('Le nom du produit ne peut pas être vide.');
      }
      updates.name = input.name.trim();
    }

    if (input.price !== undefined) {
      if (!Number.isFinite(input.price) || input.price < 0) {
        throw new BadRequestException('Le prix doit être un nombre positif ou nul.');
      }
      updates.price = input.price;
    }

    if (input.currency !== undefined) {
      if (input.currency !== 'EUR' && input.currency !== 'MGA') throw new BadRequestException('Devise non prise en charge.');
      if (input.price === undefined) throw new BadRequestException('Indiquez le prix dans la nouvelle devise.');
      updates.currency = input.currency;
    }

    if (input.stockQuantity !== undefined) {
      if (
        typeof input.stockQuantity !== 'number' ||
        !Number.isInteger(input.stockQuantity) ||
        input.stockQuantity < 0
      ) {
        throw new BadRequestException('Le stock doit être un entier positif ou nul.');
      }
      updates.stockQuantity = input.stockQuantity;
      updates.isAvailable = input.stockQuantity > 0;
    }

    if (input.linkedPostIds !== undefined) {
      if (
        !Array.isArray(input.linkedPostIds) ||
        input.linkedPostIds.some((postId) => typeof postId !== 'string')
      ) {
        throw new BadRequestException('Les identifiants de publication sont invalides.');
      }
      updates.linkedPostIds = input.linkedPostIds;
    }

    if (Object.keys(updates).length === 0) {
      throw new BadRequestException('Aucune donnée à modifier.');
    }

    const updated = await this.productModel
      .findOneAndUpdate(
        { _id: productId, shopId },
        { $set: updates },
        { new: true, runValidators: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException('Produit introuvable');
    }

    return updated;
  }

  async updateStock(
    shopId: string,
    productId: string,
    stockQuantity: number,
  ): Promise<ProductDocument> {
    if (!Number.isInteger(stockQuantity) || stockQuantity < 0) {
      throw new BadRequestException('La quantité en stock doit être un entier positif ou nul.');
    }

    const updated = await this.productModel
      .findOneAndUpdate(
        { _id: productId, shopId },
        {
          $set: {
            stockQuantity,
            isAvailable: stockQuantity > 0,
          },
        },
        { new: true, runValidators: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException('Produit introuvable');
    }

    return updated;
  }

  async searchProducts(shopId: string, query: string): Promise<ProductDocument[]> {
    const safeQuery = query.trim();
    if (!safeQuery) {
      return this.productModel
        .find({ shopId, isAvailable: true })
        .limit(10)
        .exec();
    }

    return this.productModel
      .find({
        shopId,
        isAvailable: true,
        name: { $regex: safeQuery, $options: 'i' },
      })
      .limit(10)
      .exec();
  }

  async findByLinkedPostId(shopId: string, postId: string): Promise<ProductDocument | null> {
    return this.productModel
      .findOne({ shopId, linkedPostIds: postId, isAvailable: true })
      .exec();
  }

  async decrementStock(
    shopId: string,
    productId: string,
    quantity: number,
  ): Promise<{ success: boolean; remainingStock: number; product?: ProductDocument }> {
    if (quantity <= 0) {
      return { success: false, remainingStock: 0 };
    }

    // Mise à jour atomique : ne décrémente que si le stock est suffisant
    const updated = await this.productModel
      .findOneAndUpdate(
        {
          _id: productId,
          shopId,
          isAvailable: true,
          stockQuantity: { $gte: quantity },
        },
        [
          {
            $set: {
              stockQuantity: { $subtract: ['$stockQuantity', quantity] },
            },
          },
          {
            $set: {
              isAvailable: { $gt: ['$stockQuantity', 0] },
            },
          },
        ],
        { new: true },
      )
      .exec();

    if (!updated) {
      const existing = await this.productModel.findOne({ _id: productId, shopId }).exec();
      if (!existing) {
        throw new NotFoundException('Produit introuvable');
      }
      return {
        success: false,
        remainingStock: existing.stockQuantity,
        product: existing,
      };
    }

    return {
      success: true,
      remainingStock: updated.stockQuantity,
      product: updated,
    };
  }
}