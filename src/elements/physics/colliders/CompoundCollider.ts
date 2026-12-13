import type { GPUDescriptor } from '../../../scene/descriptors/GPUDescriptor';
import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import { AxisCollider } from './AxisCollider';
import { BoxCollider } from './BoxCollider';
import { CapsuleCollider } from './CapsuleCollider';
import { Collider } from './Collider';
import { ConeCollider } from './ConeCollider';
import { ConvexCollider } from './ConvexCollider';
import type { ConvexHull } from './convexHull';
import { CylinderCollider } from './CylinderCollider';
import { SphereCollider } from './SphereCollider';

/** O tipo de uma forma filha. */
export type CompoundShapeKind = 'box' | 'sphere' | 'capsule' | 'cylinder' | 'cone' | 'convex';

/** Uma forma filha de uma composição: o tipo, as medidas (`collision_shapes.wgsl`) e a pose na composição. */
export interface CompoundShape {
    readonly kind: CompoundShapeKind;
    readonly dims: readonly number[];
    readonly center: readonly [number, number, number];
    readonly rotation: readonly [number, number, number, number];
    /** O casco, na forma de casco convexo. */
    readonly hull?: ConvexHull;
}

/** Dado de um `CompoundCollider`. */
export interface CompoundColliderData {
    /** Formas filhas. */
    count: number;
}

/** Uma forma filha dada como colisor (a pose dele é a pose na composição) com rotação opcional. */
export type CompoundPart =
    | BoxCollider
    | SphereCollider
    | CapsuleCollider
    | CylinderCollider
    | ConeCollider
    | ConvexCollider
    | { readonly shape: BoxCollider | SphereCollider; readonly rotation: readonly number[] };

const kindOf = (c: object): CompoundShapeKind => {
    if (c instanceof BoxCollider) return 'box';
    if (c instanceof SphereCollider) return 'sphere';
    if (c instanceof CapsuleCollider) return 'capsule';
    if (c instanceof CylinderCollider) return 'cylinder';
    if (c instanceof ConeCollider) return 'cone';
    if (c instanceof ConvexCollider) return 'convex';
    throw new TypeError('CompoundCollider: forma filha de tipo não aceito.');
};

/**
 * Composição de formas (spec 046, R2): várias formas convexas com pose local, do mesmo corpo dono (uma forma côncava
 * declarada pelo autor como a união de convexas). Cada filha é dada como um colisor — o centro e a rotação dele são a
 * pose na composição — e entra na tabela de formas como uma forma do dono da composição. Não tem buffer próprio: o
 * `CollisionScene` copia as filhas para a lista das formas sem pool de tipo (por evento).
 *
 * @throws RangeError sem formas filhas.
 */
export class CompoundCollider extends Collider<CompoundColliderData> {
    /** O registro do colisor (identifica as entidades com composição). */
    static readonly schema = new StructSchema('CompoundCollider', { count: FieldType.u32 });

    /** As formas filhas. */
    readonly shapes: readonly CompoundShape[];

    constructor(parts: readonly CompoundPart[]) {
        super();
        if (parts.length === 0) throw new RangeError('CompoundCollider: nenhuma forma filha.');
        this.shapes = parts.map((part): CompoundShape => {
            const collider = part instanceof Collider ? part : part.shape;
            const kind = kindOf(collider);
            const data = collider.data as { center: number[] };
            const center: [number, number, number] = [
                data.center[0] ?? 0,
                data.center[1] ?? 0,
                data.center[2] ?? 0,
            ];
            let rotation: number[] = [0, 0, 0, 1];
            if (!(part instanceof Collider)) rotation = [...part.rotation];
            else if (collider instanceof AxisCollider || collider instanceof ConvexCollider)
                rotation = [...collider.data.rotation];
            const length = Math.hypot(
                rotation[0] ?? 0,
                rotation[1] ?? 0,
                rotation[2] ?? 0,
                rotation[3] ?? 0,
            );
            if (!(length > 0))
                throw new RangeError('CompoundCollider: rotation nula numa forma filha.');
            const unit = [0, 1, 2, 3].map((k) => (rotation[k] ?? 0) / length) as [
                number,
                number,
                number,
                number,
            ];
            let dims: number[];
            if (collider instanceof BoxCollider) dims = [...collider.data.halfExtents];
            else if (collider instanceof SphereCollider) dims = [collider.data.radius, 0, 0, 0];
            else dims = [...(collider as AxisCollider | ConvexCollider).data.dims];
            return {
                kind,
                dims,
                center,
                rotation: unit,
                ...(collider instanceof ConvexCollider ? { hull: collider.hull } : {}),
            };
        });
        this.data = { count: this.shapes.length };
    }

    /** Sem buffer próprio: as formas filhas chegam à GPU pelos descritores do `CollisionScene`. */
    getDescriptors(): readonly GPUDescriptor[] {
        return [];
    }
}
