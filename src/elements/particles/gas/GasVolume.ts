import { Entity } from '../../../scene/contracts/Entity';
import type { Resource } from '../../../scene/contracts/Resource';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { wordBuffer } from '../../gpu/compute/schemas';
import type { BrickCapacity } from '../../gpu/shaders/bricks';
import type { FogVolume } from '../../media/FogVolume';
import { FOG_SHAPE } from '../../media/schemas';
import { gasBricksPerAxis, gasBufferWords, GasVolumeSchema } from './schemas';

/** Opções de um `GasVolume`. */
export interface GasVolumeOptions {
    /**
     * O volume de névoa do gás: a caixa dele é a do gás, e a grade dele (`density: { grid }`; com `grid.full` para a
     * temperatura acender a chama, `incandescence`) é a imagem — o albedo, a extinção e a anisotropia são o material.
     */
    readonly volume: FogVolume;
    /** Lado do voxel da grade do gás (m). Padrão: o maior lado da caixa dividido por 64. */
    readonly voxel?: number;
    /**
     * O empuxo: a aceleração (m/s²), na direção `up`, da fumaça de densidade 1 por kelvin acima da temperatura
     * ambiente (o gás guarda o calor da fumaça — a densidade vezes os kelvins —, e é ele que empurra). Padrão 0,0335 (a
     * gravidade dividida pela temperatura ambiente: o gás ideal).
     */
    readonly buoyancy?: number;
    /** O peso da fumaça: a aceleração (m/s²) para baixo por unidade de densidade relativa. Padrão 0. */
    readonly weight?: number;
    /** A temperatura ambiente (K). Padrão 293. */
    readonly ambient?: number;
    /** A direção de cima (unitária). Padrão +Y. */
    readonly up?: readonly [number, number, number];
    /**
     * O confinamento de vórtices (Fedkiw et al. 2001): quanto da energia dos redemoinhos, que a advecção dissipa, volta
     * a eles. Padrão 2; 0 desliga.
     */
    readonly vorticity?: number;
    /** A dissipação da fumaça (1/s): a densidade cai a 1/e em 1/dissipação segundos. Padrão 0 (a fumaça se conserva). */
    readonly dissipation?: number;
    /** O resfriamento (1/s): a temperatura da fumaça volta à ambiente. Padrão 0,5. */
    readonly cooling?: number;
    /**
     * As iterações da pressão por passo (cada uma, as duas cores) — o orçamento declarado do passo: mais iterações
     * deixam menos divergência. Padrão 12.
     */
    readonly iterations?: number;
    /** A sobrerrelaxação das iterações da pressão, em [1, 2). Padrão 1,7. */
    readonly relaxation?: number;
    /**
     * A fração dos blocos da caixa que a grade esparsa guarda (a memória do gás): a fumaça, o calor e um bloco de folga
     * em volta deles. Além dela, os blocos novos ficam de fora. Padrão 0,5.
     */
    readonly occupancy?: number;
    /**
     * Os limiares abaixo dos quais um bloco sai da grade: a densidade relativa e o calor (densidade × kelvins). Padrão
     * 0,001 e 0,5.
     */
    readonly threshold?: { readonly density?: number; readonly temperature?: number };
}

/** Dado de um `GasVolume`: a grade, as capacidades e o uniform (escrito pelo estágio quando o volume muda). */
export interface GasVolumeData extends BrickCapacity {
    voxel: number;
    /** Voxels por eixo. */
    size: number[];
    buoyancy: number;
    weight: number;
    ambient: number;
    up: number[];
    vorticity: number;
    dissipation: number;
    cooling: number;
    iterations: number;
    relaxation: number;
    thresholdDensity: number;
    thresholdTemperature: number;
    params: [Record<string, number[]>];
}

function powerOfTwo(n: number): number {
    let p = 1;
    while (p < n) p *= 2;
    return p;
}

/**
 * Um volume de gás (Camada 3, spec 047, US3): fumaça e fogo simulados numa grade — a velocidade, a densidade da fumaça
 * e a temperatura do ar dentro da caixa de um `FogVolume`. O gás quente sobe (o empuxo), forma redemoinhos (o
 * confinamento de vórtices), contorna os colisores da cena e é incompressível (a projeção). As partículas são as fontes
 * (`ParticleDeposit` com o gás de destino: a densidade e o calor que elas carregam) e os traçadores (`GasField`: o
 * campo de força com a velocidade do gás). A imagem é a grade do `FogVolume`, escrita a cada passo: a fumaça recebe a
 * luz da cena, projeta sombra e, com a temperatura, emite (`incandescence`). A grade é esparsa — blocos de 8³ voxels só
 * onde há fumaça ou calor, na tabela de blocos comum às grades esparsas do motor —, com as velocidades nas faces dos
 * voxels (a grade escalonada). O estado entre quadros fica em canais temporais (spec 037). Uma entidade própria:
 * `world.insert(new GasVolume({ volume }))`, com o `FogVolume` também na cena.
 */
export class GasVolume extends Entity<GasVolumeData> implements Resource {
    /** Parâmetros (uniform). */
    static readonly schema = GasVolumeSchema;

    state: ResourceState = ResourceState.Uninitialized;
    /** O volume de névoa: a caixa e a imagem do gás. */
    readonly volume: FogVolume;

    constructor(options: GasVolumeOptions) {
        super();
        const fog = options.volume.data;
        if (fog.shape !== FOG_SHAPE.box)
            throw new RangeError('GasVolume: o volume de névoa do gás precisa ser uma caixa.');
        if (fog.grid.length === 0)
            throw new RangeError(
                'GasVolume: o volume de névoa precisa da densidade por grade (density: { grid }).',
            );
        this.volume = options.volume;
        const sides = fog.extent.slice(0, 3).map((e) => 2 * e);
        const voxel = options.voxel ?? Math.max(...sides) / 64;
        if (!(Number.isFinite(voxel) && voxel > 0))
            throw new RangeError(`GasVolume: voxel ${voxel} deve ser > 0.`);
        const size = sides.map((s) => Math.max(1, Math.round(s / voxel)));
        const perAxis = gasBricksPerAxis(size);
        if (perAxis.some((n) => n > 511))
            throw new RangeError(
                `GasVolume: ${size.join(' × ')} voxels passam do alcance da grade (4080 por eixo).`,
            );
        const occupancy = options.occupancy ?? 0.5;
        if (!(occupancy > 0 && occupancy <= 1))
            throw new RangeError(`GasVolume: occupancy ${occupancy} em (0, 1].`);
        const bricks = Math.max(8, Math.ceil(occupancy * perAxis[0] * perAxis[1] * perAxis[2]));
        const iterations = options.iterations ?? 12;
        if (!(Number.isInteger(iterations) && iterations >= 1 && iterations <= 256))
            throw new RangeError(`GasVolume: iterations ${iterations} em [1, 256].`);
        const relaxation = options.relaxation ?? 1.7;
        if (!(relaxation >= 1 && relaxation < 2))
            throw new RangeError(`GasVolume: relaxation ${relaxation} em [1, 2).`);
        const up = [...(options.up ?? [0, 1, 0])];
        const length = Math.hypot(up[0]!, up[1]!, up[2]!);
        if (!(length > 0)) throw new RangeError('GasVolume: up não pode ser zero.');
        this.data = {
            bricks,
            // A tabela com no máximo ¼ dos baldes ocupados: as sondagens ficam curtas.
            table: powerOfTwo(4 * bricks),
            voxel,
            size,
            buoyancy: options.buoyancy ?? 9.81 / 293,
            weight: options.weight ?? 0,
            ambient: options.ambient ?? 293,
            up: up.map((c) => c / length),
            vorticity: options.vorticity ?? 2,
            dissipation: options.dissipation ?? 0,
            cooling: options.cooling ?? 0.5,
            iterations,
            relaxation,
            thresholdDensity: options.threshold?.density ?? 0.001,
            thresholdTemperature: options.threshold?.temperature ?? 0.5,
            params: [GasVolumeSchema.applyDefaults({}) as Record<string, number[]>],
        };
        for (const [name, value] of [
            ['buoyancy', this.data.buoyancy],
            ['weight', this.data.weight],
            ['ambient', this.data.ambient],
            ['vorticity', this.data.vorticity],
            ['dissipation', this.data.dissipation],
            ['cooling', this.data.cooling],
        ] as const)
            if (!(Number.isFinite(value) && value >= 0))
                throw new RangeError(`GasVolume: ${name} ${value} deve ser ≥ 0.`);
    }

    /** As capacidades da grade esparsa (blocos e baldes da tabela). */
    get capacity(): BrickCapacity {
        return { bricks: this.rawData.bricks, table: this.rawData.table };
    }

    /**
     * O uniform; a tabela de blocos e o estado, cada um um canal temporal de duas fatias (spec 037) que gira na
     * gravação — o passo lê a fatia anterior e escreve a do quadro, e nos quadros sem passo a atual segue a mais
     * recente; e as fontes do quadro (o depósito das partículas as soma antes do passo, que as recolhe e zera).
     */
    getDescriptors(): readonly GPUDescriptor[] {
        const words = gasBufferWords(this.capacity);
        return [
            { id: 'params', role: 'uniform', schema: GasVolume.schema },
            { ...wordBuffer('table', words.table * 4), history: { depth: 2, rotate: 'write' } },
            { ...wordBuffer('state', words.state * 4), history: { depth: 2, rotate: 'write' } },
            wordBuffer('sources', words.sources * 4),
            // As medidas do último passo (a soma da densidade, a divergência que sobrou, a maior velocidade).
            wordBuffer('stats', 16),
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
