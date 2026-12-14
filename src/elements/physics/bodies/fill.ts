import { ParticlePhysics } from '../ParticlePhysics';

/** Um volume a preencher de partículas (spec 045, T063): uma caixa ou uma esfera, no mundo. */
export type FillShape =
    | {
          readonly box: {
              readonly center: readonly [number, number, number];
              readonly halfExtents: readonly [number, number, number];
          };
      }
    | {
          readonly sphere: {
              readonly center: readonly [number, number, number];
              readonly radius: number;
          };
      };

/** O preenchimento: o volume e o domínio cujo espaçamento ele usa. */
export interface BodyFill {
    /** O volume. */
    readonly shape: FillShape;
    /**
     * O domínio das partículas da cena (o espaçamento): o mesmo `ParticlePhysics` inserido nela. Sem ele, o padrão do
     * motor (`ParticlePhysics.defaults`).
     */
    readonly physics?: ParticlePhysics;
}

/**
 * As posições que preenchem o volume (spec 045, T063): uma grade regular no espaçamento do domínio, centrada no volume,
 * com as partículas cujo centro cai dentro dele (`x, y, z` por partícula).
 * @throws RangeError se o volume é vazio ou cabe menos de uma partícula.
 */
export function fillPositions(fill: BodyFill): number[] {
    const s = (fill.physics ?? ParticlePhysics.defaults).data.particleSpacing;
    const shape = fill.shape;
    const center = 'box' in shape ? shape.box.center : shape.sphere.center;
    const half: readonly [number, number, number] =
        'box' in shape
            ? shape.box.halfExtents
            : [shape.sphere.radius, shape.sphere.radius, shape.sphere.radius];
    if (!half.every((h) => h > 0))
        throw new RangeError('fill: o volume tem de ter as três medidas > 0.');
    const inside = (p: readonly [number, number, number]): boolean => {
        if ('box' in shape) return true;
        const r = shape.sphere.radius;
        return (p[0] - center[0]) ** 2 + (p[1] - center[1]) ** 2 + (p[2] - center[2]) ** 2 <= r * r;
    };
    // As partículas por eixo: as que cabem inteiras na largura (com a folga do arredondamento: 0,6 / 0,1 dá 5,999…); a
    // grade centrada no volume.
    const n = half.map((h) => Math.max(0, Math.floor((2 * h) / s + 1e-9))) as [
        number,
        number,
        number,
    ];
    const out: number[] = [];
    for (let z = 0; z < n[2]; z++)
        for (let y = 0; y < n[1]; y++)
            for (let x = 0; x < n[0]; x++) {
                const p: [number, number, number] = [
                    center[0] + (x - (n[0] - 1) / 2) * s,
                    center[1] + (y - (n[1] - 1) / 2) * s,
                    center[2] + (z - (n[2] - 1) / 2) * s,
                ];
                if (inside(p)) out.push(...p);
            }
    if (out.length === 0)
        throw new RangeError(
            `fill: nenhuma partícula cabe no volume no espaçamento ${s} m — aumente o volume ou diminua o espaçamento.`,
        );
    return out;
}

/**
 * As posições de um corpo pelas opções dele: as dadas, ou as que preenchem o volume.
 * @throws Error sem nenhuma das duas, ou com as duas.
 */
export function positionsOf(
    kind: string,
    position: ArrayLike<number> | undefined,
    fill: BodyFill | undefined,
): ArrayLike<number> {
    if (position !== undefined && fill !== undefined)
        throw new Error(`${kind}: dê position ou fill, não os dois.`);
    if (position !== undefined) return position;
    if (fill !== undefined) return fillPositions(fill);
    throw new Error(`${kind}: dê position (as partículas) ou fill (o volume a preencher).`);
}
