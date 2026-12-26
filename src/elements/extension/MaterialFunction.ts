import {
    ExtensionFunction,
    type ExtensionFunctionOptions,
} from '../../scene/contracts/ExtensionFunction';
import { parseWgslFunctions } from '../../scene/shaders/WgslPoint';
import { materialPoint } from '../material/point/shaders';
import {
    ALL_LOBES,
    lobeMask,
    lobeMaskOfTags,
    PARAMS_LOBES,
    TRANSMISSIVE_LOBES,
    type LobeName,
} from '../material/pbr/lobes';

/**
 * O meio de uma folha que a luz das fontes atravessa em linha reta (`MaterialFunctionOptions.straightLight`): o índice
 * de refração da interface e a extinção por metro do lado de dentro (a absorção mais o espalhamento, por canal).
 */
export interface StraightLight {
    /** O índice de refração do meio debaixo da folha (≥ 1). */
    readonly ior: number;
    /** A extinção por metro do meio, por canal (Beer–Lambert). */
    readonly extinction: readonly [number, number, number];
}

/**
 * A extinção por metro do meio em que a luz branca fica com a cor `color` depois de `depth` metros (−ln(cor)/depth,
 * como `closure_absorption`), mais o espalhamento `scatter` por metro.
 */
export function straightLightExtinction(
    color: readonly [number, number, number],
    depth: number,
    scatter: readonly [number, number, number] = [0, 0, 0],
): [number, number, number] {
    const of = (k: 0 | 1 | 2): number => {
        const c = Math.min(Math.max(color[k], 0), 1);
        const absorbed = depth > 0 && c < 1 ? -Math.log(Math.max(c, 1e-9)) / depth : 0;
        return absorbed + Math.max(scatter[k], 0);
    };
    return [of(0), of(1), of(2)];
}

/** Opções de uma `MaterialFunction`: código ou grafo, e os lobos que um código de fechamento usa. */
export type MaterialFunctionOptions = ExtensionFunctionOptions & {
    /**
     * Lobos que a função de código `-> Closure` produz (spec 011): o shader é especializado só com eles. Sem a lista,
     * todos — menos os transmissivos, se o código não tem como produzi-los. Ignorado num grafo (os lobos vêm dos nós) e nas funções `-> SurfaceParams` (difuso, especular e emissão).
     */
    readonly lobes?: readonly LobeName[];
    /**
     * A superfície é uma folha aberta sobre um meio (a água ampla: o mar, o rio, o lago) e a luz das fontes a atravessa
     * em linha reta: a malha não projeta sombra (nem nas páginas do mapa de sombra, nem nos raios de sombra) e o ponto
     * do outro lado recebe a luz com a perda da travessia — 1 − Fresnel na interface, pelo ângulo e pelo índice, e
     * Beer–Lambert pelo caminho no meio (`light_transmission`, pela estrutura de raios). O desvio da luz na interface (o
     * foco) é o das cáusticas, que corrigem a linha reta. Os valores são os do nó de transmissão do material. Sem a
     * opção (o vidro, um sólido fechado), a malha tapa a luz e só as cáusticas a levam ao outro lado.
     */
    readonly straightLight?: StraightLight;
};

/**
 * Função do ponto `material` — a aparência de uma superfície por regra, em WGSL ou por um grafo de nós. Duas formas
 * (spec 011):
 *
 * ```wgsl
 * fn material_fn(s: SurfaceSample, m: StandardMaterial, data: MaterialFnParams) -> Closure        // fechamento (011)
 * fn material_fn(s: SurfaceSample, m: StandardMaterial, data: MaterialFnParams) -> SurfaceParams  // 009
 * ```
 *
 * `s` traz a posição de mundo, a normal, o uv da geometria, o tempo simulado e a geometria diferencial; `m` as
 * constantes do material da entidade; `data` os parâmetros. O fechamento compõe lobos de espalhamento (`closure_*`, ou
 * os nós `bsdf.*`/`closure.*` num grafo com `output.closure`); `SurfaceParams` (cor base, rugosidade, metalicidade,
 * emissão) vira a base do OpenPBR — difuso, dielétrico de IOR 1,5 e condutor pela metalicidade. O shader de cada
 * material contém só os lobos que ele usa (`lobeMask`); mudar valores não recompila. Anexada a uma entidade desenhada
 * com `StandardMaterial`; até compilar, a entidade usa as constantes. Instâncias com o mesmo código compartilham o
 * pipeline.
 */
export class MaterialFunction extends ExtensionFunction {
    readonly #lobes: number | undefined;
    /** O meio da folha que a luz das fontes atravessa em linha reta (`MaterialFunctionOptions.straightLight`). */
    readonly straightLight: StraightLight | undefined;

    constructor(options: MaterialFunctionOptions) {
        super(materialPoint, options);
        this.#lobes = options.lobes === undefined ? undefined : lobeMask(options.lobes);
        const straight = options.straightLight;
        if (straight !== undefined && !(straight.ior >= 1))
            throw new RangeError(
                `MaterialFunction: straightLight.ior ${straight.ior} precisa ser ≥ 1.`,
            );
        this.straightLight =
            straight === undefined
                ? undefined
                : { ior: straight.ior, extinction: [...straight.extinction] };
    }

    /** A função devolve um fechamento (`-> Closure`); `false`: `SurfaceParams` da 009. */
    get returnsClosure(): boolean {
        return parseWgslFunctions(this.module.source).get('material_fn')?.returns === 'Closure';
    }

    /**
     * Máscara dos lobos do shader (bits de `LOBES`): num grafo, a união das marcas `lobe:*` dos nós; num código de
     * fechamento, os `lobes` declarados (sem eles, todos — menos os transmissivos se o código não tem como produzi-los,
     * `TRANSMISSIVE_SOURCE`); com `SurfaceParams`, difuso, especular e emissão.
     */
    get lobeMask(): number {
        if (!this.returnsClosure) return PARAMS_LOBES;
        const graph = this.graph;
        if (graph !== undefined) {
            const mask = lobeMaskOfTags(graph.tags());
            return mask === 0 ? PARAMS_LOBES : mask;
        }
        if (this.#lobes !== undefined) return this.#lobes;
        return TRANSMISSIVE_SOURCE.test(this.module.source)
            ? ALL_LOBES
            : ALL_LOBES & ~TRANSMISSIVE_LOBES;
    }
}

/**
 * O código pode produzir transmissão, opacidade ou translucidez? O fechamento só as ganha pelos construtores delas
 * (`closure_transmission`, `closure_translucent`, `closure_opacity`), pelos campos delas (`.transmission_*`,
 * `.translucent_*`, `.opacity`) ou montado inteiro (`Closure(…)`). Na dúvida (o nome em qualquer lugar, comentário
 * incluído), sim. Um código sem nenhum deles não é transmissivo: não pede a refração nem traz o traçado à cena — o piso
 * de `closure_diffuse` sem a lista de lobos era desenhado pelo traçado da refração, com as sombras dos raios.
 */
const TRANSMISSIVE_SOURCE =
    /\bclosure_(?:transmission|translucent|opacity)\b|\.(?:transmission_\w+|translucent_\w+|opacity)\b|\bClosure\s*\(/;
