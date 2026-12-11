import { Entity } from '../../../scene/contracts/Entity';
import type { Resource } from '../../../scene/contracts/Resource';
import { ResourceState } from '../../../scene/contracts/ResourceState';
import { FieldType } from '../../../scene/descriptors/FieldType';
import type { GPUDescriptor, SlotRef } from '../../../scene/descriptors/GPUDescriptor';
import type { PipelineDescriptor } from '../../../scene/descriptors/PipelineDescriptor';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { Transform } from '../../scene/Transform';

type Vec3 = readonly [number, number, number];

/** Opções de um `CharacterController`. */
export interface CharacterControllerOptions {
    /** Onde o personagem começa: o centro da cápsula (mundo). */
    readonly position: Vec3;
    /** O raio da cápsula (m). Padrão 0,3. */
    readonly radius?: number;
    /** Metade da altura do trecho reto da cápsula (m): a altura total é `2 · (halfHeight + radius)`. Padrão 0,6. */
    readonly halfHeight?: number;
    /** A maior inclinação em que o personagem fica de pé, em graus; acima dela, escorrega. Padrão 50. */
    readonly slopeLimit?: number;
    /** Quanto da gravidade da cena o personagem sente (0: flutua). Padrão 1. */
    readonly gravityScale?: number;
}

/** O que a aplicação manda (layout de `CharacterController.inputSchema`). */
export interface CharacterControllerData {
    /** A velocidade pedida (`xyz`, m/s; a vertical só conta sem gravidade) e, em `w`, a velocidade do pulo. */
    walk: number[];
    /** O raio, a meia altura, o cosseno da maior inclinação e a escala da gravidade. */
    shape: number[];
    /** O `Transform` da entidade, que recebe a posição. */
    transform: SlotRef;
    /** O estado inicial: a posição (`xyz`). */
    pos: number[];
    /** O estado inicial: a velocidade (`xyz`) e, em `w`, se está no chão. */
    vel: number[];
}

/** O estado do personagem, como `app.resources.read(controller, 'state')` devolve. */
export interface CharacterControllerState {
    /** O centro da cápsula, no bloco dele. */
    pos: number[];
    /** A velocidade (`xyz`); em `w`, 1 com os pés no chão. */
    vel: number[];
}

/**
 * Controlador de personagem (P9): uma cápsula em pé que a aplicação dirige pela velocidade (`move`, `jump`) e que o
 * `SpatialQueryFlow` move na GPU a cada quadro de física — anda, cai com a gravidade da cena, para no chão, escorrega
 * nas paredes e nas rampas íngremes demais (`slopeLimit`) —, contra os mesmos colliders das consultas. Não é um corpo
 * rígido: nada o empurra, e ele não empurra os corpos. A posição vai para o `Transform` da entidade (criado aqui), e o
 * estado (a posição, a velocidade, se está no chão) se lê com `await app.resources.read(controller, 'state')`.
 */
export class CharacterController extends Entity<CharacterControllerData> implements Resource {
    /** O que a aplicação manda: enviado quando muda. */
    static readonly inputSchema = new StructSchema('CharacterInput', {
        // `move` é palavra reservada do WGSL.
        walk: FieldType.vec4f,
        shape: FieldType.vec4f,
        transform: FieldType.u32,
        _pad0: FieldType.u32,
        _pad1: FieldType.u32,
        _pad2: FieldType.u32,
    });

    /** O estado, que a GPU avança: enviado só na inserção. */
    static readonly stateSchema = new StructSchema(
        'CharacterState',
        {
            pos: FieldType.vec4f,
            vel: FieldType.vec4f,
            // A posição em duas partes (spec 044): o bloco, dividido no empacotamento.
            block: FieldType.vec4i,
        },
        { blocks: { pos: 'block' } },
    );

    state: ResourceState = ResourceState.Uninitialized;

    /** O `Transform` da entidade: recebe a posição do personagem a cada quadro de física. */
    readonly transform: Transform;

    constructor(options: CharacterControllerOptions) {
        super();
        const radius = options.radius ?? 0.3;
        const halfHeight = options.halfHeight ?? 0.6;
        const slope = options.slopeLimit ?? 50;
        if (!(radius > 0)) throw new RangeError(`CharacterController: radius ${radius} ≤ 0.`);
        if (!(halfHeight >= 0))
            throw new RangeError(`CharacterController: halfHeight ${halfHeight} < 0.`);
        if (!(slope > 0 && slope < 90))
            throw new RangeError(`CharacterController: slopeLimit ${slope} fora de (0, 90) graus.`);
        const transform = new Transform({ position: [...options.position, 1] });
        this.transform = transform;
        this.add(transform);
        this.data = {
            walk: [0, 0, 0, 0],
            shape: [
                radius,
                halfHeight,
                Math.cos((slope * Math.PI) / 180),
                options.gravityScale ?? 1,
            ],
            transform: { body: transform, index: 0 },
            pos: [...options.position, 1],
            vel: [0, 0, 0, 0],
        };
    }

    /** A velocidade pedida (m/s): a horizontal sempre; a vertical só com a gravidade desligada (`gravityScale: 0`). */
    get move(): Vec3 {
        const m = this.data.walk;
        return [m[0]!, m[1]!, m[2]!];
    }

    set move(value: Vec3) {
        this.data.walk = [...value, this.data.walk[3]!];
    }

    /** A velocidade do pulo (m/s), aplicada enquanto for maior que zero e o personagem estiver no chão. */
    get jump(): number {
        return this.data.walk[3]!;
    }

    set jump(value: number) {
        const m = this.data.walk;
        this.data.walk = [m[0]!, m[1]!, m[2]!, Math.max(0, value)];
    }

    /** O que a aplicação manda e o estado que a GPU avança, no mesmo slot de dois pools. */
    getDescriptors(): readonly GPUDescriptor[] {
        return [
            {
                id: 'input',
                role: 'storage-ro',
                schema: CharacterController.inputSchema,
                storage: 'pool',
                slotRefs: { transform: 'ref:transform' },
            },
            {
                id: 'state',
                role: 'storage-rw',
                schema: CharacterController.stateSchema,
                storage: 'pool',
                upload: 'initial',
            },
        ];
    }

    getPipelineDescriptors(): readonly PipelineDescriptor[] {
        return [];
    }
}
