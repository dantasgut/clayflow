import { FieldType } from '../../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../../scene/descriptors/StructSchema';

/**
 * O registro de um corpo de partículas (spec 045, R2), um por corpo, em pool: a faixa das partículas dele no pool do
 * solver (`first`, `count`), o slot do material mecânico (`NONE`: o padrão da cena), as marcas e a maior velocidade (o
 * estado do sono é do canal `BodySleep`; o pedido do autor, do `BodySleepRequest`).
 * Cada partícula guarda o slot deste registro no quarto componente do bloco dela (`block.w`): os programas chegam ao
 * material por `material_of(body_of(i))`, sem ligação a mais por partícula. 32 bytes.
 */
export const BodyRecordSchema = new StructSchema('BodyRecord', {
    /** A primeira partícula do corpo no pool do solver (resolvida pela C2). */
    first: FieldType.u32,
    /** Partículas do corpo. */
    count: FieldType.u32,
    /** O slot do `MechanicalMaterial` do corpo, ou `NONE` (o material padrão). */
    material: FieldType.u32,
    /** Marcas do corpo (`BODY_FLAG`). */
    flags: FieldType.u32,
    /**
     * A maior velocidade de uma partícula do corpo (m/s; spec 045, T038): os solvers por posição grampeiam acima dela
     * (a colisão funda que lançaria a partícula); 0 sem limite. As grampeadas aparecem na série de energia (`clamped`).
     */
    max_speed: FieldType.f32,
    /** O slot do pedido do autor ao sono (`BodySleepControl`, parte do corpo; spec 045, T048). */
    sleep_control: FieldType.u32,
    /** O slot do alvo do corpo cinemático (`KinematicControl`; spec 045, T049); sem uso nos outros. */
    kinematic: FieldType.u32,
    /** O slot da primeira posição no corpo (`KinematicLocal`) do corpo cinemático; sem uso nos outros. */
    kinematic_first: FieldType.u32,
});

/**
 * O pedido do autor ao sono de um corpo de partículas (spec 045, T048), no slot do registro, enviado pela CPU quando
 * muda: um contador que muda a cada `wake()`/`sleep()`, com o pedido no bit de baixo (1: dormir, 0: acordar); o estágio
 * do sono o compara com o último que atendeu.
 */
export const BodySleepRequestSchema = new StructSchema('BodySleepRequest', {
    request: FieldType.u32,
    _pad0: FieldType.u32,
    _pad1: FieldType.u32,
    _pad2: FieldType.u32,
});

/**
 * O estado do sono de um corpo de partículas (spec 045, T047), uma fatia do canal temporal `BodySleep` no slot do
 * registro do corpo: o tempo seguido com todas as partículas paradas, se dorme, e o último pedido do autor atendido.
 */
export const BodySleepSchema = new StructSchema('BodySleep', {
    rest_time: FieldType.f32,
    asleep: FieldType.u32,
    served: FieldType.u32,
    _pad0: FieldType.u32,
});

/** As marcas de um corpo no registro dele (`BodyRecord.flags`). */
export const BODY_FLAG = Object.freeze({
    /** O corpo dorme: o solver não o avança até um contato ou uma força acordá-lo. */
    asleep: 1,
    /** O movimento é dado de fora (a pose é escrita, não resolvida); empurra os outros e não é empurrado. */
    kinematic: 2,
    /** O corpo não se move. */
    fixed: 4,
    /**
     * O corpo pode dormir (spec 045, T047): o corpo mole. O fluido não, por enquanto — ele toca tudo em volta, e sem
     * acordar pelo contato (T096) o corpo que boia nele afundaria no fluido parado.
     */
    sleeps: 8,
    /**
     * O corpo rígido (spec 045, T047): o sono dele é decidido pela ilha do solver a cada passo (a trajetória não depende
     * da taxa de quadros), com o mesmo limiar e o mesmo tempo; o estágio do sono copia o estado para o canal.
     */
    rigid: 16,
} as const);
