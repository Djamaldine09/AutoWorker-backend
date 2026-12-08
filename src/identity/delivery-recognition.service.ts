import { BadGatewayException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformService } from './platform.service';

interface GeoapifyFeature {
  properties?: {
    formatted?: string;
    country?: string;
    country_code?: string;
    state?: string;
    city?: string;
    postcode?: string;
    lat?: number;
    lon?: number;
  };
}

@Injectable()
export class DeliveryRecognitionService {
  constructor(
    private readonly configService: ConfigService,
    private readonly platformService: PlatformService,
  ) {}

  private getApiKey(): string {
    const apiKey = this.configService.get<string>('GEOAPIFY_API_KEY');
    if (!apiKey) {
      throw new ServiceUnavailableException('Le service de reconnaissance géographique n’est pas configuré.');
    }
    return apiKey;
  }

  async suggestPlaces(query: string) {
    const url = new URL('https://api.geoapify.com/v1/geocode/autocomplete');
    url.searchParams.set('text', query.trim());
    url.searchParams.set('format', 'geojson');
    url.searchParams.set('limit', '6');
    url.searchParams.set('lang', 'fr');
    url.searchParams.set('apiKey', this.getApiKey());

    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(10000) });
    } catch {
      throw new BadGatewayException('Impossible de contacter le service de suggestions géographiques.');
    }
    if (!response.ok) {
      throw new BadGatewayException('Le service de suggestions géographiques a refusé la requête.');
    }

    const payload = (await response.json()) as { features?: GeoapifyFeature[] };
    return (payload.features ?? []).flatMap((feature) => {
      const place = feature.properties;
      if (!place?.country || !place.formatted) return [];
      return [{
        address: place.formatted,
        country: place.country,
        countryCode: place.country_code?.toUpperCase() ?? null,
        region: place.state ?? null,
        city: place.city ?? null,
        postalCode: place.postcode ?? null,
        latitude: place.lat ?? null,
        longitude: place.lon ?? null,
      }];
    });
  }

  async recognize(shopId: string, address: string) {
    const url = new URL('https://api.geoapify.com/v1/geocode/search');
    url.searchParams.set('text', address.trim());
    url.searchParams.set('format', 'geojson');
    url.searchParams.set('limit', '1');
    url.searchParams.set('apiKey', this.getApiKey());

    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(10000) });
    } catch {
      throw new BadGatewayException('Impossible de contacter le service de géolocalisation.');
    }
    if (!response.ok) {
      throw new BadGatewayException('Le service de géolocalisation a refusé la requête.');
    }

    const payload = (await response.json()) as { features?: GeoapifyFeature[] };
    const place = payload.features?.[0]?.properties;
    if (!place?.country) {
      return { recognized: false, message: 'Adresse introuvable. Vérifiez le pays, la ville et la rue.' };
    }

    const settings = await this.platformService.getShopSettings(shopId);
    const normalize = (value?: string | null) =>
      (value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

    const zones = settings.deliveryZones as Array<{
      name: string; fee: number; currency?: 'EUR' | 'MGA'; countryCode?: string; country?: string;
      region?: string; city?: string; postalCode?: string;
    }>;
    const matches = zones.filter((zone) => {
      const hasStructuredRule = Boolean(zone.countryCode || zone.country || zone.region || zone.city || zone.postalCode);
      if (!hasStructuredRule) return normalize(place.formatted).includes(normalize(zone.name)) ||
        normalize(place.city).includes(normalize(zone.name)) ||
        normalize(place.country).includes(normalize(zone.name));
      return (!zone.countryCode || normalize(zone.countryCode) === normalize(place.country_code)) &&
        (!zone.country || normalize(zone.country) === normalize(place.country)) &&
        (!zone.region || normalize(zone.region) === normalize(place.state)) &&
        (!zone.city || normalize(zone.city) === normalize(place.city)) &&
        (!zone.postalCode || normalize(zone.postalCode) === normalize(place.postcode));
    });

    const matched = matches.sort((a, b) =>
      Number(Boolean(b.postalCode)) - Number(Boolean(a.postalCode)) +
      Number(Boolean(b.city)) - Number(Boolean(a.city)) +
      Number(Boolean(b.region)) - Number(Boolean(a.region))
    )[0];

    return {
      recognized: true,
      address: place.formatted ?? address.trim(),
      location: {
        country: place.country,
        countryCode: place.country_code?.toUpperCase() ?? null,
        region: place.state ?? null,
        city: place.city ?? null,
        postalCode: place.postcode ?? null,
        latitude: place.lat ?? null,
        longitude: place.lon ?? null,
      },
      deliveryAvailable: Boolean(matched),
      deliveryZone: matched ? { name: matched.name, fee: matched.fee, currency: matched.currency ?? 'EUR' } : null,
      message: matched
        ? 'Adresse reconnue : une zone de livraison correspond.'
        : 'Adresse reconnue, mais aucune zone de livraison configurée ne correspond.',
    };
  }
}