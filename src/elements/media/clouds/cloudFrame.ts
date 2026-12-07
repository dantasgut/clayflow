import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import type { WgslModule } from '../../../scene/shaders/WgslModule';
import { Camera } from '../../scene/Camera';
import { camerasResource } from '../../scene/resources';

/** O shader lê as matrizes das câmeras (`cameras`) em algum módulo da árvore? */
function readsCameras(shader: WgslModule, seen = new Set<WgslModule>()): boolean {
    if (shader === camerasResource) return true;
    if (seen.has(shader)) return false;
    seen.add(shader);
    return shader.requires.some((m) => readsCameras(m, seen));
}

/**
 * As nuvens calculam no mundo absoluto (a casca centrada no planeta, o ruído pela posição): os pipelines delas que leem
 * a câmera leem as matrizes no referencial absoluto (`CameraAbsolute`, spec 044) no lugar de `cameras`. Provisório até
 * os índices inteiros da fase 6 da spec 044; longe da origem, perde a exatidão do f32.
 */
export function inCloudFrame<T extends PipelineDescriptor>(descriptor: T): T {
    if (!readsCameras(descriptor.shader)) return descriptor;
    const pools = new Map(descriptor.pools ?? []);
    pools.set(camerasResource, Camera.absoluteSchema.name);
    return { ...descriptor, pools };
}
