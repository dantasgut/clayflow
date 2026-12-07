import { wgslModule } from '../../../scene/shaders/WgslModule';
import { wgslResource } from '../../../scene/shaders/WgslResource';
import { sharedConstant } from '../../../scene/shaders/SharedConstant';
import { slot } from '../../../scene/flows/slots';
import { WORKGROUP_SIZE } from '../../../scene/shaders/engineConstants';
import { constants, positionBlock } from '../../gpu/shaders/math';
import lightStateSource from '../../gpu/wgsl/lighting/light_state.wgsl?raw';
import lightStateReadSource from '../../gpu/wgsl/lighting/light_state_read.wgsl?raw';
import { LIGHT_LIMIT } from '../lightLimit';
import {
    LightState,
    LIGHT_STATE_HEADER,
    LIGHT_STATE_VISIBLE,
    LIGHT_STATE_WORDS,
} from '../LightState';
import {
    activeCameraResource,
    camerasResource,
    lightSourcesResource,
    lightsWriteResource,
} from '../resources';
import { lightIncoming } from '../lightSource/shaders';

/** O slot do canal do estado das fontes (spec 042, R10; constituição VII): quem o grava e quem o lê. */
export const lightStateSlot = Object.freeze({
    lightState: slot.channel(LightState.schema, 'state'),
});

const words = (
    name: string,
    access: 'read' | 'read_write',
    lag: 0 | 1,
): ReturnType<typeof wgslResource> =>
    wgslResource({
        name,
        binding: { storage: access },
        type: { wgsl: 'u32', array: true },
        frequency: 'stage',
        provider: { slot: 'lightState', lag },
    });

/** As fatias da série: a do quadro escrita pelo `LightStateFlow`, a do anterior, e a do quadro lida pelos outros. */
export const lightStateResources = Object.freeze({
    out: words('light_state_out', 'read_write', 0),
    previous: words('light_state_previous', 'read', 1),
    state: words('light_state', 'read', 0),
    params: wgslResource({
        name: 'light_state_params',
        binding: { uniform: true },
        type: { schema: LightState.schema },
        frequency: 'frame',
        provider: { consumer: 'LightState.params' },
    }),
});

/** O layout da série (`LightState.ts`), partilhado pelo kernel e pela leitura. */
const layout = [
    sharedConstant('LIGHT_STATE_HEADER', LIGHT_STATE_HEADER, 'u32').module,
    sharedConstant('LIGHT_STATE_VISIBLE', LIGHT_STATE_VISIBLE, 'u32').module,
    sharedConstant('LIGHT_STATE_WORDS', LIGHT_STATE_WORDS, 'u32').module,
];

/** O kernel do estado das fontes: os retratos, a mudança por luz e a lista das visíveis a raios. */
export const lightStateKernel = wgslModule({
    name: 'light_state_detect',
    source: lightStateSource,
    requires: [
        WORKGROUP_SIZE.module,
        constants,
        positionBlock,
        lightsWriteResource,
        lightSourcesResource,
        camerasResource,
        activeCameraResource,
        LIGHT_LIMIT.module,
        lightIncoming,
        ...layout,
        lightStateResources.params,
        lightStateResources.out,
        lightStateResources.previous,
    ],
});

/**
 * A leitura do estado das fontes: a contagem, as fontes visíveis a raios e a mudança das luzes (`lights_changed`,
 * `lights_changed_coarse`, `light_changed`). Quem a requer declara o slot `lightStateSlot`.
 */
export const lightStateRead = wgslModule({
    name: 'light_state_read',
    source: lightStateReadSource,
    requires: [...layout, lightStateResources.state],
});
