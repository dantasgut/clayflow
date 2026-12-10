import { describe, expect, it, vi } from 'vitest';
import { Entity } from '../contracts/Entity';
import { ResourceState } from '../contracts/ResourceState';
import type { Resource } from '../contracts/Resource';
import type { ViewDeclaration } from '../contracts/ViewDeclaration';
import type { GPUDescriptor } from '../descriptors/GPUDescriptor';
import { FieldType } from '../descriptors/FieldType';
import { StructSchema } from '../descriptors/StructSchema';
import { ProbeBody, ProbeCam, ProbeFlow, probeParams, probeScene } from './helpers/probeFlow';

/** A câmera de prova com o uniforme por vista e uma textura do tamanho do alvo, com série. */
class ViewCam extends ProbeCam {
    override getDescriptors(): readonly GPUDescriptor[] {
        return [
            ...super.getDescriptors().map((d) => ({ ...d, scope: 'view' as const })),
            {
                id: 'history',
                role: 'texture',
                scope: 'view',
                textureShape: { format: 'rgba16float', sizeFromCanvas: true },
                history: { depth: 2 },
            },
            {
                id: 'shared',
                role: 'texture',
                textureShape: { format: 'rgba8unorm', width: 4, height: 4 },
            },
        ];
    }
}

/** Uma vista de prova: a chave, o tamanho do alvo e se é a principal. */
class ProbeView extends Entity implements Resource {
    static readonly schema = new StructSchema('ProbeView', { _unused: FieldType.u32 });
    state: ResourceState = ResourceState.Uninitialized;
    constructor(
        private readonly key: string,
        private readonly main = false,
    ) {
        super();
        this.data = {};
    }
    /** O tamanho do alvo. */
    target = { width: 64, height: 32 };
    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }
    getPipelineDescriptors() {
        return [];
    }
    getView(): ViewDeclaration {
        return {
            key: this.key,
            main: this.main,
            size: () => this.target,
        };
    }
}

describe('spec 044, US6 — as vistas na Camada 2', () => {
    it('a vista ganha a cópia dos descritores por vista, com o tamanho do alvo dela e a série própria', async () => {
        const { scene } = await probeScene();
        const rs = scene.resourceSystem;
        const cam = new ViewCam();
        scene.world.insert(cam);
        expect(rs.views()).toEqual([]);
        scene.world.insert(new ProbeView('main', true));
        expect(rs.views()).toEqual([]);
        scene.world.insert(new ProbeView('mirror'));
        expect(rs.views()).toEqual(['mirror']);
        const dir = rs.directoryOf('mirror');
        // O uniforme e a série: outros objetos; a textura sem a marca: a mesma.
        expect(dir.bufferOf(cam, 'cam')).toBeDefined();
        expect(dir.bufferOf(cam, 'cam')).not.toBe(rs.bufferOf(cam, 'cam'));
        expect(dir.textureOf(cam, 'shared')).toBe(rs.textureOf(cam, 'shared'));
        expect(rs.textureOf(cam, 'history')).toMatchObject({ width: 800, height: 600 });
        expect(dir.textureOf(cam, 'history')).toMatchObject({ width: 64, height: 32 });
        const own = dir.channelOf(cam, 'history')!;
        expect(own).not.toBe(rs.channelOf(cam, 'history'));
        expect(own.depth).toBe(2);
        // As fatias da série da vista são outras texturas.
        expect(own.texture(0)).not.toBe(rs.channelOf(cam, 'history')!.texture(0));
        expect(own.texture(0)).toMatchObject({ width: 64, height: 32 });
    });

    it('o Resource que entra depois da vista ganha a cópia; o que sai a perde; a vista que sai libera todas', async () => {
        const { scene, counting } = await probeScene();
        const rs = scene.resourceSystem;
        const view = new ProbeView('mirror');
        scene.world.insert(view);
        const cam = new ViewCam();
        scene.world.insert(cam);
        const dir = rs.directoryOf('mirror');
        const twin = dir.bufferOf(cam, 'cam')!;
        expect(twin).not.toBe(rs.bufferOf(cam, 'cam'));
        const destroyed = (): unknown[] =>
            vi.mocked(counting.core.destroy).mock.calls.map((c) => c[0]);
        scene.world.remove(view);
        expect(rs.views()).toEqual([]);
        expect(destroyed()).toContain(twin);
        // Sem a vista, o diretório dela é o da cena.
        expect(rs.directoryOf('mirror').bufferOf(cam, 'cam')).toBe(rs.bufferOf(cam, 'cam'));
    });

    it('o tamanho do alvo da vista muda: as texturas da cópia são recriadas', async () => {
        const { scene } = await probeScene();
        const rs = scene.resourceSystem;
        const cam = new ViewCam();
        const view = new ProbeView('mirror');
        scene.world.insert(cam);
        scene.world.insert(view);
        view.target = { width: 128, height: 96 };
        rs.resizeView('mirror');
        expect(rs.directoryOf('mirror').textureOf(cam, 'history')).toMatchObject({
            width: 128,
            height: 96,
        });
        expect(rs.textureOf(cam, 'history')).toMatchObject({ width: 800, height: 600 });
    });

    it('o registro por vista tem uma instância por vista, ligada à cópia dela, e a descarta com a vista', async () => {
        const { scene, frame } = await probeScene();
        const rs = scene.resourceSystem;
        const errors: string[] = [];
        scene.events.on('engineError', (e) => errors.push(e.message));
        const created: { flow: ProbeFlow; view: string | undefined }[] = [];
        scene.flows.register(
            (ctx) => {
                const flow = new ProbeFlow(probeParams);
                created.push({ flow, view: ctx.view });
                return flow;
            },
            { type: 'ProbeFlow', phase: 'physics', bodyType: 'ProbeBody', perView: true },
        );
        const cam = new ViewCam();
        scene.world.insert(cam);
        scene.world.insert(new ProbeBody());
        expect(created.map((c) => c.view)).toEqual([undefined]);
        const view = new ProbeView('mirror');
        scene.world.insert(view);
        expect(created.map((c) => c.view)).toEqual([undefined, 'mirror']);
        const main = created[0]!.flow;
        const mirror = created[1]!.flow;
        expect(mirror.lifecycle).toBe('ready');
        expect(main.lifecycle).toBe('ready');
        // O estágio de prova escreve o pool dos corpos, que é da cena e não da vista: o mesmo estágio em duas vistas
        // escrevendo um dado da cena fica em sequência — a da vista principal antes —, sem recusa.
        frame();
        scene.flows.refreshFrameOrder();
        const graph = scene.flows.exportFrameGraph()!;
        expect(graph.order).toEqual(['ProbeFlow[ProbeBody]', 'ProbeFlow[ProbeBody]@mirror']);
        expect(graph.edges).toContainEqual({
            from: 'ProbeFlow[ProbeBody]',
            to: 'ProbeFlow[ProbeBody]@mirror',
            datum: 'pool:ProbeBody',
        });
        expect(graph.nodes[1]).toMatchObject({ type: 'ProbeFlow', view: 'mirror' });
        expect(errors).toEqual([]);
        scene.world.remove(view);
        expect(mirror.disposed).toBe(true);
        expect(main.disposed).toBe(false);
        expect(rs.views()).toEqual([]);
        frame();
        scene.flows.refreshFrameOrder();
        expect(scene.flows.exportFrameGraph()!.order).toEqual(['ProbeFlow[ProbeBody]']);
    });
});
