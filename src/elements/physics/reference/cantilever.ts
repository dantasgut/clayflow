/**
 * As referências da viga em balanço (spec 045, T076), pela teoria de Euler–Bernoulli em f64, sem o código do motor: a
 * flecha da ponta sob o próprio peso, a rigidez de placa de uma chapa e a flecha da ponta de um quadro em L sob o
 * próprio peso, que soma a torção do primeiro braço. Pequenas flechas (linear).
 */

/** A rigidez de placa D = E t³ / (12 (1 − ν²)) (N·m), por largura. */
export function plateRigidity(young: number, thickness: number, poisson: number): number {
    return (young * thickness ** 3) / (12 * (1 - poisson ** 2));
}

/** A flecha da ponta da viga engastada de comprimento `length` sob a carga uniforme `load` (N/m): w L⁴ / (8 E I). */
export function cantileverTip(load: number, length: number, bending: number): number {
    return (load * length ** 4) / (8 * bending);
}

/**
 * A flecha da ponta de um quadro em L sob o próprio peso: o primeiro braço (`a`) engastado e horizontal, o segundo (`b`)
 * horizontal e perpendicular a ele, a carga `load` (N/m) nos dois. Somam-se a flexão do primeiro braço pelo próprio
 * peso (w a⁴/8EI) e pela força do segundo na ponta dele (w b · a³/3EI), a torção do primeiro pelo momento do segundo
 * (w b²/2 · a/GJ, que gira o segundo braço inteiro: vezes b) e a flexão do segundo pelo próprio peso (w b⁴/8EI).
 */
export function lFrameTip(
    load: number,
    a: number,
    b: number,
    bending: number,
    torsion: number,
): number {
    return (
        (load * a ** 4) / (8 * bending)
        + (load * b * a ** 3) / (3 * bending)
        + ((load * b * b) / 2) * (a / torsion) * b
        + (load * b ** 4) / (8 * bending)
    );
}
