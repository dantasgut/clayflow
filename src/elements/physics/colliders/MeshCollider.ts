import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { GraphGeometry } from '../../geometry/GraphGeometry';
import { SurfaceCollider, type SurfaceColliderData } from './SurfaceCollider';

/** Opções do `MeshCollider`. */
export interface MeshColliderOptions {
    /**
     * Os triângulos da malha, no espaço da entidade: 9 números por triângulo (`x, y, z` de cada vértice), com a face de
     * fora no sentido anti-horário. A malha fechada tem dentro e fora; a aberta (um terreno, uma parede) barra pelo lado
     * da frente das faces.
     */
    readonly triangles: ArrayLike<number>;
    /**
     * Em vez dos `triangles` da CPU: a malha escrita pela GPU de uma `GraphGeometry` da mesma entidade (spec 049). O
     * colisor é refeito na GPU toda vez que o grafo reescreve a geometria, na contagem de triângulos que ele decidiu
     * (a capacidade da geometria dimensiona o colisor). Veja `MeshCollider.fromGraph`.
     */
    readonly source?: GraphGeometry;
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
    /**
     * O contato com a malha parada (spec 046, T072): `'triangles'` — a distância exata aos triângulos perto da malha,
     * pela árvore de volumes dela montada na GPU na criação (sem tranco nas arestas internas, sem o arredondamento da
     * célula); longe dela, o campo. `'field'` (padrão) — só o campo assado.
     */
    readonly contact?: 'field' | 'triangles';
}

/** Palavras da faixa dos triângulos por triângulo: os vértices (12), os nós da árvore (16, 2n − 1 nós de 8) e as
 * normais vizinhas das três arestas (12). */
export const MESH_TRIANGLE_WORDS = 40;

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
    /** O contato pelos triângulos (a faixa deles no fim do campo) ou só pelo campo. */
    readonly contact: 'field' | 'triangles';

    /**
     * Colisor da malha que um grafo de geometria escreve na `GraphGeometry` `geometry` (da mesma entidade; spec 049): os
     * triângulos ficam na GPU — a contagem viva vem do registro indireto da geometria — e o campo e a árvore de volumes
     * são refeitos na GPU quando o grafo reescreve a malha, sem leitura de volta. O contato é pelos triângulos
     * (`'triangles'`) por padrão. A malha é aberta por padrão (um terreno): `closed: true` pede o sinal pela paridade.
     */
    static fromGraph(
        geometry: GraphGeometry,
        options: Omit<MeshColliderOptions, 'triangles' | 'source'> = {},
    ): MeshCollider {
        return new MeshCollider({
            contact: 'triangles',
            closed: false,
            ...options,
            triangles: [],
            source: geometry,
        });
    }

    /** A geometria de grafo de que o colisor lê os triângulos (spec 049), ou `undefined` (triângulos da CPU). */
    readonly source: GraphGeometry | undefined;

    constructor(options: MeshColliderOptions) {
        const source = options.source;
        const n = source === undefined ? options.triangles.length : source.indexCount * 3;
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
        this.source = source;
        this.triangleCount = n / 9;
        this.closed = options.closed ?? true;
        this.contact = options.contact ?? 'field';
        if (this.contact !== 'field' && this.contact !== 'triangles')
            throw new RangeError(`MeshCollider: contato '${String(this.contact)}' desconhecido.`);
        const vertices = new Float32Array(this.triangleCount * 12);
        // Com a fonte numa geometria de grafo, a GPU escreve os vértices: nada a validar nem a enviar.
        for (let v = 0; source === undefined && v < this.triangleCount * 3; v++) {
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

    /**
     * O registro e o campo do colisor de superfície — com o contato pelos triângulos, a faixa deles no fim do campo,
     * depois das cópias (`meshRegion`) —, mais os vértices dos triângulos (enviados na inserção).
     */
    override getDescriptors(): readonly GPUDescriptor[] {
        const base = super
            .getDescriptors()
            .map((d) =>
                d.id === 'field' && this.contact === 'triangles'
                    ? { ...d, count: this.meshRegion + this.triangleCount * MESH_TRIANGLE_WORDS }
                    : d,
            );
        return [
            ...base,
            {
                id: 'triangles',
                role: 'storage-ro',
                schema: MeshCollider.vertexSchema,
                count: this.triangleCount * 3,
                // Da CPU, enviados na inserção; de uma geometria de grafo, escritos pela GPU (a passada de reunião).
                upload: this.source === undefined ? 'initial' : 'never',
            },
        ];
    }

    /** O início da faixa dos triângulos no campo (palavras a partir do começo dele): depois de todas as cópias. */
    get meshRegion(): number {
        return this.data.copies * this.data.copy_stride;
    }
}
