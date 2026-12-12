// As cores do solve dos contatos (spec 046, R11): o teto de cores (um bit por cor nas marcas de cada corpo), a cor de
// sobra (os pares que não acharam cor: resolvidos pela divisão de massa) e o formato do estado das cores.

// Cores, no máximo: cada cor é um despacho por iteração do solve, com ou sem pares.
const RB_COLORS: u32 = 12u;
// A entrada dos argumentos do despacho indireto que percorre todos os contatos do passo (depois das cores e da de
// sobra).
const RB_COLOR_ARGS_ALL: u32 = RB_COLORS + 1u;
// A cor de sobra.
const RB_COLOR_OVERFLOW: u32 = RB_COLORS;
// O par ainda sem cor.
const RB_COLOR_NONE: u32 = 0xFFFFFFFEu;
// Entradas de cada parte do estado das cores (as contagens, os cursores, os começos).
const RB_COLOR_SLOTS: u32 = 32u;
