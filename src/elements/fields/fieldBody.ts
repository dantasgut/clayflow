import type { Resource } from '../../scene/contracts/Resource';
import { MaterialFunction } from '../extension/MaterialFunction';
import { Material } from '../material/Material';
import { FluidBody } from '../physics/bodies/FluidBody';
import { DensitySurface } from './DensitySurface';

/**
 * A entidade (os Resources dela) é um corpo de fluido com superfície — entra no campo dos fluidos, não nas esferas da
 * estrutura de raios: um `FluidBody` com a função `material` (a aparência pelo grafo, spec 034 T065d) e sem material de
 * desenho (o `PointSpriteMaterial` o desenha como partículas). Ou a superfície de nível de um campo de densidade
 * (`DensitySurface`, spec 047 T104) com a função `material`.
 */
export function isFieldBody(resources: readonly Resource[]): boolean {
    return (
        resources.some((r) => r instanceof FluidBody || r instanceof DensitySurface)
        && resources.some((r) => r instanceof MaterialFunction)
        && !resources.some((r) => r instanceof Material)
    );
}
