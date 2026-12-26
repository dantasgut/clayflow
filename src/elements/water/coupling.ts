import type { Entity } from '../../scene/contracts/Entity';
import { FieldBath } from '../fields/FieldBath';
import { DiffuseParticles, type DiffuseParticlesOptions } from '../particles/DiffuseParticles';
import { FluidBody } from '../physics/bodies/FluidBody';
import { ParticlePhysics } from '../physics/ParticlePhysics';
import { ParticleRegion } from '../physics/ParticleRegion';
import type { ShallowWater } from './ShallowWater';
import { shallowWaterBath } from './shaders';
import { WaterCoupling } from './WaterCoupling';

/** Opções de `particleWater`. Unidades do SI. */
export interface ParticleWaterOptions {
    /** O orçamento: as partículas que a região pode ter. Padrão 65 536. */
    readonly capacity?: number;
    /** Partículas por lado de célula das águas rasas (o espaçamento é o lado da célula sobre este número). Padrão 4. */
    readonly perSide?: number;
    /** O meio lado da região (m), no máximo. Padrão 1,5. */
    readonly radius?: number;
    /** Até que distância de uma vista (m) um toque aciona a região. Padrão 30. */
    readonly reach?: number;
    /** O tempo de calma (s) depois do qual a região se desfaz. Padrão 2. */
    readonly calm?: number;
    /** O volume (m³) deslocado numa célula num quadro que aciona a região. Padrão 10⁻⁴. */
    readonly trigger?: number;
    /**
     * A distância da vista (m) até onde a água é de partículas o tempo todo: a região nasce sem toque na água perto da
     * vista (a célula mais perto e mais funda) e anda atrás dela, uma célula por quadro em cada eixo; a vista além
     * dessa distância de toda a água, a região se desfaz depois do tempo de calma. Padrão 0: desligado.
     */
    readonly follow?: number;
    /**
     * A maior profundidade (m) da água onde a região pode nascer: dá os subpassos do solver das partículas (a coluna
     * de muitas camadas cede sob o próprio peso com poucos; um subpasso a cada 2,7 camadas). Padrão 1.
     */
    readonly depth?: number;
    /**
     * As cotas (m) entre as quais as partículas podem existir: [a mais baixa, a mais alta]. Padrão [−12 000, 12 000] —
     * qualquer água do relevo; a altura do domínio não custa memória (a tabela de vizinhos se repete nele).
     */
    readonly vertical?: readonly [number, number];
    /** A aparência da água de partículas (uma `MaterialFunction`, a mesma da água ampla); sem ela não é desenhada. */
    readonly look?: Entity<object>;
    /**
     * A espuma, o borrifo e as bolhas da água de partículas (as partículas secundárias, `DiffuseParticles`, com o corpo
     * da região como origem): nascem onde a água prende ar, na crista e no impacto. `true`: com os padrões; ou as opções
     * de `DiffuseParticles` (as faixas dos potenciais, as taxas, a vida, a aparência — na escala da cena). Padrão: não.
     */
    readonly spray?: boolean | Omit<DiffuseParticlesOptions, 'source'>;
}

/** O que `particleWater` cria, para inserir na cena. */
export interface ParticleWater {
    /** O acoplamento. */
    readonly coupling: WaterCoupling;
    /** O corpo de fluido das partículas (PBF, só a reserva). */
    readonly particles: FluidBody;
    /** O domínio das partículas: a extensão das águas rasas. */
    readonly physics: ParticlePhysics;
    /** A região (as paredes postas pela GPU). */
    readonly region: ParticleRegion;
    /** Tudo, na ordem de inserir. */
    readonly entities: readonly Entity<object>[];
    /** A espuma, o borrifo e as bolhas (com `spray`). */
    readonly spray: DiffuseParticles | undefined;
}

/**
 * A água de partículas acionada sobre as águas rasas `water` (spec 050, US4): onde um corpo as toca perto de uma vista,
 * a água de uma caixa em volta passa a ser de partículas — com respingo, coroa e o que a água em coluna não faz — e
 * volta a ser das águas rasas quando acalma. Cria o domínio das partículas (a extensão das águas rasas), o corpo de
 * fluido com o orçamento de partículas, a região e o acoplamento; insira `entities` na cena. O domínio das partículas é
 * um por cena: uma cena com esta água não declara outro `ParticlePhysics`.
 */
export function particleWater(
    water: ShallowWater,
    options: ParticleWaterOptions = {},
): ParticleWater {
    const perSide = Math.max(1, Math.trunc(options.perSide ?? 4));
    const spacing = water.cell / perSide;
    const [nx, nz] = water.resolution;
    const [x0, z0] = water.origin;
    const [low, high] = options.vertical ?? [-12000, 12000];
    const physics = new ParticlePhysics({
        particleSpacing: spacing,
        // O PBF propaga a pressão cerca de um raio do núcleo por iteração: com um subpasso, a coluna de 16 camadas
        // assentava com 30 % menos água do que a grade na mesma altura; com 6, 7 % (medido, smoke `waterCoupling`).
        substeps: Math.max(1, Math.ceil((options.depth ?? 1) / (2.7 * spacing))),
        domainMin: [x0 - 0.5 * water.cell, low, z0 - 0.5 * water.cell],
        domainMax: [x0 + (nx - 0.5) * water.cell, high, z0 + (nz - 0.5) * water.cell],
    });
    // Sempre acordado: as partículas nascem e somem pela GPU, sem a CPU saber.
    const particles = new FluidBody({
        solver: 'PBF',
        capacity: Math.max(1, Math.trunc(options.capacity ?? 65536)),
        sleeps: false,
    });
    if (options.look !== undefined) particles.add(options.look);
    const region = new ParticleRegion(particles.reserve);
    const coupling = new WaterCoupling({
        particles,
        cells: water.cells,
        cell: water.cell,
        perSide,
        anchor: physics.anchor,
        ...(options.radius === undefined ? {} : { radius: options.radius }),
        ...(options.reach === undefined ? {} : { reach: options.reach }),
        ...(options.calm === undefined ? {} : { calm: options.calm }),
        ...(options.trigger === undefined ? {} : { trigger: options.trigger }),
        ...(options.follow === undefined ? {} : { follow: options.follow }),
    });
    // No desenho, a superfície das partículas se junta à das águas rasas: o campo cobre meia célula além das paredes
    // (até onde a malha das águas rasas tem o buraco) com a água de fora.
    const bath = new FieldBath({
        body: particles,
        level: shallowWaterBath,
        margin: 0.5 * water.cell,
        radius: options.radius ?? 1.5,
        depth: options.depth ?? 1,
    });
    const spray =
        options.spray === undefined || options.spray === false
            ? undefined
            : new DiffuseParticles({
                  ...(options.spray === true ? {} : options.spray),
                  source: particles,
              });
    return {
        coupling,
        particles,
        physics,
        region,
        spray,
        entities: [
            physics,
            region,
            particles,
            coupling,
            bath,
            ...(spray === undefined ? [] : [spray]),
        ],
    };
}
