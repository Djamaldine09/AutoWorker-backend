import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  Content,
  FunctionDeclaration,
  GoogleGenAI,
  Part,
  Type,
} from '@google/genai';
import { ConversationService } from '../conversations/conversations.service';
import { PlatformService } from '../identity/platform.service';
import { OrderService } from '../orders/orders.service';
import { ProductService } from '../products/products.service';

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private readonly ai: GoogleGenAI;

  private readonly searchProductsTool: FunctionDeclaration = {
    name: 'search_products',
    description:
      'Recherche des produits dans le catalogue de la boutique pour vérifier leur prix et leur stock disponible.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Nom ou mot-clé du produit recherché par le client',
        },
      },
      required: ['query'],
    },
  };

  private readonly reserveProductStockTool: FunctionDeclaration = {
    name: 'reserve_product_stock',
    description:
      'Décrémente le stock d’un produit dans MongoDB lorsque le client confirme explicitement sa commande.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        productId: {
          type: Type.STRING,
          description: 'Identifiant MongoDB (_id) du produit',
        },
        quantity: {
          type: Type.INTEGER,
          description: 'Quantité commandée (entier positif >= 1)',
        },
      },
      required: ['productId', 'quantity'],
    },
  };

  private readonly createOrderTool: FunctionDeclaration = {
    name: 'create_order',
    description:
      'Enregistre une commande dans MongoDB après réservation du stock, dès que le nom et l’adresse de livraison du client sont connus.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        customerName: {
          type: Type.STRING,
          description: 'Nom complet du client',
        },
        deliveryAddress: {
          type: Type.STRING,
          description: 'Adresse complète ou quartier de livraison',
        },
        items: {
          type: Type.ARRAY,
          description: 'Liste des articles commandés',
          items: {
            type: Type.OBJECT,
            properties: {
              productId: { type: Type.STRING, description: 'Identifiant MongoDB (_id) du produit' },
              quantity: { type: Type.INTEGER, description: 'Quantité (>= 1)' },
            },
            required: ['productId', 'quantity'],
          },
        },
      },
      required: ['customerName', 'deliveryAddress', 'items'],
    },
  };

  constructor(
    private readonly configService: ConfigService,
    private readonly productService: ProductService,
    private readonly orderService: OrderService,
    private readonly conversationService: ConversationService,
    private readonly platformService: PlatformService,
  ) {
    const apiKey = this.configService.get<string>('GEMINI_API_KEY');
    this.ai = new GoogleGenAI({ apiKey });
  }

  async generateCustomerReply(params: {
    shopId: string;
    senderId: string;
    userMessage: string;
    contextProductHint?: string;
    channel?: 'direct_message' | 'comment';
  }): Promise<string> {
    const {
      shopId,
      senderId,
      userMessage,
      contextProductHint,
      channel = 'direct_message',
    } = params;
    const isDirectMessage = channel === 'direct_message';

    // Les commentaires sont traités indépendamment : aucun historique DM ni statut
    // de conversation privée ne doit influencer leur réponse.
    const conversationStatus = isDirectMessage
      ? await this.conversationService.getStatus(shopId, senderId)
      : 'ai_handling';

    // Récupère l'historique avant d'ajouter le nouveau message pour ne pas le dupliquer.
    const history = isDirectMessage
      ? await this.conversationService.getRecentHistoryAsGeminiContents(
          shopId,
          senderId,
          12,
        )
      : [];

    // Chaque DM entrant est sauvegardé immédiatement, même si Gemini échoue ensuite.
    if (isDirectMessage) {
      await this.conversationService.appendMessage(shopId, senderId, 'user', userMessage);
    }

    // Respecte le transfert humain et la fermeture, tout en conservant le DM reçu.
    if (isDirectMessage && conversationStatus !== 'ai_handling') {
      return '';
    }
    const shopSettings = await this.platformService.getShopSettings(shopId);
    const deliveryInstructions = shopSettings.deliveryZones
      .map((zone) => `${zone.name}: ${zone.fee}`)
      .join(', ');

    const systemInstruction = [
      'Tu es un assistant commercial rapide, poli et précis pour une boutique sur les réseaux sociaux.',
      'Utilise l’historique de conversation pour te souvenir des choix déjà faits par le client.',
      'Ne jamais inventer un prix ou un stock : appelle toujours search_products avant d’annoncer un tarif ou une disponibilité.',
      'Avant de créer une commande, assure-toi d’avoir le nom du client, son adresse de livraison, le produit et la quantité.',
      'Quand la commande est confirmée : appelle d’abord reserve_product_stock pour chaque article, puis appelle create_order.',
      shopSettings.paymentInstructions
        ? `Instructions de paiement de la boutique : ${shopSettings.paymentInstructions}`
        : '',
      deliveryInstructions
        ? `Zones et tarifs de livraison : ${deliveryInstructions}`
        : '',
      contextProductHint ? `Produit associé au post d'origine : ${contextProductHint}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const contents: Content[] = [
      ...history,
      {
        role: 'user',
        parts: [{ text: userMessage }],
      },
    ];

    const response = await this.ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents,
      config: {
        systemInstruction,
        temperature: 0.2,
        tools: [
          {
            functionDeclarations: [
              this.searchProductsTool,
              this.reserveProductStockTool,
              this.createOrderTool,
            ],
          },
        ],
      },
    });

    let finalReply = response.text?.trim() || '';

    if (response.functionCalls && response.functionCalls.length > 0) {
      const toolResponseParts: Part[] = [];

      for (const call of response.functionCalls) {
        const args = (call.args ?? {}) as Record<string, unknown>;

        if (call.name === 'search_products') {
          const query = String(args.query ?? '');
          const products = await this.productService.searchProducts(shopId, query);
          toolResponseParts.push({
            functionResponse: {
              name: call.name,
              response: {
                products: products.map((p) => ({
                  id: String(p._id),
                  name: p.name,
                  price: p.price,
                  stockQuantity: p.stockQuantity,
                  isAvailable: p.isAvailable,
                })),
              },
            },
          });
        } else if (call.name === 'reserve_product_stock') {
          const productId = String(args.productId ?? '');
          const quantity = Number(args.quantity ?? 1);

          try {
            const result = await this.productService.decrementStock(
              shopId,
              productId,
              quantity,
            );
            toolResponseParts.push({
              functionResponse: {
                name: call.name,
                response: {
                  reserved: result.success,
                  remainingStock: result.remainingStock,
                  productName: result.product?.name ?? null,
                },
              },
            });
          } catch (err) {
            this.logger.warn(`Échec réservation stock (${productId}) : ${(err as Error).message}`);
            toolResponseParts.push({
              functionResponse: {
                name: call.name,
                response: { reserved: false, error: 'Stock indisponible ou produit introuvable.' },
              },
            });
          }
        } else if (call.name === 'create_order') {
          const customerName = String(args.customerName ?? 'Client');
          const deliveryAddress = String(args.deliveryAddress ?? '');
          const rawItems = Array.isArray(args.items) ? args.items : [];

          const parsedItems = rawItems.map((it) => {
            const obj = (it ?? {}) as Record<string, unknown>;
            return {
              productId: String(obj.productId ?? ''),
              quantity: Number(obj.quantity ?? 1),
            };
          });

          try {
            const createdOrder = await this.orderService.createOrder({
              shopId,
              customerSenderId: senderId,
              customerName,
              deliveryAddress,
              items: parsedItems,
            });

            toolResponseParts.push({
              functionResponse: {
                name: call.name,
                response: {
                  created: true,
                  orderId: String(createdOrder._id),
                  totalAmount: createdOrder.totalAmount,
                  status: createdOrder.status,
                },
              },
            });
          } catch (err) {
            this.logger.error(`Erreur création commande : ${(err as Error).message}`);
            toolResponseParts.push({
              functionResponse: {
                name: call.name,
                response: { created: false, error: (err as Error).message },
              },
            });
          }
        }
      }

      const modelTurnContent: Content = response.candidates?.[0]?.content ?? {
        role: 'model',
        parts: response.functionCalls.map((fc) => ({ functionCall: fc })),
      };

      const followUpResponse = await this.ai.models.generateContent({
        model: 'gemini-3.5-flash-lite',
        contents: [
          ...contents,
          modelTurnContent,
          {
            role: 'user',
            parts: toolResponseParts,
          },
        ],
        config: {
          systemInstruction,
          temperature: 0.2,
        },
      });

      finalReply =
        followUpResponse.text?.trim() ||
        'Votre demande a bien été enregistrée. Nous revenons vers vous rapidement.';
    }

    if (!finalReply) {
      finalReply = 'Comment puis-je vous aider aujourd’hui ?';
    }

    // Seules les conversations de messages privés sont persistées ici.
    if (isDirectMessage) {
      await this.conversationService.appendMessage(shopId, senderId, 'assistant', finalReply);
    }

    return finalReply;
  }
}