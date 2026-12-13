// As cores do solve dos contatos e das juntas (spec 046, R11): o teto de cores da coloração (`GraphColorRounds`) e a
// cor de sobra (as arestas que não acharam cor: os pares, resolvidos pela divisão de massa; as juntas, em sequência).
// O estado e a lista por cor são os da coloração (`gc_rounds_layout`).

// Cores, no máximo: cada cor é um despacho por iteração do solve, com ou sem pares.
const RB_COLORS: u32 = 12u;
// A cor de sobra.
const RB_COLOR_OVERFLOW: u32 = RB_COLORS;
