import { FieldType } from '../../../scene/descriptors/FieldType';
import { StructSchema } from '../../../scene/descriptors/StructSchema';
import type { AttributeDomain } from '../../../scene/graph/AttributeLayout';
import type { BindablePoint } from '../../../scene/shaders/bindPoints';
import { wgslModule } from '../../../scene/shaders/WgslModule';

// O registro de origem de um elemento novo e o ponto em que os programas dos nós o escrevem (spec 049, D3). O transporte
// dos atributos por ele fica em `originTransfer.ts`.

/**
 * A origem de um elemento novo: os elementos `a`, `b` e `c` da entrada `source` (0 ou 1) com os pesos `wa`, `wb` e
 * `wc`. Os atributos de número, vetor e cor são a soma pesada; os inteiros e os de verdadeiro ou falso são os de `a`.
 */
export const SetOriginSchema = new StructSchema('SetOrigin', {
    a: FieldType.u32,
    b: FieldType.u32,
    c: FieldType.u32,
    source: FieldType.u32,
    wa: FieldType.f32,
    wb: FieldType.f32,
    wc: FieldType.f32,
    pad: FieldType.f32,
});

/** Os domínios com mapa de origem. */
export const ORIGIN_DOMAINS = ['point', 'face', 'instance'] as const;

/**
 * O ponto em que o programa de um nó escreve a origem do elemento `i` do domínio: `set_write_<domínio>_origin(i, o)`.
 * Pronto: nada a escrever (sem atributos no domínio).
 */
export const originWrite: Readonly<Record<AttributeDomain, BindablePoint>> = Object.freeze(
    Object.fromEntries(
        ORIGIN_DOMAINS.map((domain) => [
            domain,
            Object.freeze({
                name: `set_write_${domain}_origin`,
                ready: wgslModule({
                    name: `set_write_${domain}_origin_ready`,
                    source: `// Sem atributos por ${domain} no grafo: a origem não é guardada (spec 049).\nfn set_write_${domain}_origin(i: u32, o: SetOrigin) {}`,
                    structs: [SetOriginSchema],
                }),
            }),
        ]),
    ) as Record<AttributeDomain, BindablePoint>,
);
