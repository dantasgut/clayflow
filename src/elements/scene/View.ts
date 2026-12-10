import { Entity } from '../../scene/contracts/Entity';
import { ResourceState } from '../../scene/contracts/ResourceState';
import type { Resource } from '../../scene/contracts/Resource';
import type { ViewDeclaration } from '../../scene/contracts/ViewDeclaration';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../scene/descriptors/PipelineDescriptor';
import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import { Camera } from './Camera';
import type { EventBus } from '../../scene/events/EventBus';
import type { World } from '../../scene/world/World';
import type { OffscreenRenderTarget } from './RenderTarget';

/** O que uma vista além da principal recebe: o nome, a câmera e o alvo em que ela é desenhada. */
export interface ViewValues {
    /** O nome da vista, único na cena: aparece nos estágios dela no grafo do quadro (`forward@nome`). */
    readonly name: string;
    /** A câmera da vista (na cena, com o `Transform` dela). */
    readonly camera: Camera;
    /** O alvo fora da tela em que a vista é desenhada; a textura de cor dele é lida por materiais. */
    readonly target: OffscreenRenderTarget;
}

/** Dado de uma `View`: ligada (1) ou não (0). */
export interface ViewData {
    enabled: number;
}

/** O nome da vista principal: a do canvas, com a primeira câmera da cena. */
export const MAIN_VIEW = 'main';

/**
 * Uma vista do quadro (spec 044, US6): uma câmera desenhada num alvo. A principal — a primeira câmera da cena no
 * canvas — é criada pelo motor (`app.defaults.view`). Uma vista a mais desenha a cena pela câmera dela no alvo fora da
 * tela dado, com os próprios alvos do quadro e o próprio estado entre quadros dos estágios que dependem da câmera (a
 * névoa, a refração, as sondas de tela, o histórico do antisserrilhado): cada vista é relativa à câmera dela.
 *
 * ```ts
 * const mirror = new OffscreenRenderTarget({ width: 512, height: 512 });
 * app.world.insert(mirror);
 * app.world.insert(new View({ name: 'mirror', camera: rearCamera, target: mirror }));
 * ```
 *
 * A câmera de uma vista com alvo passa a ter a razão do alvo (`aspectMode` fixo). Remover a vista da cena descarta os
 * estágios dela e libera os objetos de GPU das cópias.
 */
export class View extends Entity<ViewData> implements Resource {
    /** Identidade da vista na cena; sem dados de GPU próprios. */
    static readonly schema = new StructSchema('View', { _unused: FieldType.u32 });

    state: ResourceState = ResourceState.Uninitialized;
    /** O nome da vista. */
    readonly name: string;
    /** A câmera da vista (`undefined` na principal: a primeira câmera da cena). */
    readonly camera: Camera | undefined;
    /** O alvo da vista (`undefined` na principal: o canvas). */
    readonly target: OffscreenRenderTarget | undefined;

    /** Sem valores: a vista principal. */
    constructor(values?: ViewValues) {
        super();
        this.name = values?.name ?? MAIN_VIEW;
        this.camera = values?.camera;
        this.target = values?.target;
        if (values?.name === MAIN_VIEW)
            throw new Error(`View: '${MAIN_VIEW}' é o nome da vista principal, criada pelo motor.`);
        this.data = { enabled: 1 };
        if (this.camera !== undefined && this.target !== undefined) {
            const { width, height } = this.target.data;
            this.camera.data.aspectMode = 1;
            this.camera.data.aspect = height > 0 ? width / height : 1;
            this.camera.data.targetSize = [width, height];
        }
    }

    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }

    getView(): ViewDeclaration {
        const target = this.target;
        const camera = this.camera;
        return {
            key: this.name,
            main: target === undefined,
            size: () =>
                target === undefined
                    ? { width: 1, height: 1 }
                    : { width: target.data.width, height: target.data.height },
            ...(target !== undefined ? { target: { resource: target, descId: 'color' } } : {}),
            ...(camera !== undefined
                ? { singletons: new Map<string, Resource>([[Camera.schema.name, camera]]) }
                : {}),
        };
    }
}

/** As vistas com alvo da cena, na ordem de entrada. */
export function targetViews(world: World): readonly View[] {
    const out: View[] = [];
    for (const record of world.allRecords())
        for (const r of record.resources)
            if (r instanceof View && r.camera !== undefined && r.target !== undefined) out.push(r);
    return out;
}

/**
 * O índice de cada vista por evento (spec 044, US6): a entrada e a saída de uma vista (`viewAdded`, `viewRemoved`)
 * renumeram as vistas com alvo na ordem de entrada — 1, 2… na câmera de cada uma (`Camera.data.view`; 0 é a principal).
 * A câmera da vista que saiu volta a 0. Devolve o cancelamento.
 */
export function viewIndicesByEvent(world: World, events: EventBus): () => void {
    let numbered: Camera[] = [];
    const settle = (): void => {
        const cameras = targetViews(world).map((v) => v.camera!);
        for (const camera of numbered)
            if (!cameras.includes(camera) && camera.data.view !== 0) camera.data.view = 0;
        cameras.forEach((camera, k) => {
            if (camera.data.view !== k + 1) camera.data.view = k + 1;
        });
        numbered = cameras;
    };
    settle();
    const offs = [events.on('viewAdded', settle), events.on('viewRemoved', settle)];
    return () => {
        for (const off of offs) off();
    };
}
