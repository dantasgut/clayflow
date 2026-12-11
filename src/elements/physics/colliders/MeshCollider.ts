import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { SurfaceCollider, type SurfaceColliderData } from './SurfaceCollider';

/** Opções do `MeshCollider`. */
export interface MeshColliderOptions {
    /**
     * Os triângulos da malha, no espaço da entidade: 9 números por triângulo (`x, y, z` de cada vértice), com a face de
     * fora no sentido anti-horário. A malha fechada tem dentro e fora; a aberta (um terreno, uma parede) barra pelo lado
     * da frente das faces.
     */
    readonly triangles: ArrayLike<number>;
    /** Resolução do campo de distância `[n, n, n]` (padrão 64³). Um número vale para os três eixos. */
    readonly resolution?: number | readonly number[];
    /** Folga de contato (m), somada ao raio de quem colide. Padrão 0. */
    readonly margin?: number;
    /** Células de folga em volta da caixa da malha. Padrão 2. */
    readonly band?: number;
    /**
     * A malha é fechada (tem dentro e fora): o lado de cada ponto sai da paridade das faces que um raio cruza, exata a
     * qualquer distância. Padrão `true`. Com `false` (um terreno, uma parede), o lado é o da frente da face mais próxima.
     */
    readonly closed?: boolean;
}

/** Dado de um `MeshCollider`: o registro do colisor de superfície e os vértices dos triângulos. */
export interface MeshColliderData extends SurfaceColliderData {
    /** Os vértices dos triângulos (descritor `triangles`): `x, y, z, 1` por vértice, três por triângulo. */
    triangles: Float32Array;
}

/**
 * Colisor de malha de triângulos (P2): um colisor de superfície (`SurfaceCollider`, modo distância) cujo campo de
 * distância com sinal é construído na GPU a partir dos triângulos — a semeadura exata e o jump flooding das superfícies
 * paramétricas, e o sinal pela paridade das faces que um raio cruza (malha fechada) ou pela normal da face (aberta). Por ser um colisor de superfície, corpos rígidos,
 * fluidos, corpos moles e emissores colidem com ele pela fronteira comum, sem caminho próprio em cada solver. A
 * transformação é a da entidade (`Transform`); o campo é construído uma vez, e quando a entidade se move só a
 * transformação dele é refeita. Unilateral: a malha não é empurrada.
 * A precisão é a do campo: detalhes menores que a célula (a caixa da malha dividida pela resolução) somem.
 */
export class MeshCollider extends SurfaceCollider {
    /** Um vértice de triângulo no buffer `triangles`. */
    static readonly vertexSchema = new StructSchema('MeshColliderVertex', {
        position: FieldType.vec4f,
    });

    /** Os vértices dos triângulos como vão para a GPU: `x, y, z, 1` por vértice. */
    readonly vertices: Float32Array;
    /** Número de triângulos. */
    readonly triangleCount: number;
    /** A malha é fechada (o sinal da distância pela paridade das faces cruzadas). */
    readonly closed: boolean;

    constructor(options: MeshColliderOptions) {
        const n = options.triangles.length;
        if (n < 9 || n % 9 !== 0) {
            throw new RangeError(
                `MeshCollider: triangles tem ${n} números (9 por triângulo, ao menos um).`,
            );
        }
        super({
            mode: 'distance',
            // A amostragem é da superfície paramétrica; a malha tem os triângulos dela.
            sampling: [2, 2],
            ...(options.resolution === undefined ? {} : { resolution: options.resolution }),
            ...(options.margin === undefined ? {} : { margin: options.margin }),
            ...(options.band === undefined ? {} : { band: options.band }),
            // Uma cópia só: a malha não anima por dentro; quando a entidade se move, muda só a transformação.
            steps: 1,
        });
        this.triangleCount = n / 9;
        this.closed = options.closed ?? true;
        const vertices = new Float32Array(this.triangleCount * 12);
        for (let v = 0; v < this.triangleCount * 3; v++) {
            for (let c = 0; c < 3; c++) {
                const value = options.triangles[v * 3 + c]!;
                if (!Number.isFinite(value))
                    throw new RangeError(`MeshCollider: triangles[${v * 3 + c}] não é finito.`);
                vertices[v * 4 + c] = value;
            }
            vertices[v * 4 + 3] = 1;
        }
        this.vertices = vertices;
        (this.data as MeshColliderData).triangles = vertices;
    }

    /** O registro e o campo do colisor de superfície, mais os vértices dos triângulos (enviados na inserção). */
    override getDescriptors(): readonly GPUDescriptor[] {
        return [
            ...super.getDescriptors(),
            {
                id: 'triangles',
                role: 'storage-ro',
                schema: MeshCollider.vertexSchema,
                count: this.triangleCount * 3,
                upload: 'initial',
            },
        ];
    }
}
