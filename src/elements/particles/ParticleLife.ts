import { FieldType } from '../../scene/descriptors/FieldType';
import { StructSchema } from '../../scene/descriptors/StructSchema';
import type { GPUDescriptor } from '../../scene/descriptors/GPUDescriptor';

/**
 * As marcas da vida de uma partícula (`ParticleLife.flags`; spec 047, R2): viva — a GPU decide quem está vivo dentro da
 * faixa que o corpo reserva no pool (a CPU marca a faixa; a marca dela e esta se compõem no teste de vida) — e
 * retirada — a que saiu do domínio aberto, ou a gota que virou película, parada fora da simulação até alguém a
 * devolver (antes, a convenção de pôr a partícula em y = −10⁷).
 */
export const PARTICLE_LIFE_FLAG = Object.freeze({
    alive: 1,
    retired: 2,
} as const);

const schemas = new Map<string, StructSchema>();

/**
 * O esquema da vida das partículas do pool `particle` (spec 047, T003): a idade (s), a duração (s; 0, sem fim), a
 * semente do sorteio da partícula e as marcas (`PARTICLE_LIFE_FLAG`). Um esquema por pool de partícula, como o trabalho
 * por partícula dos fluidos (`fluidWork.ts`): cada pool de vida acompanha só os corpos daquele pool, então os slots
 * ficam alinhados com os das partículas (um Resource com vários descritores em pool ocupa o mesmo slot em todos).
 */
export function particleLifeSchema(particle: StructSchema): StructSchema {
    let schema = schemas.get(particle.name);
    if (schema === undefined) {
        // O mesmo struct WGSL em todo pool (`ParticleLife`): os programas de qualquer pool leem a vida igual.
        schema = new StructSchema(
            particleLifePoolKey(particle.name),
            {
                age: FieldType.f32,
                duration: FieldType.f32,
                seed: FieldType.u32,
                flags: FieldType.u32,
            },
            { wgslName: 'ParticleLife' },
        );
        schemas.set(particle.name, schema);
    }
    return schema;
}

/** A chave do pool da vida das partículas do pool `poolKey` (o nome do esquema da partícula). */
export function particleLifePoolKey(poolKey: string): string {
    return `${poolKey}Life`;
}

/** O dado da vida das `count` partículas de um corpo criado inteiro: todas vivas, com idade zero e sem fim. */
export function particleLifeData(count: number, seed = 0): Record<string, ArrayLike<number>> {
    const seeds = new Uint32Array(count);
    for (let i = 0; i < count; i++) seeds[i] = (Math.imul(i + 1, 0x9e3779b1) ^ seed) >>> 0;
    return {
        age: new Float32Array(count),
        duration: new Float32Array(count),
        seed: seeds,
        flags: new Uint32Array(count).fill(PARTICLE_LIFE_FLAG.alive),
    };
}

/**
 * O descritor da vida das `count` partículas de um corpo do pool `particle`: um pool paralelo no slot das partículas,
 * enviado na criação (a GPU é dona dele depois: ela faz nascer, envelhecer e morrer); com `'never'`, começa zerado (todas
 * mortas: o sistema que nasce vazio).
 */
export function particleLifeDescriptor(
    particle: StructSchema,
    count: number,
    upload: 'initial' | 'never' = 'initial',
): GPUDescriptor {
    return {
        id: 'life',
        role: 'storage-rw',
        schema: particleLifeSchema(particle),
        storage: 'pool',
        upload,
        count,
    };
}

const exitSchemas = new Map<string, StructSchema>();

/**
 * O esquema das saídas das partículas do pool `particle` (spec 047, C33): onde e com que velocidade a partícula de um
 * fluido saiu do domínio aberto (local ao bloco dela), o bloco e o passo global da saída — gravados pelo passe de
 * retirada do solver antes de estacionar a partícula, lidos pelas fontes de saída (`FluidExitEmitterShape`). Um pool
 * paralelo no slot da partícula, um por pool (o mesmo struct WGSL `FluidExit`). `pos.w` é 1 na partícula que já saiu.
 */
export function fluidExitSchema(particle: StructSchema): StructSchema {
    let schema = exitSchemas.get(particle.name);
    if (schema === undefined) {
        schema = new StructSchema(
            `${particle.name}Exit`,
            {
                pos: FieldType.vec4f,
                vel: FieldType.vec4f,
                block: FieldType.vec4i,
                step: FieldType.u32,
                _p0: FieldType.u32,
                _p1: FieldType.u32,
                _p2: FieldType.u32,
            },
            { wgslName: 'FluidExit' },
        );
        exitSchemas.set(particle.name, schema);
    }
    return schema;
}

/** O descritor das saídas das `count` partículas de um fluido do pool `particle`: começa zerado (ninguém saiu). */
export function fluidExitDescriptor(particle: StructSchema, count: number): GPUDescriptor {
    return {
        id: 'exits',
        role: 'storage-rw',
        schema: fluidExitSchema(particle),
        storage: 'pool',
        upload: 'never',
        count,
    };
}
