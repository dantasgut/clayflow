import {
    ExtensionFunction,
    type ExtensionFunctionOptions,
} from '../../scene/contracts/ExtensionFunction';
import { updatePoint } from './shaders';

/**
 * Função do ponto `particle_update` (spec 047, T019) — como as partículas de um sistema evoluem a cada passo, em WGSL:
 *
 * ```wgsl
 * fn particle_update_fn(p: ParticleView, data: UpdateFnParams) -> ParticleChange
 * ```
 *
 * `p` é a partícula depois da gravidade e dos campos do passo: `slot`, `position` (local ao bloco), `block`, `velocity`,
 * `age` e `duration` (s) e `attributes` (os atributos do autor declarados no `ParticleSystem`); `data`, os parâmetros
 * declarados em `params`. Devolve a velocidade, os atributos e a morte (`kill = 1u`); `particle_keep(p)` deixa tudo como
 * está. Anexada à entidade de um `ParticleSystem` (ou de um emissor, que tem o sistema implícito). Uma por sistema.
 */
export class UpdateFunction extends ExtensionFunction {
    constructor(options: ExtensionFunctionOptions) {
        super(updatePoint, options);
    }
}
