import { wgslModule, type WgslModule } from '../../scene/shaders/WgslModule';
import type { ScenePointEntry } from '../../scene/shaders/WgslPoint';

const combined = new Map<string, WgslModule>();

/**
 * Composição das funções `pair_force` da cena (spec 047, T077): `pair_force_custom(chave, a, b, r)` chama a função cuja
 * chave de par (o parâmetro reservado `pair` do registro dela, lido pelo carregador da função no pool da forma dela) é
 * a pedida — a da linha da tabela de pares; nenhuma: resultado nulo. Memorizada pelas funções e slots.
 *
 * @param base Módulos que a composição exige (os tipos do ponto).
 */
export function combinePairForces(
    entries: readonly ScenePointEntry[],
    base: readonly WgslModule[],
): WgslModule {
    const key = entries.map((e) => `${e.impl.module.name}@${e.slot}`).join('+');
    const known = combined.get(key);
    if (known !== undefined && entries.every((e) => known.requires.includes(e.impl.module)))
        return known;
    const cases = entries.flatMap((e, k) => [
        `    let data${k} = ${e.impl.loaderName}(${e.slot}u);`,
        `    if (data${k}.pair == key) { return ${e.impl.functionName}(a, b, r, data${k}); }`,
    ]);
    const module = wgslModule({
        name: `pair_force_${entries.map((e) => e.impl.module.name.replace(/^pair_force_fn_/, '')).join('_')}`,
        source: [
            '// Interações entre pares da cena (gerado; spec 047): as funções `pair_force` do autor, pela chave do par.',
            'fn pair_force_custom(key: u32, a: PairSide, b: PairSide, r: vec3f) -> PairResult {',
            ...cases,
            '    return PairResult(vec3f(0.0), 0.0, 0.0);',
            '}',
        ].join('\n'),
        requires: [...base, ...entries.map((e) => e.impl.module)],
    });
    combined.set(key, module);
    return module;
}
