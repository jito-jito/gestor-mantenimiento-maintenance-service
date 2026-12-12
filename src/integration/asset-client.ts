import { Injectable, Logger } from '@nestjs/common';
import { ProblemException } from '../common/problem.js';
import { CircuitBreaker } from './circuit-breaker.js';

export interface AssetSummary {
  id: string;
  assetCode: string;
  name: string;
  status: string;
  isActive: boolean;
}

/** Asset Service as seen from Maintenance (architecture 7.2). */
export interface AssetClient {
  /** Active asset, or 422 if it does not exist or was deactivated, or 503 if Asset is down. */
  requireActive(id: string): Promise<AssetSummary>;
}

export const ASSET_CLIENT = Symbol('ASSET_CLIENT');

/** GET /internal/v1/assets/:id with a 2 s timeout and a circuit breaker. */
@Injectable()
export class HttpAssetClient implements AssetClient {
  private readonly logger = new Logger(HttpAssetClient.name);
  private readonly breaker = new CircuitBreaker();
  private readonly baseUrl =
    process.env.ASSET_SERVICE_URL ?? 'http://localhost:3001';

  async requireActive(id: string): Promise<AssetSummary> {
    let response: Response;
    try {
      response = await this.breaker.exec(async () => {
        const res = await fetch(`${this.baseUrl}/internal/v1/assets/${id}`, {
          headers: { 'X-Internal-Key': process.env.INTERNAL_API_KEY ?? '' },
          signal: AbortSignal.timeout(2000),
        });
        if (res.status >= 500) throw new Error(`asset-service ${res.status}`);
        return res;
      });
    } catch (error) {
      this.logger.warn(`Asset Service unavailable: ${String(error)}`);
      throw new ProblemException(
        503,
        'El servicio de activos no está disponible',
        'No se pudo validar el activo. Intenta nuevamente en unos segundos.',
      );
    }
    if (response.status === 404) {
      throw new ProblemException(422, 'El activo no existe');
    }
    if (!response.ok) {
      this.logger.error(`Unexpected ${response.status} from Asset Service`);
      throw new ProblemException(
        503,
        'El servicio de activos no está disponible',
      );
    }
    const asset = (await response.json()) as AssetSummary;
    if (!asset.isActive) {
      throw new ProblemException(422, 'El activo fue dado de baja');
    }
    return asset;
  }
}

/** In-memory assets for tests. `down = true` simulates Asset Service unavailable. */
export class FakeAssetClient implements AssetClient {
  readonly assets = new Map<string, AssetSummary>();
  down = false;

  add(asset: Partial<AssetSummary> & { id: string }): AssetSummary {
    const full = {
      assetCode: 'ACT-0001',
      name: 'Compresor',
      status: 'OPERATIONAL',
      isActive: true,
      ...asset,
    };
    this.assets.set(asset.id, full);
    return full;
  }

  requireActive(id: string): Promise<AssetSummary> {
    if (this.down) {
      return Promise.reject(
        new ProblemException(503, 'El servicio de activos no está disponible'),
      );
    }
    const asset = this.assets.get(id);
    if (!asset)
      return Promise.reject(new ProblemException(422, 'El activo no existe'));
    if (!asset.isActive) {
      return Promise.reject(
        new ProblemException(422, 'El activo fue dado de baja'),
      );
    }
    return Promise.resolve(asset);
  }
}
