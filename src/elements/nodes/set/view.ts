import { defineNode } from '../../../scene/graph/NodeDefinition';
import { VIEW_TAG } from '../../../scene/graph/queryRuntime';
import { wgslModule } from '../../../scene/shaders/WgslModule';
import { positionBlock, xformAffine } from '../../gpu/shaders/math';
import { rayReferencePoint } from '../../raytrace/shaders';
import { worldsResource } from '../../scene/resources';
import { SCENE_REFERENCE_TAG } from './query';

// O nó de regra que lê a vista ativa (spec 050): a posição da câmera no espaço local do dono do grafo — o centro de um
// campo em grade que acompanha quem olha. O grafo que o usa roda depois de a câmera do quadro estar composta (o estágio
// dos grafos que leem a cena) e de novo quando a câmera ou o dono se movem; sem câmera na cena, vale a origem do mundo.

const code = wgslModule({
    name: 'node_view_position',
    source: /* wgsl */ `
// A posição da câmera ativa no espaço local do dono do grafo (spec 050): a origem do referencial do quadro levada pela
// inversa da matriz de mundo do dono nesse referencial.
fn node_view_position(owner: u32) -> vec3f {
    let r = ray_reference();
    let w = worlds[owner];
    let m = world_relative(w.world, w.block, r.block, r.origin);
    return (affine_inverse(m) * vec4f(0.0, 0.0, 0.0, 1.0)).xyz;
}
`,
    requires: [rayReferencePoint.ready, worldsResource, xformAffine, positionBlock],
});

/**
 * `nodes.view.position`: a posição da câmera ativa no espaço local do dono do grafo. Ligado à entrada `center` de
 * `nodes.set.cells`, o campo acompanha a vista.
 */
export const viewPosition = defineNode({
    name: 'view.position',
    outputs: { value: 'vec3f' },
    params: { owner: { type: 'u32', default: 0 } },
    code,
    fn: 'node_view_position',
    tags: [SCENE_REFERENCE_TAG, VIEW_TAG],
    runtime: { owner: 'owner' },
});
