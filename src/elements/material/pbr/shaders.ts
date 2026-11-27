import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import closureSource from '../../gpu/wgsl/math/closure.wgsl?raw';
import closureAreaSource from '../../gpu/wgsl/math/closure_area.wgsl?raw';
import closureEvalSource from '../../gpu/wgsl/math/closure_eval.wgsl?raw';
import subsurfaceSource from '../../gpu/wgsl/math/subsurface.wgsl?raw';
import pbrDfgBuildSource from '../../gpu/wgsl/kernels/pbr_dfg_build.wgsl?raw';
import { basis, bsdf, constants, finite, random } from '../../gpu/shaders/math';
import { materialPointTypes } from '../point/types/shaders';
import { ClosureSchema } from './ClosureSchema';

/**
 * Fechamento de espalhamento (spec 011): o struct `Closure`, os construtores dos lobos, a composição (`closure_add`,
 * `closure_mix`, `closure_layer`, filme fino, opacidade, normal), o adaptador da 009 (`closure_from_params`) e o
 * saneamento. Sem recursos: os nós de material o exigem.
 */
export const closure = wgslModule({
    name: 'closure',
    source: closureSource,
    requires: [materialPointTypes, finite],
    structs: [ClosureSchema],
});

/**
 * Perfil de difusão da subsuperfície (spec 011, T113; Christensen e Burley 2015): o fator de forma pelo albedo, o
 * comprimento por canal em unidades do mundo (o caminho livre médio em mm do fechamento pela escala do mundo), a
 * densidade radial, a amostragem pela inversa exata e a transmissão pela espessura. Espelho f64 em
 * `material/reference/subsurface.ts`.
 */
export const subsurface = wgslModule({
    name: 'subsurface',
    source: subsurfaceSource,
    requires: [closure],
});

/** A tabela DFG do `PbrTables` (resolver `PbrTables.dfg`), lida pelo avaliador do fechamento. */
export const pbrDfgResource = wgslResource({
    name: 'pbr_dfg',
    binding: { texture: { sample: 'f32' } },
    frequency: 'frame',
    provider: { consumer: 'PbrTables.dfg' },
});

/** Amostrador linear da tabela (resolver `PbrTables.sampler`). */
export const pbrSamplerResource = wgslResource({
    name: 'pbr_sampler',
    binding: { sampler: 'filtering' },
    frequency: 'frame',
    provider: { consumer: 'PbrTables.sampler' },
});

/**
 * Avaliação do fechamento (spec 011): `closure_eval` (luz de direção), `closure_ambient` (hemisfério), `closure_emitted`
 * e o controle de serrilhado especular, especializáveis pela constante `CLOSURE_LOBES`.
 */
export const closureEval = wgslModule({
    name: 'closure_eval',
    source: closureEvalSource,
    requires: [closure, bsdf, basis, constants, random, pbrDfgResource, pbrSamplerResource],
});

/**
 * A resposta do fechamento a uma luz de área retangular (spec 011, R19): `closure_area_eval` — cada lobo integrado sobre
 * o retângulo emissor, por pixel e sem sorteio (os especulares pelas células de uma grade polar do lobo recortadas pelo
 * retângulo; os largos por Gauss-Legendre). A fonte pode ser o retângulo, o disco ou — como o disco que mostra ao
 * ponto — a esfera (spec 042). Espelho f64 da quadratura em `material/reference/areaLight.ts`.
 */
export const closureArea = wgslModule({
    name: 'closure_area',
    source: closureAreaSource,
    requires: [closureEval, constants],
});

/** Saída do kernel da tabela DFG (a textura do `PbrTables`), privada do `PbrTablesFlow`. */
export const pbrDfgOutResource = wgslResource({
    name: 'pbr_dfg_out',
    binding: { storageTexture: { format: 'rgba16float', access: 'write' } },
    frequency: 'stage',
    provider: 'private',
});

/** Kernel que integra a tabela DFG uma vez. */
export const pbrDfgBuild = wgslModule({
    name: 'pbr_dfg_build',
    source: pbrDfgBuildSource,
    requires: [bsdf, WORKGROUP_SIZE.module, pbrDfgOutResource],
});
