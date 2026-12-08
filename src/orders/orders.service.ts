import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId } from 'mongoose';
import type { Model } from 'mongoose';
import { PlatformService } from '../identity/platform.service';
import { DeliveryRecognitionService } from '../identity/delivery-recognition.service';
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
    private readonly platformService: PlatformService,
    private readonly deliveryRecognition: DeliveryRecognitionService,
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

    const settings = await this.platformService.getShopSettings(input.shopId);
    const delivery = settings.deliveryZones.length ? await this.deliveryRecognition.recognize(input.shopId, input.deliveryAddress) : null;
    const zone = delivery && 'deliveryZone' in delivery ? delivery.deliveryZone : null;
    if (settings.deliveryZones.length && !zone) throw new BadRequestException('Adresse hors zone de livraison ou non reconnue. Vérifiez l’adresse.');
    const deliveryFee = zone?.fee ?? 0;
    const resolvedItems: OrderItem[] = [];
    const reservedItems: Array<{ productId: string; quantity: number }> = [];
    let totalAmount = 0;
    let currency: 'EUR' | 'MGA' | undefined;

    try {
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

        // Réservation atomique : deux commandes simultanées ne peuvent pas vendre le même stock.
        const product = await this.productModel
          .findOneAndUpdate(
            {
              _id: item.productId,
              shopId: input.shopId,
              isAvailable: true,
              stockQuantity: { $gte: item.quantity },
            },
            [
              {
                $set: {
                  stockQuantity: { $subtract: ['$stockQuantity', item.quantity] },
                },
              },
              {
                $set: {
                  isAvailable: { $gt: ['$stockQuantity', 0] },
                },
              },
            ],
            { returnDocument: 'after', updatePipeline: true },
          )
          .exec();

        if (!product) {
          const existing = await this.productModel
            .findOne({ _id: item.productId, shopId: input.shopId })
            .exec();
          if (!existing) {
            throw new NotFoundException(`Produit introuvable : ${item.productId}`);
          }
          throw new BadRequestException(
            `Stock insuffisant pour ${existing.name}. Stock restant : ${existing.stockQuantity}.`,
          );
        }

        reservedItems.push({
          productId: String(product._id),
          quantity: item.quantity,
        });
        const productCurrency = product.currency ?? 'EUR';
        if (currency && currency !== productCurrency) {
          throw new BadRequestException('Les articles d’une commande doivent avoir la même devise. Créez une commande par devise.');
        }
        currency = productCurrency;
        totalAmount += product.price * item.quantity;
        resolvedItems.push({
          productId: String(product._id),
          productName: product.name,
          quantity: item.quantity,
          unitPrice: product.price,
        });
      }

      if (deliveryFee > 0 && zone && (zone.currency ?? 'EUR') !== currency) {
        throw new BadRequestException('La devise des frais de livraison doit correspondre à celle des produits.');
      }
      const subtotal = Math.round(totalAmount * 100) / 100;
      totalAmount = Math.round((subtotal + deliveryFee) * 100) / 100;
      const order = new this.orderModel({
        shopId: input.shopId,
        customerSenderId: input.customerSenderId.trim(),
        customerName: input.customerName.trim(),
        deliveryAddress: input.deliveryAddress.trim(),
        items: resolvedItems,
        subtotal,
        deliveryFee,
        deliveryZoneName: zone?.name,
        totalAmount,
        currency: currency ?? 'EUR',
        status: 'pending',
      });

      return await order.save();
    } catch (error) {
      // Si la création échoue après une ou plusieurs réservations, restituer le stock.
      for (const reserved of reservedItems.reverse()) {
        await this.productModel
          .findOneAndUpdate(
            { _id: reserved.productId, shopId: input.shopId },
            {
              $inc: { stockQuantity: reserved.quantity },
              $set: { isAvailable: true },
            },
          )
          .exec();
      }
      throw error;
    }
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
        { returnDocument: 'after', runValidators: true },
      )
      .exec();

    if (!updated) {
      throw new NotFoundException('Commande introuvable');
    }

    return updated;
  }
}