import {
    ExtensionFunction,
    type ExtensionFunctionOptions,
} from '../../../scene/contracts/ExtensionFunction';
import { densityFieldPoint } from '../shaders';

/**
 * Função do ponto `density_field` (spec 047, T100) — um campo de densidade dado por regra, em WGSL ou por um grafo de
 * nós:
 *
 * ```wgsl
 * fn density_field_fn(x: vec3f, time: f32, data: DensityFieldFnParams) -> vec2f
 * ```
 *
 * A amplitude ψ (a parte real e a imaginária) no ponto `x` (a partir do centro da amostragem do sistema) no tempo
 * simulado `time`; a densidade é |ψ|² e a fase de ψ vai na cor. Anexada à entidade de um `ParticleSystem` com a opção
 * `sample`, as partículas vivas dele se distribuem como a densidade (caminhantes de Metropolis, no `EmitterFlow`) e
 * seguem o campo que muda no tempo. Mudar valores não recompila. Prontas: `HydrogenOrbital` e `OrbitalMix`.
 */
export class DensityFieldFunction extends ExtensionFunction {
    constructor(options: ExtensionFunctionOptions) {
        super(densityFieldPoint, options);
    }
}
