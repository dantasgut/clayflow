import {
    ExtensionFunction,
    type ExtensionCodeOptions,
} from '../../../scene/contracts/ExtensionFunction';
import { pairForcePoint } from './shaders';

/**
 * Função do ponto `pair_force` (spec 047, T077) — a interação entre duas espécies escrita pelo autor em WGSL:
 *
 * ```wgsl
 * fn pair_force_fn(a: PairSide, b: PairSide, r: vec3f, data: PairForceFnParams) -> PairResult
 * ```
 *
 * `a` e `b` trazem a espécie, a massa, a carga e a temperatura de cada lado; `r` vai de `b` até `a` (pela imagem mais
 * próxima nos limites periódicos). Devolve a força em `a` (a de `b` é a oposta: a função é chamada para os dois lados),
 * a energia potencial do par e a taxa de calor de `a`. Criada pela `PairInteraction` que a traz (`function`), que lhe dá
 * a chave do par de espécies (o parâmetro `pair`, reservado).
 */
export class PairForceFunction extends ExtensionFunction {
    constructor(options: ExtensionCodeOptions) {
        if (options.params !== undefined && 'pair' in options.params)
            throw new RangeError(
                "PairForceFunction: o parâmetro 'pair' é reservado (a chave do par).",
            );
        super(pairForcePoint, {
            ...options,
            params: { ...options.params, pair: 'u32' as const },
            values: { ...options.values, pair: 0 },
        });
    }
}
