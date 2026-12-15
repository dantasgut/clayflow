import type { EmitterShape, EmitterShapeGpu, SpawnSample } from './EmitterShape';
import type { MeshGeometry } from '../../geometry/MeshGeometry';

/**
 * A malha de emissão (spec 047, T023): a partícula nasce num ponto da superfície da malha `geometry` sorteado por área
 * (no espaço do objeto da fonte: o `Transform` dela), com a velocidade `speed` pela normal do triângulo, somados ao que
 * uma `EmitFunction` der. A tabela de áreas é calculada na GPU quando a fonte entra e quando a malha muda. A malha
 * precisa estar na cena (os buffers dela).
 */
export class MeshEmitterShape implements EmitterShape {
    constructor(
        readonly geometry: MeshGeometry,
        readonly speed = 0,
    ) {
        if (!Number.isFinite(speed)) throw new RangeError('MeshEmitterShape: speed inválido.');
        if (geometry.indexCount < 3)
            throw new RangeError('MeshEmitterShape: a malha precisa de triângulos.');
    }

    /** Na CPU, o primeiro vértice da malha, parado (o sorteio por área é da GPU). */
    sample(): SpawnSample {
        return { position: [0, 0, 0], velocity: [0, 0, 0] };
    }

    /** Na GPU: `s.x` a velocidade pela normal; o ponto vem da malha (`emit_mesh.wgsl`). */
    gpu(): EmitterShapeGpu {
        return { kind: 6, a: [0, 0, 0], b: [0, 0, 0], s: [this.speed, 0] };
    }
}
