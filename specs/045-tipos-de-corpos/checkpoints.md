# Pontos de controle da 045

## 2026-12-11 — fase A, primeira parte: o material mecânico

Ramo `feature/045-tipos-de-corpos`, saído de `feature/046-colisoes` (as fases A e B da 046 já estão nele: a cena de
colisão e a grade única). O `develop` ainda não tem as specs; os pedidos de integração entram na ordem dos ramos.

**Feito**

- `MechanicalMaterial` (T003, T004): Resource em pool, 96 bytes por material, com as propriedades em unidades físicas
  gravadas nas unidades do solve (Lamé a partir de Young e Poisson; ângulos em radianos). Valor fora do domínio físico
  é erro na criação. A regra de combinação do contato (média geométrica no atrito, o maior na restituição; declarável)
  e o material padrão documentado. Seis materiais prontos (água, óleo, borracha, aço, madeira, areia).

**Desvio do plano**

- T001: o ramo saiu de `feature/046-colisoes`, não do `develop`, pela razão acima. A medida de partida (T002) fica
  junto da medida T017, antes de os solvers passarem a ler o material — até lá nenhum programa muda.

**Próximo**: `BodyRecord` e o índice do corpo em cada partícula (T005, T006).
