// Referência em precisão dupla do campo em grade (spec 050, fase A): a regra por célula com leitura das vizinhas e a
// repetição, como os nós `set.storeAttribute` (geometria `cells`), `cellNeighbor` e `set.cellsRepeat*` as fazem na GPU.

/** Um campo de `width` × `height` valores; a célula (x, y) no índice y · width + x. */
export interface CellField {
    readonly width: number;
    readonly height: number;
    readonly values: Float64Array;
}

/** O valor da célula a `(dx, dy)` de `(x, y)`; fora da grade, o da célula da borda mais perto. */
export function cellAt(field: CellField, x: number, y: number, dx = 0, dy = 0): number {
    const cx = Math.min(field.width - 1, Math.max(0, x + dx));
    const cy = Math.min(field.height - 1, Math.max(0, y + dy));
    return field.values[cy * field.width + cx]!;
}

/** Uma passada da regra `rule` sobre o campo: todas as células leem o campo de antes da passada. */
function cellStep(
    field: CellField,
    rule: (read: (dx: number, dy: number) => number, x: number, y: number) => number,
): CellField {
    const values = new Float64Array(field.values.length);
    for (let y = 0; y < field.height; y++)
        for (let x = 0; x < field.width; x++)
            values[y * field.width + x] = rule((dx, dy) => cellAt(field, x, y, dx, dy), x, y);
    return { width: field.width, height: field.height, values };
}

/** `times` passadas da regra (a repetição). */
export function cellRepeat(
    field: CellField,
    times: number,
    rule: (read: (dx: number, dy: number) => number, x: number, y: number) => number,
): CellField {
    let out = field;
    for (let k = 0; k < times; k++) out = cellStep(out, rule);
    return out;
}

/** A média da célula com as quatro vizinhas (a difusão dos testes). */
export const averageRule = (read: (dx: number, dy: number) => number): number =>
    (read(0, 0) + read(-1, 0) + read(1, 0) + read(0, -1) + read(0, 1)) / 5;
