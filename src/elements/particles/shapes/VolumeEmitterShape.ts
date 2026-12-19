import type { EmitterShape, EmitterShapeGpu, SpawnSample } from './EmitterShape';
import type { FogVolume } from '../../media/FogVolume';

/**
 * O volume como fonte (spec 047, T051): as partículas nascem dentro da caixa de um `FogVolume` de densidade por grade,
 * com a taxa de cada lugar proporcional à densidade dali — a fumaça que solta fuligem, o fogo que solta faíscas. A taxa
 * da fonte (`ParticleSource.rate`) é a de candidatas, espalhadas por igual na caixa; cada candidata nasce com a
 * probabilidade densidade ÷ `density` (a densidade relativa em que todas nascem). Onde a grade está vazia, nada nasce.
 * A grade lida é a do quadro anterior (a que o depósito das partículas deixou, se há um). A posição e a velocidade que
 * uma `EmitFunction` der somam-se ao ponto sorteado; o `Transform` da fonte não entra (o lugar é o do volume). O anel
 * do sistema alvo conta as candidatas, não só as nascidas.
 */
export class VolumeEmitterShape implements EmitterShape {
    constructor(
        /** O volume: a densidade dele por grade (`density: { grid }`). */
        readonly volume: FogVolume,
        /** A densidade relativa em que toda candidata nasce (> 0). Padrão 1. */
        readonly density = 1,
    ) {
        if (volume.data.grid.length === 0)
            throw new RangeError(
                'VolumeEmitterShape: o volume precisa da densidade por grade (density: { grid }).',
            );
        if (!(Number.isFinite(density) && density > 0))
            throw new RangeError(`VolumeEmitterShape: density ${density} deve ser > 0.`);
    }

    /** Na CPU, o centro do volume, parado (o sorteio pela densidade é da GPU). */
    sample(): SpawnSample {
        const c = this.volume.data.center;
        return { position: [c[0]!, c[1]!, c[2]!], velocity: [0, 0, 0] };
    }

    /** Na GPU: os vetores da forma são escritos pelo estágio (o centro em duas partes, a caixa, a grade). */
    gpu(): EmitterShapeGpu {
        return { kind: 8, a: [0, 0, 0], b: [0, 0, 0], s: [1 / this.density, 0] };
    }
}
