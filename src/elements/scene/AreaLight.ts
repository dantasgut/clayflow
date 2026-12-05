import type { SceneContribution } from '../../scene/shaders/WgslPoint';
import { Light, LIGHT_SHAPE, type LightShape, type LightValues } from './Light';
import { rectLightContribution } from './points/lightContributions';

/** Valores de uma `AreaLight`: os de uma luz, a forma da fonte e as medidas dela. */
export interface AreaLightValues extends LightValues {
    /** A forma da fonte. Padrão: `'rect'`. */
    readonly shape?: LightShape;
    /** Largura e altura do retângulo, em unidades do mundo (só na forma `'rect'`). Padrão: 1 × 1. */
    readonly size?: readonly [number, number];
    /** O raio do disco ou da esfera, em unidades do mundo (só nas formas `'disc'` e `'sphere'`). Padrão: 0,5. */
    readonly radius?: number;
    /**
     * A direção da largura do retângulo (mundo); a parte perpendicular à direção da luz é a que vale. Padrão: o eixo
     * do mundo mais afastado da direção. Sem efeito no disco e na esfera (não têm orientação em volta da normal).
     */
    readonly right?: readonly [number, number, number];
}

type Vec3 = readonly [number, number, number];

/**
 * O referencial da fonte: a normal unitária e o eixo da largura — `right` (ou o eixo do mundo mais afastado da normal)
 * sem a parte ao longo da normal, unitário.
 */
function sourceFrame(
    direction: readonly number[],
    right: Vec3 | undefined,
): { normal: Vec3; axis: Vec3 } {
    const d: Vec3 = [direction[0] ?? 0, direction[1] ?? 0, direction[2] ?? 0];
    const dl = Math.hypot(...d) || 1;
    const n: Vec3 = [d[0] / dl, d[1] / dl, d[2] / dl];
    const a = n.map(Math.abs) as [number, number, number];
    const away: Vec3 =
        a[0] <= a[1] && a[0] <= a[2] ? [1, 0, 0] : a[1] <= a[2] ? [0, 1, 0] : [0, 0, 1];
    const project = (r: Vec3): Vec3 => {
        const along = r[0] * n[0] + r[1] * n[1] + r[2] * n[2];
        return [r[0] - along * n[0], r[1] - along * n[1], r[2] - along * n[2]];
    };
    let axis = project(right ?? away);
    if (Math.hypot(...axis) < 1e-6) axis = project(away);
    const al = Math.hypot(...axis);
    return { normal: n, axis: [axis[0] / al, axis[1] / al, axis[2] / al] };
}

/**
 * As medidas da fonte no campo `source` (`[a, b]`): as meias medidas do retângulo, ou o raio do disco ou da esfera.
 * @throws RangeError com medida que não é positiva e finita, ou com a medida de outra forma (o `radius` num retângulo,
 * o `size` num disco ou numa esfera): a forma errada não vira outra em silêncio.
 */
function sourceMeasures(values: AreaLightValues, shape: LightShape): readonly [number, number] {
    const positive = (x: number): boolean => Number.isFinite(x) && x > 0;
    if (shape === 'rect') {
        if (values.radius !== undefined)
            throw new RangeError(
                "AreaLight: `radius` não vale na forma 'rect' (use `size`: largura e altura).",
            );
        const size = values.size ?? [1, 1];
        if (!positive(size[0]) || !positive(size[1]))
            throw new RangeError(
                `AreaLight: \`size\` (${size[0]} × ${size[1]}) tem de ser positivo e finito.`,
            );
        return [0.5 * size[0], 0.5 * size[1]];
    }
    if (values.size !== undefined)
        throw new RangeError(`AreaLight: \`size\` não vale na forma '${shape}' (use \`radius\`).`);
    const radius = values.radius ?? 0.5;
    if (!positive(radius))
        throw new RangeError(`AreaLight: \`radius\` (${radius}) tem de ser positivo e finito.`);
    return [radius, 0];
}

/**
 * Luz de área (spec 042, FR-001): uma fonte com tamanho — o painel, a janela, a lâmpada redonda, o globo. A forma é
 * parâmetro: `'rect'` (o retângulo de `size`, com a largura ao longo de `right`), `'disc'` (o disco de `radius`) ou
 * `'sphere'` (a esfera de `radius`). `position` é o centro e `direction` a normal do lado que emite (o retângulo e o
 * disco só emitem por ele; a esfera emite para todo lado e não a usa). A `intensity` é a luminância da fonte em candela
 * por metro quadrado (a radiância dela: a mesma em toda a fonte e em toda direção), vezes a cor.
 *
 * A luz e a sombra saem da área da fonte em todo sistema: no desenho, cada lobo do material integrado sobre a forma,
 * sem sorteio; nos acertos de raio, na luz rebatida e na névoa, pontos da fonte amostrados. Com `castShadow: true`, a
 * sombra é a fração da fonte que cada ponto vê (por raios; acima do teto de luzes de área com sombra do perfil, o evento
 * `shadowUnavailable`). Com `visible` (padrão `true`), a fonte aparece aos raios que a atingem — no espelho, através do
 * vidro —, sem tapar o que está atrás dela (é luz, não geometria); o desenho não a mostra a quem a olha direto.
 */
export class AreaLight extends Light {
    constructor(values: AreaLightValues = {}) {
        super();
        const shape = values.shape ?? 'rect';
        const [a, b] = sourceMeasures(values, shape);
        const { normal: n, axis } = sourceFrame(values.direction ?? [0, -1, 0, 0], values.right);
        this.data = {
            kind: 3,
            castShadow: values.castShadow === true ? 1 : 0,
            intensity: values.intensity ?? 1.0,
            range: values.range ?? 0,
            position: values.position ?? [0, 2, 0, 1],
            direction: [n[0], n[1], n[2], 0],
            color: values.color ?? [1, 1, 1, 1],
            cones: [0, 0, 0, 0],
            axis: [axis[0], axis[1], axis[2], 0],
            source: Light.source(a, b, LIGHT_SHAPE[shape], values.visible),
        };
    }

    /** A forma da fonte. */
    get shape(): LightShape {
        const shape = this.data.source[2];
        return shape === LIGHT_SHAPE.disc
            ? 'disc'
            : shape === LIGHT_SHAPE.sphere
              ? 'sphere'
              : 'rect';
    }

    /** A integral dos lobos sobre a forma da fonte no ponto `scene_direct_lighting`. */
    getSceneContributions(): readonly SceneContribution[] {
        return [rectLightContribution];
    }
}
