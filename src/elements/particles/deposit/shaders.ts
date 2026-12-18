import { NONE, WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { wgslModule, type WgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import { fixedPoint } from '../../gpu/compute/shaders';
import { positionBlock } from '../../gpu/shaders/math';
import { particlePoolResource } from '../../material/renderResources';
import { PARTICLE_ALIVE } from '../shaders';
import depositSource from '../../gpu/wgsl/media/particle_deposit.wgsl?raw';
import resolveSource from '../../gpu/wgsl/media/particle_deposit_resolve.wgsl?raw';

/** Recursos do depósito das partículas num volume (spec 047, T049), privados do estágio. */
export const particleDepositResources = {
    /** As palavras do depósito (o sistema, o volume, as grandezas). */
    body: wgslResource({
        name: 'pd_body',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    /** A vida das partículas do sistema (o pool `ParticleLife` dele, em palavras). */
    life: wgslResource({
        name: 'pd_life',
        binding: { storage: 'read' },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    /** As somas em ponto fixo: cinco por nó da grade. */
    sums: wgslResource({
        name: 'pd_sums',
        binding: { storage: 'read_write' },
        type: { wgsl: 'atomic<i32>', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
    /** A grade do volume (o descritor `grid` do `FogVolume`). */
    grid: wgslResource({
        name: 'pd_grid',
        binding: { storage: 'read_write' },
        type: { wgsl: 'f32', array: true },
        frequency: 'stage',
        provider: 'private',
    }),
} as const;

/**
 * O depósito (`particle_deposit.wgsl`): uma invocação por partícula do sistema. `look`: o módulo do desenho do layout
 * dos atributos do sistema (a cor e a temperatura de cada partícula). Memorizado por módulo.
 */
export function particleDepositOf(look: WgslModule): WgslModule {
    let out = deposits.get(look);
    if (out === undefined) {
        out = wgslModule({
            name: `particle_deposit:${look.name}`,
            source: depositSource,
            requires: [
                positionBlock,
                fixedPoint,
                NONE.module,
                WORKGROUP_SIZE.module,
                PARTICLE_ALIVE.module,
                particlePoolResource,
                particleDepositResources.body,
                particleDepositResources.life,
                particleDepositResources.sums,
                look,
            ],
        });
        deposits.set(look, out);
    }
    return out;
}

const deposits = new WeakMap<WgslModule, WgslModule>();

/** As constantes e os acessores das palavras do depósito, para os passes que não são o do depósito na névoa. */
export const depositWords = wgslModule({
    name: 'particle_deposit_words',
    // Só o cabeçalho de `particle_deposit.wgsl` (até o primeiro ponto de entrada): as constantes e os acessores.
    source: depositSource.slice(0, depositSource.indexOf('@compute')),
    requires: [particleDepositResources.body],
});

/** A grade do volume pelas somas (`particle_deposit_resolve.wgsl`): uma invocação por nó. */
export const particleDepositResolve = wgslModule({
    name: 'particle_deposit_resolve',
    source: resolveSource,
    requires: [
        depositWords,
        fixedPoint,
        WORKGROUP_SIZE.module,
        particleDepositResources.sums,
        particleDepositResources.grid,
    ],
});
