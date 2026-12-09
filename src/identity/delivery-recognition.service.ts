import { BadGatewayException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PlatformService } from './platform.service';

interface GeoapifyFeature {
  properties?: {
    formatted?: string;
    country?: string;
    country_code?: string;
    state?: string;
    city?: string;
    town?: string;
    village?: string;
    municipality?: string;
    county?: string;
    postcode?: string;
    lat?: number;
    lon?: number;
  };
}

@Injectable()
export class DeliveryRecognitionService {
  private readonly logger = new Logger(DeliveryRecognitionService.name);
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
    const settings = await this.platformService.getShopSettings(shopId);
    const normalize = (value?: string | null) =>
      (value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
        .replace(/\bmajunga\b/g, 'mahajanga').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const same = (a?: string | null, b?: string | null) => Boolean(normalize(a)) && normalize(a) === normalize(b);
    const contains = (text?: string | null, term?: string | null) =>
      Boolean(normalize(term)) && (' ' + normalize(text) + ' ').includes(' ' + normalize(term) + ' ');
    const zones = settings.deliveryZones;
    const specificity = (zone: (typeof zones)[number]) =>
      Number(Boolean(zone.postalCode)) * 8 + Number(Boolean(zone.city)) * 4 +
      Number(Boolean(zone.region)) * 2 + Number(Boolean(zone.countryCode || zone.country));
    // A zone named exactly like its configured city is a city-wide tariff.
    // Older autocomplete entries may contain an incidental postcode. Keep explicit
    // postal restrictions for zones named differently (e.g. Zone C / 401).
    const cityWide = (zone: (typeof zones)[number]) => Boolean(zone.city && same(zone.name, zone.city));
    const requiresPostal = (zone: (typeof zones)[number]) => Boolean(zone.postalCode && (zone.postalRestriction ?? !cityWide(zone)));
    const requested = normalize(address);
    const localMatches = zones.filter(zone => {
      if (requiresPostal(zone)) return false;
      const destination = zone.city || zone.region || zone.name;
      if (!destination) return false;
      const city = normalize(destination);
      const suffixes = [city, normalize([destination, zone.country].filter(Boolean).join(' ')),
        normalize([destination, zone.countryCode].filter(Boolean).join(' '))];
      // Match a declared city at the end of an address, not arbitrary substrings.
      // Other city names are never substituted for the customer's destination.
      const cityDeclared = suffixes.some(suffix => requested === suffix || requested.endsWith(' ' + suffix));
      if (!cityDeclared) return false;
      // Country-only zones are not accepted as arbitrary city destinations.
      if (!zone.city && !zone.region && (zone.country || zone.countryCode) && same(zone.name, zone.country)) {
        return requested === normalize(zone.name);
      }
      // A label-only zone is usable as the configured destination. If a more
      // restrictive postcode zone exists for the same city, use geocoding instead.
      return !zones.some(other => other !== zone && requiresPostal(other) &&
        same(other.city, destination) && (!other.countryCode || !zone.countryCode || same(other.countryCode, zone.countryCode)));
    });
    const ranked = localMatches.sort((a, b) => specificity(b) - specificity(a));
    const direct = ranked[0];
    if (direct && ranked.every(zone => zone.fee === direct.fee &&
        (zone.currency ?? 'EUR') === (direct.currency ?? 'EUR') &&
        normalize(zone.countryCode || zone.country) === normalize(direct.countryCode || direct.country) &&
        normalize(zone.region) === normalize(direct.region))) {
      this.logger.debug('Delivery matched a declared configured destination');
      return {
        recognized: true,
        address: address.trim(),
        deliveryAvailable: true,
        deliveryZone: { name: direct.name, fee: direct.fee, currency: direct.currency ?? 'EUR' },
        message: 'Destination reconnue dans les zones configurées de la boutique.',
      };
    }

    const url = new URL('https://api.geoapify.com/v1/geocode/search');
    url.searchParams.set('text', address.trim());
    url.searchParams.set('format', 'geojson');
    url.searchParams.set('limit', '5');
    url.searchParams.set('lang', 'fr');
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
    const places = (payload.features ?? []).flatMap(feature => feature.properties?.country ? [feature.properties] : []);
    const candidates = places.flatMap(place => zones.filter(zone => {
      const structured = Boolean(zone.countryCode || zone.country || zone.region || zone.city || zone.postalCode);
      const locality = [place.city, place.town, place.village, place.municipality, place.county];
      if (!structured) return locality.some(value => same(value, zone.name)) ||
        same(place.state, zone.name) || same(place.country, zone.name) || contains(place.formatted, zone.name);
      if (zone.countryCode && !same(zone.countryCode, place.country_code)) return false;
      if (zone.country && !same(zone.country, place.country) && !(zone.countryCode && same(zone.countryCode, place.country_code))) return false;
      if (requiresPostal(zone) && !same(zone.postalCode, place.postcode)) return false;
      if (zone.region && !same(zone.region, place.state)) return false;
      if (zone.city && !locality.some(value => same(value, zone.city)) &&
          !(contains(place.formatted, zone.city) && contains(address, zone.city))) return false;
      return true;
    }).map(zone => ({ place, zone })));
    // Respect the geocoder's best candidate; do not select an unrelated location just because it is deliverable.
    const place = places[0];
    if (!place) return { recognized: false, message: 'Adresse introuvable. Précisez la ville et le pays.' };
    const matched = candidates.filter(candidate => candidate.place === place)
      .sort((a, b) => specificity(b.zone) - specificity(a.zone))[0]?.zone;
    if (!matched) this.logger.warn('Delivery recognition found no matching configured zone');
    return {
      recognized: true,
      address: place.formatted ?? address.trim(),
      location: {
        country: place.country,
        countryCode: place.country_code?.toUpperCase() ?? null,
        region: place.state ?? null,
        city: place.city ?? place.town ?? place.village ?? place.municipality ?? null,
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