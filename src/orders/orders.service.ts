import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId } from 'mongoose';
import type { Model } from 'mongoose';
import { Product, ProductDocument } from '../products/product.schema';
import { Order, OrderDocument } from './orders.schema';
import type { OrderItem, OrderStatus } from './orders.schema';

export interface CreateOrderInput {
  shopId: string;
  customerSenderId: string;
  customerName: string;
  deliveryAddress: string;
  items: Array<{ productId: string; quantity: number }>;
}

@Injectable()
export class OrderService {
  constructor(
    @InjectModel(Order.name)
    private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
  ) {}

  async createOrder(input: CreateOrderInput): Promise<OrderDocument> {
    if (
      !input ||
      typeof input !== 'object' ||
      typeof input.shopId !== 'string' ||
      !input.shopId.trim() ||
      typeof input.customerSenderId !== 'string' ||
      !input.customerSenderId.trim() ||
      typeof input.customerName !== 'string' ||
      !input.customerName.trim() ||
      typeof input.deliveryAddress !== 'string' ||
      !input.deliveryAddress.trim() ||
      !Array.isArray(input.items) ||
      input.items.length === 0
    ) {
      throw new BadRequestException('Les informations client et les articles sont requis.');
    }

    const resolvedItems: OrderItem[] = [];
    let totalAmount = 0;

    for (const item of input.items) {
      if (
        !item ||
        typeof item !== 'object' ||
        typeof item.productId !== 'string' ||
        !item.productId.trim() ||
        !isValidObjectId(item.productId) ||
        typeof item.quantity !== 'number' ||
        !Number.isInteger(item.quantity) ||
        item.quantity < 1
      ) {
        throw new BadRequestException('Chaque article doit avoir un produit et une quantité valide.');
      }

      const product = await this.productModel
        .findOne({ _id: item.productId, shopId: input.shopId })
        .exec();

      if (!product) {
        throw new NotFoundException(`Produit introuvable : ${item.productId}`);
      }

      const qty = item.quantity;
      const lineTotal = product.price * qty;
      totalAmount += lineTotal;

      resolvedItems.push({
        productId: String(product._id),
        productName: product.name,
        quantity: qty,
        unitPrice: product.price,
      });
    }

    const order = new this.orderModel({
      shopId: input.shopId,
      customerSenderId: input.customerSenderId,
      customerName: input.customerName.trim(),
      deliveryAddress: input.deliveryAddress.trim(),
      items: resolvedItems,
      totalAmount,
      status: 'pending',
    });

    return order.save();
  }

  async findByShop(shopId: string): Promise<OrderDocument[]> {
    return this.orderModel.find({ shopId }).sort({ createdAt: -1 }).limit(50).exec();
  }

  async updateStatus(
    shopId: string,
    orderId: string,
    status: OrderStatus,
  ): Promise<OrderDocument> {
    const updated = await this.orderModel
      .findOneAndUpdate(
        { _id: orderId, shopId },
        { $set: { status } },
        { new: true, runValidators: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException('Commande introuvable');
    }

    return updated;
  }
}