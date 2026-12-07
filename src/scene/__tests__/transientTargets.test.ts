/**
 * Os alvos temporários (spec 043, US6): alvos do tamanho da tela de mesma forma, cujos intervalos de uso na ordem do
 * quadro não se cruzam, dividem a textura; quando a ordem muda e eles passam a se cruzar, um troca de textura e o
 * ligador é avisado.
 */
import { describe, expect, it } from 'vitest';
import type { Frame } from '../../core/contracts/Frame';
import { Entity } from '../contracts/Entity';
import { ResourceState } from '../contracts/ResourceState';
import type { Resource } from '../contracts/Resource';
import type { GPUDescriptor } from '../descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../descriptors/PipelineDescriptor';
import { StructSchema } from '../descriptors/StructSchema';
import { FieldType } from '../descriptors/FieldType';
import { Flow } from '../flows/Flow';
import type { TransitionContext } from '../flows/FlowBinding';
import type { FlowTransitions } from '../flows/FlowTransitions';
import { use, type FrameAccess } from '../flows/frameAccess';
import type { Phase } from '../flows/Phase';
import { probeScene } from './helpers/probeFlow';

/** Um alvo temporário do tamanho da tela. */
function targetClass(name: string) {
    return class extends Entity implements Resource {
        static readonly schema = new StructSchema(name, { pad: FieldType.vec4f });
        state: ResourceState = ResourceState.Uninitialized;
        constructor() {
            super();
            this.data = {};
        }
        getDescriptors(): readonly GPUDescriptor[] {
            return [
                {
                    id: 't',
                    role: 'texture',
                    textureShape: { format: 'rgba16float', sizeFromCanvas: true, transient: true },
                },
            ];
        }
        getPipelineDescriptors(): readonly PipelineDescriptor[] {
            return [];
        }
    };
}
const TargetA = targetClass('AlvoA');
const TargetB = targetClass('AlvoB');

/** Um estágio sem pipelines que declara o que usa. */
class Stage extends Flow<Record<string, never>, 'idle'> {
    readonly slots = {};
    protected readonly initialState = 'idle' as const;
    protected readonly transitions: FlowTransitions<
        'idle',
        TransitionContext<Record<string, never>>
    > = {
        '*': {
            slotsResolved: 'ignore',
            slotLost: 'ignore',
            pipelinesCompiled: 'ignore',
            bindGroupReplaced: 'ignore',
        },
    };

    constructor(
        readonly type: string,
        override readonly uses: readonly FrameAccess[],
    ) {
        super();
    }

    dispatch(_frame: Frame): void {}
}

async function setup() {
    const s = await probeScene();
    const a = new TargetA();
    const b = new TargetB();
    s.scene.world.insert(a);
    s.scene.world.insert(b);
    let changes = 0;
    s.scene.events.on('canvasTexturesChanged', () => changes++);
    const add = (type: string, phase: Phase, uses: readonly FrameAccess[]) =>
        s.scene.flows.register(() => new Stage(type, uses), { type, phase });
    const disc = (r: Resource): string =>
        (s.scene.resourceSystem.textureOf(r, 't') as unknown as { discriminator: string })
            .discriminator;
    return { ...s, a, b, add, disc, changes: () => changes };
}

describe('os alvos temporários (spec 043)', () => {
    it('intervalos que não se cruzam dividem a textura', async () => {
        const s = await setup();
        s.add('UsaA', 'forward', [use.descriptor(TargetA.schema, 't', { access: 'write' })]);
        s.add('UsaB', 'post', [use.descriptor(TargetB.schema, 't', { access: 'write' })]);
        s.frame();
        s.frame();
        expect(s.disc(s.a)).toMatch(/^transient:0:/);
        expect(s.disc(s.a)).toBe(s.disc(s.b));
    });

    it('quando passam a se cruzar, um troca de textura e o ligador é avisado', async () => {
        const s = await setup();
        s.add('UsaA', 'forward', [use.descriptor(TargetA.schema, 't', { access: 'write' })]);
        s.add('UsaB', 'post', [use.descriptor(TargetB.schema, 't', { access: 'write' })]);
        s.frame();
        s.frame();
        const before = s.changes();
        // Um leitor de A depois do estágio de B: o intervalo de A passa a cobrir o de B.
        s.add('LeA', 'ui', [use.descriptor(TargetA.schema, 't')]);
        s.frame();
        s.frame();
        expect(s.disc(s.a)).not.toBe(s.disc(s.b));
        expect(s.changes()).toBeGreaterThan(before);
    });

    it('sozinho na vaga, o alvo fica com a textura própria: nada é recriado nem avisado', async () => {
        const s = await setup();
        s.add('UsaA', 'forward', [use.descriptor(TargetA.schema, 't', { access: 'write' })]);
        s.frame();
        s.frame();
        expect(s.disc(s.a)).not.toMatch(/^transient:/);
        expect(s.changes()).toBe(0);
    });

    it('o que nasce com a ordem pronta e caberia na vaga de outro entra na divisão no quadro seguinte', async () => {
        const s = await probeScene();
        let changes = 0;
        s.scene.events.on('canvasTexturesChanged', () => changes++);
        const add = (type: string, phase: Phase, uses: readonly FrameAccess[]) =>
            s.scene.flows.register(() => new Stage(type, uses), { type, phase });
        add('UsaA', 'forward', [use.descriptor(TargetA.schema, 't', { access: 'write' })]);
        add('UsaB', 'post', [use.descriptor(TargetB.schema, 't', { access: 'write' })]);
        const a = new TargetA();
        s.scene.world.insert(a);
        s.frame();
        s.frame();
        const disc = (r: Resource): string =>
            (s.scene.resourceSystem.textureOf(r, 't') as unknown as { discriminator: string })
                .discriminator;
        expect(disc(a)).not.toMatch(/^transient:/);
        expect(changes).toBe(0);
        // B nasce depois: a ordem já existe e o intervalo dele não cruza o de A.
        const b = new TargetB();
        s.scene.world.insert(b);
        s.frame();
        s.frame();
        expect(disc(b)).toMatch(/^transient:0:/);
        expect(disc(b)).toBe(disc(a));
        expect(changes).toBe(1);
    });

    it('sem uso declarado, cada um tem a sua', async () => {
        const s = await setup();
        s.frame();
        s.frame();
        expect(s.disc(s.a)).not.toMatch(/^transient:/);
        expect(s.disc(s.a)).not.toBe(s.disc(s.b));
    });
});
